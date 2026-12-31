import { Signal } from "signal-polyfill"
import { registerSignalPolyfill } from "./signal-instance"
import { isReactiveNode, type ReactiveNode } from "./reactive-node"
import { getSignalHooks } from "./runtime-hooks"

registerSignalPolyfill(Signal)
export { registerSignalPolyfill }

/** A reactive source: a standard signal or a branded reactive node. */
export type SignalSource<T> = Signal.State<T> | Signal.Computed<T> | ReactiveNode<T>

/**
 * Create a standard `Signal.State<T>` — the TC39 Signals interface provided by
 * signal-polyfill.  Other kiko packages consume only this standard type;
 * they never import from /signal.
 *
 * Participates in HMR instance reuse and SSR capture/restore when
 * `@kikojs/dom` is loaded (via the shared `kiko:signal-hooks` global). Without
 * those hooks the behaviour is unchanged (plain `Signal.State`).
 *
 * Pass `{ key: "name" }` to give the signal a stable SSR restore identity: the
 * server captures the key alongside the value, and the client restores by key
 * (even when signals are created in a different order or after an `await`).
 * Old payloads without keys keep the positional restore contract.
 */
export function createSignal<T>(initial: T, options?: { key?: string }): Signal.State<T> {
  const key = options?.key
  if (key !== undefined && typeof key !== "string") {
    throw new TypeError("[kiko] createSignal option `key` must be a string")
  }
  const hooks = getSignalHooks()
  // HMR 热替换模式：实例/模块作用域内复用旧信号对象（身份与值保留）。
  // 水合期例外：此时必须走下面的恢复路径消费 SSR 快照，HMR 复用会把快照
  // 整体吞掉（组件信号在 dev 下全部退回初始值）。
  //
  // `process.env.NODE_ENV` 是给 bundler（Bun / Vite / esbuild / webpack）的
  // 裸字面量：构建期被静态替换为字面量，生产构建下整个分支连同
  // HMR 全局注册表访问一起被 DCE——生产包不含 HMR 代码。因此这里刻意
  // 不加 `typeof process` 守卫（那会让表达式无法折叠）。
  if (process.env.NODE_ENV !== "production" && !hooks?.isHydrating?.()) {
    const registry = (globalThis as Record<symbol, unknown>)[Symbol.for("kiko:hmr")] as
      | { takeSignal?(initial: unknown): unknown }
      | undefined
    const hmr = registry?.takeSignal?.(initial)
    if (hmr) return hmr as Signal.State<T>
  }
  // 恢复模式：用序列化值替代初始值（客户端水合前恢复服务端状态）。
  // 捕获模式：记录信号供序列化（服务端渲染后嵌入 HTML）。
  let value = initial
  if (hooks?.restore) {
    const restored = hooks.restore(initial, key)
    value = restored.value as T
  }
  const sig = new Signal.State(value)
  hooks?.track?.(sig, key)
  return sig
}

/**
 * Type guard: true for any standard watchable signal (`State` or `Computed`).
 *
 * kiko's consumer-facing reactive wrappers (store proxy nodes, DOM reactive
 * accessors, router `ReactiveSnapshot`) carry the shared
 * `Symbol.for("kiko.reactive-node")` brand and are accepted first — including
 * callable ones. The check is intentionally identical to `@kikojs/dom`'s
 * `isSignal()`:
 * 1. branded reactive nodes;
 * 2. the polyfill's own brand checks (`Signal.isState` / `Signal.isComputed`);
 * 3. constructor-name fallback ("State" / "Computed") for foreign copies;
 * 4. collection-shaped objects are rejected (`has()` or collection tags);
 * 5. generic get+set duck-typing for foreign objects (not callables).
 *
 * `State` exposes `get`+`set`, `Computed` exposes `get` only; both are named
 * identically across copies. Native collections such as `Map`, `Headers` and
 * `URLSearchParams` also expose `get`/`set`; they are excluded explicitly (a
 * signal never has `has()`), so callers like `watchValue` do not mistake them
 * for writable signals. kiko's own entry points (`@kikojs/signal` /
 * `@kikojs/dom`) fail fast at startup when two signal-polyfill copies are
 * loaded (see `registerSignalPolyfill` above); this guard remains as defense
 * for foreign values.
 */
export function isSignal(
  value: unknown,
): value is Signal.State<unknown> | Signal.Computed<unknown> | ReactiveNode<unknown> {
  // 1. Branded reactive wrappers (callable or object): store nodes, DOM
  // accessors, router snapshots.
  if (isReactiveNode(value)) return true
  // Non-branded primitives/callables are never signals. The guard also keeps
  // `Signal.isState(null)` safe: the polyfill's brand check expects an object
  // receiver and throws on `null`.
  if (value === null || typeof value !== "object") return false

  // 2. Prefer the polyfill's own brand checks when present. They are
  // authoritative and cannot be confused by native collections that share the
  // get/set shape.
  const isState = (Signal as { isState?: (s: unknown) => boolean }).isState
  const isComputed = (Signal as { isComputed?: (s: unknown) => boolean }).isComputed
  if (typeof isState === "function" && isState(value)) return true
  if (typeof isComputed === "function" && isComputed(value)) return true

  const v = value as Record<PropertyKey, unknown>
  if (typeof v.get !== "function") return false

  // 3. Constructor-name fallback (foreign signal-polyfill copies).
  const ctor = (value as { constructor?: { name?: string } }).constructor
  const name = ctor?.name
  if (name === "State" || name === "Computed") return true

  // 4. Map / Headers / URLSearchParams and friends are collection-shaped: they
  // expose has() alongside get(), which no signal does. Never treat them as
  // signals.
  if (typeof v.has === "function") return false
  const tag = Object.prototype.toString.call(value)
  if (
    tag === "[object Map]" ||
    tag === "[object Set]" ||
    tag === "[object WeakMap]" ||
    tag === "[object WeakSet]" ||
    tag === "[object Headers]" ||
    tag === "[object URLSearchParams]"
  ) {
    return false
  }

  // 5. Generic fallback: any get+set accessor object is treated as a
  // State-like signal.
  return typeof v.set === "function"
}
