import { describe, expect, it } from "bun:test"
import { Signal } from "signal-polyfill"
import { computed, toSignalValue, watchValue } from "../src/computed"
import { createSignal } from "../src/signal"
import { createStore } from "../src/store"

function waitForMicrotask(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

describe("computed", () => {
  it("derives value from a signal", () => {
    const count = createSignal(2)
    const doubled = computed(() => count.get() * 2)
    expect(doubled.get()).toBe(4)
  })

  it("updates when source signal changes", () => {
    const count = createSignal(2)
    const doubled = computed(() => count.get() * 2)
    count.set(5)
    expect(doubled.get()).toBe(10)
  })

  it("is read-only", () => {
    const c = computed(() => 1)
    // 误把 computed 当 State 写入：没有 set 可用，且取值不受影响
    expect(() => (c as unknown as { set(v: number): void }).set(2)).toThrow(TypeError)
    expect(c.get()).toBe(1)
  })
})

describe("toSignalValue", () => {
  it("returns plain values", () => {
    expect(toSignalValue(42)).toBe(42)
  })

  it("unwraps signals", () => {
    const s = createSignal("hello")
    expect(toSignalValue(s)).toBe("hello")
  })
})

describe("watchValue", () => {
  it("calls back immediately for plain values and returns null", () => {
    const calls: number[] = []
    const w = watchValue(42, v => {
      calls.push(v)
    })
    expect(calls).toEqual([42])
    expect(w).toBeNull()
  })

  it("subscribes to a signal and returns a watcher", async () => {
    const s = createSignal(1)
    const calls: number[] = []
    const w = watchValue(s, v => {
      calls.push(v)
    })
    expect(w).not.toBeNull()
    // 信号不立即回调；回调在微任务中执行（通知阶段读信号会抛错）
    expect(calls).toEqual([])
    s.set(2)
    await waitForMicrotask()
    expect(calls).toEqual([2])
    s.set(3)
    await waitForMicrotask()
    expect(calls).toEqual([2, 3])
    w!.unwatch(s)
    s.set(4)
    await waitForMicrotask()
    expect(calls).toEqual([2, 3])
  })

  it("re-arms the watcher after a throwing callback", async () => {
    const s = createSignal(1)
    const calls: number[] = []
    let shouldThrow = true
    const errors: unknown[] = []
    const prevReport = globalThis.reportError
    globalThis.reportError = (e: unknown) => errors.push(e)
    try {
      const w = watchValue(s, v => {
        calls.push(v)
        if (shouldThrow) throw new Error("boom")
      })
      s.set(2)
      await waitForMicrotask()
      expect(calls).toEqual([2])
      expect(errors.length).toBe(1)
      // 修复前:回调抛错跳过 re-arm,one-shot watcher 永久失效
      shouldThrow = false
      s.set(3)
      await waitForMicrotask()
      expect(calls).toEqual([2, 3])
      w!.unwatch(s)
    } finally {
      globalThis.reportError = prevReport
    }
  })
})

describe("watchValue disposal", () => {
  it("stops after dispose and does not re-arm from a queued microtask", async () => {
    const s = createSignal(1)
    let calls = 0
    const w = watchValue(s, () => {
      calls++
    })!
    s.set(2)
    w.dispose()
    await waitForMicrotask()
    expect(calls).toBe(0)
    s.set(3)
    await waitForMicrotask()
    expect(calls).toBe(0)
  })

  it("stops after unwatch(signal)", async () => {
    const s = createSignal(1)
    let calls = 0
    const w = watchValue(s, () => {
      calls++
    })!
    s.set(2)
    w.unwatch(s)
    await waitForMicrotask()
    // 取消订阅后连已排队的通知也不再送达，且之后的写入不会重新挂上 watcher。
    expect(calls).toBe(0)
    s.set(3)
    await waitForMicrotask()
    expect(calls).toBe(0)
  })
})

describe("watchValue — branded reactive nodes", () => {
  const brand = Symbol.for("kiko.reactive-node")

  it("watches a store node through its .signal and delivers frozen snapshots", async () => {
    const store = createStore({ user: { name: "Alice" } })
    const seen: { name: string; frozen: boolean }[] = []
    const w = watchValue<{ name: string }>(store.user, v => {
      seen.push({ name: v.name, frozen: Object.isFrozen(v) })
    })!
    expect(w).not.toBeNull()
    store.user.name.set("Bob")
    await waitForMicrotask()
    expect(seen).toEqual([{ name: "Bob", frozen: true }])
    store.user.name.set("Carol")
    await waitForMicrotask()
    expect(seen).toEqual([
      { name: "Bob", frozen: true },
      { name: "Carol", frozen: true },
    ])
    w.dispose()
  })

  it("accepts a branded node whose .signal is a real signal", async () => {
    const s = createSignal("a")
    const node = { get: () => s.get(), signal: s, [brand]: true }
    const seen: string[] = []
    const w = watchValue<string>(node, v => seen.push(v))!
    s.set("b")
    await waitForMicrotask()
    expect(seen).toEqual(["b"])
    w.dispose()
  })

  it("falls back to a computed around value.get() when .signal is absent", async () => {
    const s = createSignal(1)
    const node = { get: () => s.get() * 10, [brand]: true }
    const seen: number[] = []
    const w = watchValue<number>(node, v => seen.push(v))!
    s.set(2)
    await waitForMicrotask()
    s.set(3)
    await waitForMicrotask()
    expect(seen).toEqual([20, 30])
    w.dispose()
  })

  it("unwatch(wrapper) unwatches the normalised signal and stops delivery", async () => {
    const store = createStore({ a: 1 })
    let calls = 0
    const w = watchValue<number>(store.a, () => calls++)!
    expect(Signal.subtle.hasSources(w)).toBe(true)
    w.unwatch(store.a)
    expect(Signal.subtle.hasSources(w)).toBe(false)
    store.a.set(2)
    await waitForMicrotask()
    expect(calls).toBe(0)
    // A subsequent write must not re-arm the disposed watcher.
    store.a.set(3)
    await waitForMicrotask()
    expect(calls).toBe(0)
  })

  it("unwatch(normalised signal) also stops a branded watcher", async () => {
    const store = createStore({ a: 1 })
    let calls = 0
    const w = watchValue<number>(store.a, () => calls++)!
    w.unwatch(store.a.signal!)
    store.a.set(2)
    await waitForMicrotask()
    expect(calls).toBe(0)
  })
})

describe("computed write guard and error passthrough", () => {
  it("wraps a real signal write as SignalWriteError with the native error as cause", () => {
    const s = createSignal(1)
    const c = computed(() => {
      s.set(2)
      return s.get()
    })
    let thrown: unknown
    try {
      c.get()
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).name).toBe("SignalWriteError")
    expect((thrown as Error).message).toBe("Signal writes are not allowed inside a computed")
    // 线性核对原生 guard 错误：polyfill 抛出的是无消息的裸 Error
    expect((thrown as Error).cause).toBeInstanceOf(Error)
    expect(((thrown as Error).cause as Error).message).toBe("")
    // 写入被拒绝后，源信号保持原值（不会留下半个更新结果）
    expect(s.get()).toBe(1)
  })

  it("wraps a store write inside a computed without committing it", () => {
    const store = createStore({ a: 1 })
    const c = computed(() => {
      store.a.set(99)
      return store.a.get()
    })
    let thrown: unknown
    try {
      c.get()
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).name).toBe("SignalWriteError")
    expect(store.a.get()).toBe(1)
    expect(store.get()).toEqual({ a: 1 })
  })

  it("passes a user empty-message error through untouched even with polyfill frames below", () => {
    const original = new Error("")
    let thrown: unknown
    try {
      computed(() => {
        throw original
      }).get()
    } catch (err) {
      thrown = err
    }
    // 回归：用户错误在 computed 内抛出时，栈下游仍有 signal-polyfill 帧。
    // 不能被误判为原生写入保护错误，也不能替换成 SignalWriteError。
    expect(thrown).toBe(original)
    expect((thrown as Error).name).toBe("Error")
    expect((thrown as Error).message).toBe("")
    expect((thrown as Error).cause).toBeUndefined()
    expect((thrown as Error).name).not.toBe("SignalWriteError")
  })

  it("does not wrap an empty-message user error when the stack is unavailable", () => {
    const original = new Error("")
    Object.defineProperty(original, "stack", { value: undefined, configurable: true })
    let thrown: unknown
    try {
      computed(() => {
        throw original
      }).get()
    } catch (err) {
      thrown = err
    }
    // 栈不可用时保守放行：宁可少包一层，也不能把用户错误误报成写入违规。
    expect(thrown).toBe(original)
    expect((thrown as Error).name).not.toBe("SignalWriteError")
  })

  it("reports a store write from a watcher callback as the native watcher error, not SignalWriteError", () => {
    const store = createStore({ a: 1 })
    const trigger = createSignal(0)
    let thrown: unknown
    const watcher = new Signal.subtle.Watcher(() => {
      try {
        store.a.set(2)
      } catch (err) {
        thrown = err
      }
    })
    watcher.watch(trigger)
    trigger.set(1)
    watcher.unwatch(trigger)
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).name).not.toBe("SignalWriteError")
    expect((thrown as Error).message).toBe(
      "Writes to signals not permitted during Watcher callback",
    )
    // watcher 通知期间拒绝写入，根数据未被半提交
    expect(store.a.get()).toBe(1)
  })
})
