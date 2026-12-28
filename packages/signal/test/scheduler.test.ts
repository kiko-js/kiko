import { describe, it, expect } from "bun:test"
import { batch, untrack } from "../src/scheduler"
import { effect } from "../src/effect"
import { computed } from "../src/computed"
import { createSignal } from "../src/signal"

function waitForMicrotask(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

describe("batch", () => {
  it("coalesces multiple signal writes into a single effect run", async () => {
    const a = createSignal(1)
    const b = createSignal(1)
    let runs = 0
    effect(() => {
      a.get()
      b.get()
      runs++
    })
    expect(runs).toBe(1)
    batch(() => {
      a.set(2)
      b.set(2)
      a.set(3)
    })
    await waitForMicrotask()
    expect(runs).toBe(2)
  })

  it("preserves the return value", () => {
    const result = batch(() => 42)
    expect(result).toBe(42)
  })

  it("flushes on outermost batch exit when nested", async () => {
    const a = createSignal(0)
    let runs = 0
    effect(() => {
      a.get()
      runs++
    })
    expect(runs).toBe(1)
    batch(() => {
      a.set(1)
      batch(() => {
        a.set(2)
      })
      // inner batch must not flush
      expect(runs).toBe(1)
    })
    await waitForMicrotask()
    expect(runs).toBe(2)
  })

  it("recovers when the batch body throws", async () => {
    const a = createSignal(0)
    let runs = 0
    effect(() => {
      a.get()
      runs++
    })
    expect(runs).toBe(1)
    // batchDepth 在 finally 中恢复：抛错后写入仍能正常 flush
    expect(() =>
      batch(() => {
        a.set(1)
        throw new Error("boom")
      }),
    ).toThrow("boom")
    await waitForMicrotask()
    expect(runs).toBe(2)
    a.set(2)
    await waitForMicrotask()
    expect(runs).toBe(3)
  })
})

describe("untrack", () => {
  it("reads a signal without subscribing", async () => {
    const a = createSignal(1)
    const b = createSignal(10)
    let runs = 0
    effect(() => {
      a.get()
      untrack(() => b.get())
      runs++
    })
    expect(runs).toBe(1)
    b.set(20)
    await waitForMicrotask()
    expect(runs).toBe(1)
    a.set(2)
    await waitForMicrotask()
    expect(runs).toBe(2)
  })

  it("returns the inner value", () => {
    const a = createSignal("hi")
    expect(untrack(() => a.get())).toBe("hi")
  })

  it("does not break computed tracking", () => {
    const a = createSignal(2)
    const c = computed(() => untrack(() => a.get()) * 3)
    expect(c.get()).toBe(6)
    a.set(4)
    // computed reads a via untrack, so it never subscribed — stale value
    expect(c.get()).toBe(6)
  })
})

describe("circular effect guard", () => {
  it("cuts a cross-effect cycle without dropping unrelated effects", async () => {
    const errors: unknown[] = []
    const prevReport = globalThis.reportError
    globalThis.reportError = (e: unknown) => errors.push(e)
    try {
      const a = createSignal(0)
      const b = createSignal(0)
      // 交叉循环:A 写 a(依赖 b),B 写 b(依赖 a),互相失效级联。
      // 单 effect 自写会被 polyfill 吸收(求值期间的失效),不会级联。
      effect(() => a.set(b.get() + 1))
      effect(() => b.set(a.get() + 1))
      const c = createSignal(0)
      let cRuns = 0
      effect(() => {
        c.get()
        cRuns++
      })
      // 外部写入启动级联:交替重排,预算在 ~200 轮后切断
      b.set(5)
      for (let i = 0; i < 400; i++) await waitForMicrotask()
      expect(errors.length).toBeGreaterThan(0)
      // 循环被切断后值不再增长
      const aVal = a.get()
      const bVal = b.get()
      await waitForMicrotask()
      expect(a.get()).toBe(aVal)
      expect(b.get()).toBe(bVal)
      // 无关 effect 不受影响,后续更新照常
      expect(cRuns).toBe(1)
      c.set(1)
      await waitForMicrotask()
      expect(cRuns).toBe(2)
    } finally {
      globalThis.reportError = prevReport
    }
  })
})

describe("batch synchronous semantics", () => {
  it("does not stay batched across await", async () => {
    const s = createSignal(0)
    const runs: number[] = []
    effect(() => runs.push(s.get()))
    await batch(async () => {
      s.set(1)
      await Promise.resolve()
      s.set(2)
    })
    // 同步段的两笔写入（写入 1 后立刻 await）在微任务 flush 中合并为一次；
    // await 之后的写入是新的调度周期，不会被外层 batch 延后合并。
    expect(runs.length).toBeGreaterThanOrEqual(2)
    expect(runs[runs.length - 1]).toBe(2)
  })
})

describe("effect error isolation", () => {
  it("isolates a throwing effect so sibling effects still run and later flushes work", async () => {
    const a = createSignal(0)
    const b = createSignal(0)
    const reported: unknown[] = []
    const prevReport = globalThis.reportError
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      let bRuns = 0
      // The first effect throws on every re-run; the sibling must still run.
      effect(() => {
        a.get()
        throw new Error("bad effect")
      })
      effect(() => {
        b.get()
        bRuns++
      })
      expect(bRuns).toBe(1)
      a.set(1)
      await waitForMicrotask()
      expect(reported.length).toBeGreaterThan(0)
      expect((reported[0] as Error).message).toBe("bad effect")
      // A later flush still drives the healthy sibling.
      b.set(1)
      await waitForMicrotask()
      expect(bRuns).toBe(2)
    } finally {
      globalThis.reportError = prevReport
    }
  })

  it("reports a throwing effect through the host hook instead of rejecting", async () => {
    const s = createSignal(0)
    const reported: unknown[] = []
    const prevReport = globalThis.reportError
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      effect(() => {
        s.get()
        throw new Error("boom")
      })
      s.set(1)
      // The microtask flush must not produce an unhandled rejection.
      await waitForMicrotask()
      expect(reported.map(e => (e as Error).message)).toContain("boom")
    } finally {
      globalThis.reportError = prevReport
    }
  })
})
