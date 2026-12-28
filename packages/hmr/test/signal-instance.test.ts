import { describe, it, expect, afterEach } from "bun:test"
import type { Signal } from "signal-polyfill"
import { registerSignalPolyfill } from "../src/signal-instance"

const KEY = Symbol.for("kiko:signal-polyfill")
const g = globalThis as Record<symbol, unknown>
const realSignal = g[KEY]

afterEach(() => {
  if (realSignal === undefined) delete g[KEY]
  else g[KEY] = realSignal
})

function fakeSignal(tag: string): typeof Signal {
  // 只需要 identity 不同的命名空间对象：registerSignalPolyfill 只比较引用。
  return { tag } as unknown as typeof Signal
}

describe("registerSignalPolyfill", () => {
  it("registers the first Signal namespace under the shared global symbol", () => {
    delete g[KEY]
    const first = fakeSignal("first")
    registerSignalPolyfill(first)
    expect(g[KEY]).toBe(first)
  })

  it("is idempotent when the same namespace is registered twice", () => {
    delete g[KEY]
    const shared = fakeSignal("shared")
    registerSignalPolyfill(shared)
    expect(() => registerSignalPolyfill(shared)).not.toThrow()
    expect(g[KEY]).toBe(shared)
  })

  it("fails fast when a second, different signal-polyfill copy loads", () => {
    delete g[KEY]
    registerSignalPolyfill(fakeSignal("first"))
    // 重复副本会让 watcher 节点图分裂、更新静默失效；必须显式抛错并给出修复提示。
    expect(() => registerSignalPolyfill(fakeSignal("second"))).toThrow(
      /Multiple copies of `signal-polyfill`/,
    )
    expect(() => registerSignalPolyfill(fakeSignal("third"))).toThrow(/bun dedupe signal-polyfill/)
    // 报错不得覆盖已登记的实例，后续正确副本仍能通过检查。
    const existing = g[KEY]
    registerSignalPolyfill(existing as typeof Signal)
    expect(g[KEY]).toBe(existing)
  })
})
