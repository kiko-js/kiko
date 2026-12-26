import { Signal } from "signal-polyfill"
import { isSignal } from "./signal"
import { reportError } from "./report"
import { runWithoutScope } from "./scope"
import { SignalWriteError, isNativeSignalWriteGuardError, runInComputed } from "./write-guard"

/**
 * User-facing `computed()` values are read-only: writing inside them is almost
 * always a bug. signal-polyfill enables writes for every Computed, so we opt
 * each kiko `computed()` into signal-polyfill's native "no writes" context by
 * flipping that computed's internal consumer node flag.
 *
 * This is scoped to exactly the computeds created through this module (internal
 * `new Signal.Computed` users, such as `effect()` and control flow, are
 * unaffected) — and, unlike a global `Signal.State.prototype.set` monkey-patch,
 * it never mutates a shared prototype. Other TC39 Signal implementations and
 * any separately-loaded signal-polyfill copies are left completely alone
 * (kiko's own entries reject duplicate copies at startup).
 */

/**
 * Forbid signal writes while this `computed()`'s body runs.
 *
 * signal-polyfill stores each wrapper's reactive node behind a module-private
 * symbol; it consults `consumerAllowSignalWrites` on that node to decide whether
 * a write is permitted ([graph.ts]`producerUpdatesAllowed()`). We locate the node
 * by scanning the wrapper's own symbols — it is the only one that exposes a
 * `consumerAllowSignalWrites` field — and disable writes on it. If the node
 * cannot be located (e.g. a future polyfill layout), we bail out gracefully and
 * keep the default write-allowed behaviour rather than altering global state.
 */
function disallowSignalWrites(computed: Signal.Computed<unknown>): void {
  for (const sym of Object.getOwnPropertySymbols(computed)) {
    const node = (computed as unknown as Record<PropertyKey, unknown>)[sym] as
      | { consumerAllowSignalWrites?: boolean }
      | undefined
    if (node !== null && typeof node === "object" && "consumerAllowSignalWrites" in node) {
      node.consumerAllowSignalWrites = false
      return
    }
  }
}

/**
 * Create a standard `Signal.Computed<T>` — the TC39 Signals interface.
 * Other kiko packages consume only this standard type.
 */
export function computed<T>(fn: () => T): Signal.Computed<T> {
  const computedSignal = new Signal.Computed(() => {
    try {
      return runInComputed(() => runWithoutScope(fn))
    } catch (err) {
      // Only relay the polyfill's own bare-Error write guard as the actionable
      // kiko message; a user error that merely happens to have an empty message
      // must pass through untouched.
      if (isNativeSignalWriteGuardError(err)) {
        throw new SignalWriteError(err)
      }
      throw err
    }
  })
  disallowSignalWrites(computedSignal)
  return computedSignal
}

/** Unwrap a value that may be a signal; plain values pass through. */
export function toSignalValue<T>(value: T | Signal.State<T> | Signal.Computed<T>): T {
  if (isSignal(value)) return value.get() as T
  return value as T
}

/**
 * A watcher returned by `watchValue` for signal inputs. `dispose()` (or
 * `unwatch(signal)`) permanently stops it: queued microtasks no longer run the
 * callback and the watcher is never re-armed.
 */
export type DisposableWatcher = Signal.subtle.Watcher & { dispose(): void }

/**
 * Watch a signal (or plain value) and invoke `callback` on change.
 * For non-signal values the callback fires immediately and `null` is returned.
 * For signals, returns a watcher the caller is responsible for managing.
 *
 * Signal callbacks run on a microtask: `signal-polyfill` invokes watcher
 * callbacks synchronously inside the notification phase, where reading the
 * signal throws ("signal read during notification phase"). The microtask
 * defers the read until after the phase ends; the watcher is re-armed after
 * each callback (signal-polyfill watchers are one-shot).
 *
 * The returned watcher supports `dispose()` and is marked disposed when
 * `unwatch(signal)` removes the last watched source, so a queued microtask
 * cannot resurrect a stopped watcher.
 */
export function watchValue<T>(
  value: T | Signal.State<T> | Signal.Computed<T>,
  callback: (value: T) => void,
): DisposableWatcher | null {
  if (!isSignal(value)) {
    callback(value as T)
    return null
  }

  const signal = value as Signal.State<T> | Signal.Computed<T>
  let disposed = false

  const watcher = new Signal.subtle.Watcher(() => {
    if (disposed) return
    queueMicrotask(() => {
      if (disposed) return
      // 回调抛错不得让 one-shot watcher 永久失效：错误上报后仍在
      // finally 中 re-arm，后续更新照常送达。
      try {
        callback(signal.get())
      } catch (err) {
        reportError(err)
      } finally {
        if (!disposed) watcher.watch(signal)
      }
    })
  }) as DisposableWatcher

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    const sources = Signal.subtle.introspectSources(watcher)
    if (sources.length > 0) watcher.unwatch(...sources)
  }
  watcher.dispose = dispose

  // `unwatch(signal)` is part of the standard watcher API; treat removing the
  // watched signal as disposal too so a later microtask cannot re-arm.
  const baseUnwatch = watcher.unwatch.bind(watcher)
  watcher.unwatch = (...signals: (Signal.State<unknown> | Signal.Computed<unknown>)[]) => {
    baseUnwatch(...signals)
    if (!disposed && !Signal.subtle.hasSources(watcher)) {
      disposed = true
    }
  }

  watcher.watch(signal)
  return watcher
}
