import { Signal } from "signal-polyfill"
import { registerSignalPolyfill } from "./signal-instance"

registerSignalPolyfill(Signal)
export { registerSignalPolyfill }

/**
 * Create a standard `Signal.State<T>` — the TC39 Signals interface provided by
 * signal-polyfill.  Other kiko packages consume only this standard type;
 * they never import from /signal.
 */
export function createSignal<T>(initial: T): Signal.State<T> {
  return new Signal.State(initial)
}

/**
 * Type guard: true for any standard watchable signal (`State` or `Computed`).
 *
 * Prefers the polyfill's own brand checks (`Signal.isState` / `Signal.isComputed`)
 * when available. Falls back to duck-typing (constructor-name + accessor shape)
 * instead of `instanceof` so a signal created by another copy of
 * `signal-polyfill` (or a compatible non-kiko implementation) is still
 * recognised. kiko's own entry points (`@kikojs/signal` / `@kikojs/dom`) fail
 * fast at startup when two signal-polyfill copies are loaded (see
 * `registerSignalPolyfill` above); this guard remains as defense for foreign
 * values. `State` exposes `get`+`set`, `Computed` exposes `get` only; both are
 * named "State"/"Computed" identically across copies. kiko store proxy nodes
 * are callable proxies (typeof "function") and are therefore excluded by the
 * typeof guard before any shape check runs.
 *
 * Native collections such as `Map`, `Headers` and `URLSearchParams` also expose
 * `get`/`set`; they are excluded explicitly (a signal never has `has()`), so
 * callers like `watchValue` do not mistake them for writable signals.
 */
export function isSignal(
  value: unknown,
): value is Signal.State<unknown> | Signal.Computed<unknown> {
  if (value === null || typeof value !== "object") return false
  const v = value as Record<PropertyKey, unknown>
  if (typeof v.get !== "function") return false

  // Prefer the polyfill's own brand checks when present. They are authoritative
  // and cannot be confused by native collections that share the get/set shape.
  const isState = (Signal as { isState?: (s: unknown) => boolean }).isState
  const isComputed = (Signal as { isComputed?: (s: unknown) => boolean }).isComputed
  if (typeof isState === "function" && isState(value)) return true
  if (typeof isComputed === "function" && isComputed(value)) return true

  const ctor = (value as { constructor?: { name?: string } }).constructor
  const name = ctor?.name
  if (name === "State" || name === "Computed") return true

  // Map / Headers / URLSearchParams and friends are collection-shaped: they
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

  // Generic fallback: any get+set accessor object is treated as a State-like signal.
  return typeof v.set === "function"
}
