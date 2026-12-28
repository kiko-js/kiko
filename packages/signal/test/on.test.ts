import { describe, it, expect } from "bun:test"
import { on } from "../src/on"
import { effect } from "../src/effect"
import { createSignal } from "../src/signal"

function waitForMicrotask(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

describe("on", () => {
  it("runs on first run by default", async () => {
    const a = createSignal(1)
    let prev: number | undefined
    let runs = 0
    effect(
      on(
        () => a.get(),
        p => {
          prev = p
          runs++
        },
      ),
    )
    expect(runs).toBe(1)
    expect(prev).toBeUndefined()
  })

  it("passes the previous value on change", async () => {
    const a = createSignal(1)
    const prevs: (number | undefined)[] = []
    effect(
      on(
        () => a.get(),
        p => {
          prevs.push(p)
        },
      ),
    )
    expect(prevs).toEqual([undefined])
    a.set(2)
    await waitForMicrotask()
    expect(prevs).toEqual([undefined, 1])
    a.set(3)
    await waitForMicrotask()
    expect(prevs).toEqual([undefined, 1, 2])
  })

  it("does not re-run when non-tracked signals change", async () => {
    const a = createSignal(1)
    const b = createSignal(100)
    let runs = 0
    effect(
      on(
        () => a.get(),
        () => {
          runs++
          b.get()
        },
      ),
    )
    expect(runs).toBe(1)
    b.set(200)
    await waitForMicrotask()
    expect(runs).toBe(1)
    a.set(2)
    await waitForMicrotask()
    expect(runs).toBe(2)
  })

  it("supports an array of deps", async () => {
    const a = createSignal(1)
    const b = createSignal(10)
    const prevs: (number[] | undefined)[] = []
    effect(
      on([() => a.get(), () => b.get()], p => {
        prevs.push(p)
      }),
    )
    expect(prevs).toEqual([undefined])
    a.set(2)
    await waitForMicrotask()
    expect(prevs[1]).toEqual([1, 10])
    b.set(20)
    await waitForMicrotask()
    expect(prevs[2]).toEqual([2, 10])
  })

  it("defers the first run with defer: true", async () => {
    const a = createSignal(1)
    let runs = 0
    let prev: number | undefined
    const dispose = effect(
      on(
        () => a.get(),
        p => {
          prev = p
          runs++
        },
        { defer: true },
      ),
    )
    expect(runs).toBe(0)
    a.set(2)
    await waitForMicrotask()
    expect(runs).toBe(1)
    expect(prev).toBe(1)
    dispose()
  })

  it("runs a cleanup returned from the callback before the next run", async () => {
    const a = createSignal(1)
    const log: string[] = []
    effect(
      on(
        () => a.get(),
        p => {
          if (p !== undefined) log.push(`fn:${p}`)
          return () => log.push("cleanup")
        },
      ),
    )
    // 首次运行：p 为 undefined，仅注册 cleanup
    expect(log).toEqual([])
    a.set(2)
    await waitForMicrotask()
    // 先跑上次的 cleanup，再执行 fn（收到旧值 1）
    expect(log).toEqual(["cleanup", "fn:1"])
    a.set(3)
    await waitForMicrotask()
    expect(log).toEqual(["cleanup", "fn:1", "cleanup", "fn:2"])
  })

  it("defers the first run and still runs cleanup before the next run and on dispose", async () => {
    const a = createSignal(1)
    const log: string[] = []
    const dispose = effect(
      on(
        () => a.get(),
        p => {
          if (p !== undefined) log.push(`fn:${p}`)
          return () => log.push(`cleanup:${p}`)
        },
        { defer: true },
      ),
    )

    // defer 首轮不执行 fn，也不注册 cleanup
    expect(log).toEqual([])

    a.set(2)
    await waitForMicrotask()
    // 第一次真正执行：prev 是 1，此时还没有可清理的上一次 fn
    expect(log).toEqual(["fn:1"])

    a.set(3)
    await waitForMicrotask()
    // 第二次执行前先清理上一次 fn(1)，再执行 fn(2)
    expect(log).toEqual(["fn:1", "cleanup:1", "fn:2"])

    dispose()
    // dispose 时清理最后一次 fn(2)
    expect(log).toEqual(["fn:1", "cleanup:1", "fn:2", "cleanup:2"])
  })

  it("P6: single-dependency on() passes the previous value (no array path)", async () => {
    const a = createSignal(1)
    const prevs: (number | undefined)[] = []
    effect(
      on(
        () => a.get(),
        p => {
          prevs.push(p)
        },
      ),
    )
    expect(prevs).toEqual([undefined])
    a.set(5)
    await waitForMicrotask()
    expect(prevs).toEqual([undefined, 1])
    a.set(9)
    await waitForMicrotask()
    expect(prevs).toEqual([undefined, 1, 5])
  })

  it("array deps with defer: true skips the first run and reports the next previous values", async () => {
    const a = createSignal(1)
    const b = createSignal(10)
    const prevs: (number[] | undefined)[] = []
    const dispose = effect(
      on(
        [() => a.get(), () => b.get()],
        p => {
          prevs.push(p)
        },
        { defer: true },
      ),
    )
    expect(prevs).toEqual([])
    a.set(2)
    await waitForMicrotask()
    expect(prevs).toEqual([[1, 10]])
    b.set(20)
    await waitForMicrotask()
    expect(prevs).toEqual([
      [1, 10],
      [2, 10],
    ])
    dispose()
  })

  it("P6: single-dependency on() with defer passes the previous value", async () => {
    const a = createSignal(1)
    const prevs: (number | undefined)[] = []
    effect(
      on(
        () => a.get(),
        p => {
          prevs.push(p)
        },
        { defer: true },
      ),
    )
    expect(prevs).toEqual([])
    a.set(5)
    await waitForMicrotask()
    expect(prevs).toEqual([1])
  })
})

describe("on error recovery", () => {
  it("advances prev when the callback throws", () => {
    let first = true
    const seen: unknown[] = []
    const fn = on(
      () => 1,
      prev => {
        if (first) {
          first = false
          throw new Error("boom")
        }
        seen.push(prev)
      },
    )
    expect(() => fn()).toThrow("boom")
    fn()
    // 回调抛错后 prev 仍推进为上一轮依赖值 1，而不是停留在 undefined。
    expect(seen).toEqual([1])
  })
})
