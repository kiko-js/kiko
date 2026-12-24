import { describe, it, expect } from "bun:test"
import { Signal } from "signal-polyfill"
import { registerSignalPolyfill } from "../src/signal-instance"
import { createSignal } from "../src/signal"

const KEY = Symbol.for("kiko:signal-polyfill")

function globalSlot(): Record<symbol, unknown> {
  return globalThis as Record<symbol, unknown>
}

describe("signal-polyfill singleton guard", () => {
  it("records the Signal namespace when the entry loads", () => {
    createSignal(0)
    expect(globalSlot()[KEY]).toBe(Signal)
  })

  it("is idempotent for the same namespace", () => {
    const g = globalSlot()
    const saved = g[KEY]
    try {
      registerSignalPolyfill(Signal)
      registerSignalPolyfill(Signal)
      expect(g[KEY]).toBe(Signal)
    } finally {
      g[KEY] = saved
    }
  })

  it("throws a clear error when a different copy is registered", () => {
    const g = globalSlot()
    const saved = g[KEY]
    try {
      g[KEY] = { fake: true }
      expect(() => registerSignalPolyfill(Signal)).toThrow(/Multiple copies of `signal-polyfill`/)
      expect(() => registerSignalPolyfill(Signal)).toThrow(/bun dedupe signal-polyfill/)
    } finally {
      g[KEY] = saved
    }
  })

  it("fails fast when the module is loaded with a conflicting global", async () => {
    const g = globalSlot()
    const saved = g[KEY]
    g[KEY] = { fake: true }
    let error: unknown
    try {
      await import(`../src/signal.ts?dup=${Date.now()}`)
    } catch (err) {
      error = err
    } finally {
      g[KEY] = saved
    }
    expect(String((error as Error | undefined)?.message)).toContain(
      "Multiple copies of `signal-polyfill`",
    )

    // 恢复全局槽位后，全新求值的入口仍可正常加载。
    const fresh = await import(`../src/signal.ts?ok=${Date.now()}`)
    expect(typeof fresh.createSignal).toBe("function")
  })
})
