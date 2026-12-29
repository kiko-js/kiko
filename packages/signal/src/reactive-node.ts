/**
 * Reactive-node brand shared across kiko packages.
 *
 * A reactive node is a callable/object wrapper that is *not* a standard
 * `Signal.State` / `Signal.Computed` but still behaves like a watchable value
 * for kiko's consumer-facing APIs:
 * - `@kikojs/signal` store proxy nodes (`store.user`);
 * - DOM-level reactive accessors (keyed `For` item / `index` accessors);
 * - `@kikojs/router` `ReactiveSnapshot` proxies.
 *
 * The brand lives on `globalThis`-stable `Symbol.for` so independently built
 * copies of the packages agree on identity. `isSignal()` recognises branded
 * values; the watcher helpers normalise them through `.signal` (or a computed
 * around `.get()` as a fallback) before calling `Watcher.watch()`.
 */
export const REACTIVE_NODE_BRAND: unique symbol = Symbol.for("kiko.reactive-node")

export interface ReactiveNode<T> {
  get(): T
  /** Underlying watchable signal when the wrapper has one (store nodes may omit it under `ref`). */
  readonly signal?: unknown
}

/** True for any branded reactive wrapper (or a proxy that forwards the brand). */
export function isReactiveNode(value: unknown): value is ReactiveNode<unknown> {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false
  try {
    return (value as Record<PropertyKey, unknown>)[REACTIVE_NODE_BRAND] === true
  } catch {
    return false
  }
}
