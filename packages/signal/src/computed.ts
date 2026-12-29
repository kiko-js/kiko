import { Signal } from "signal-polyfill"
import { isSignal, type SignalSource } from "./signal"
import { isReactiveNode, type ReactiveNode } from "./reactive-node"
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

/** Unwrap a value that may be a signal or branded reactive node; plain values pass through. */
export function toSignalValue<T>(value: T | SignalSource<T>): T {
  if (isSignal(value)) return value.get()
  return value as T
}

/**
 * Normalise a branded reactive node to a real watchable signal (`value.signal`
 * when it is a genuine signal, otherwise a computed around `value.get()`).
 * `signal-polyfill`'s `Watcher.watch()` rejects wrappers, so never hand it one.
 */
function normaliseWatchSource<T>(value: SignalSource<T>): Signal.State<T> | Signal.Computed<T> {
  if (!isReactiveNode(value)) {
    if (isPolyfillSignal(value) || !isSignal(value)) {
      return value as Signal.State<T> | Signal.Computed<T>
    }
    // Duck-typed get+set objects pass `isSignal()` but are not watchable by
    // signal-polyfill; derive a computed from `.get()` so `watchValue` never
    // throws for them.
    return createWatchComputed(() => (value as { get(): T }).get())
  }
  const candidate = value.signal
  if (candidate !== undefined && candidate !== value && isPolyfillSignal(candidate)) {
    const target = candidate as Signal.State<T> | Signal.Computed<T>
    // An unread Computed candidate (e.g. a keyed For item accessor) needs
    // priming/refresh like our synthesized wrappers.
    if (isComputedSignal(target)) generatedWatchComputeds.add(target)
    return target
  }
  return createWatchComputed(() => value.get())
}

/**
 * Computed wrappers synthesised by `normaliseWatchSource` for branded nodes
 * without a genuine `.signal` — the only sources that need priming (they reach
 * `Watcher.watch()` without having been read first). Raw signals keep their
 * existing semantics.
 */
const generatedWatchComputeds = new WeakSet<object>()

/** True for a genuine polyfill signal (not a branded wrapper / duck-typed object). */
function isPolyfillSignal(
  value: unknown,
): value is Signal.State<unknown> | Signal.Computed<unknown> {
  const isState = (Signal as { isState?: (s: unknown) => boolean }).isState
  const isComputed = (Signal as { isComputed?: (s: unknown) => boolean }).isComputed
  if (typeof isState === "function" && isState(value)) return true
  if (typeof isComputed === "function" && isComputed(value)) return true
  return value instanceof Signal.State || value instanceof Signal.Computed
}

/** True for a genuine polyfill Computed (used to prime a `.signal` candidate). */
function isComputedSignal(value: unknown): boolean {
  const isComputed = (Signal as { isComputed?: (s: unknown) => boolean }).isComputed
  if (typeof isComputed === "function") return isComputed(value)
  return value instanceof Signal.Computed
}

/** Wrap a non-watchable but signal-like / branded source in a primed computed. */
function createWatchComputed<T>(read: () => T): Signal.Computed<T> {
  const wrapper = new Signal.Computed(read)
  generatedWatchComputeds.add(wrapper)
  // Evaluate once so the computed has dependency edges before it is watched
  // (signal-polyfill's Watcher.watch() does not evaluate computeds).
  try {
    wrapper.get()
  } catch {
    // Errors surface through the callback's next read; priming must not report
    // them as unhandled.
  }
  return wrapper
}

/**
 * Read a signal once so a computed watcher actually evaluates and links its
 * dependencies. `signal-polyfill`'s `Watcher.watch()` does not evaluate a
 * computed; an unevaluated (or dirty) computed would never notify and would
 * stay dead after re-arm.
 */
function primeWatchSource(signal: Signal.State<unknown> | Signal.Computed<unknown>): void {
  if (!generatedWatchComputeds.has(signal)) return
  try {
    signal.get()
  } catch {
    // Swallow priming errors silently: genuine failures are surfaced by the
    // consumer's callback/read path.
  }
}

/**
 * A watcher returned by `watchValue` for signal inputs. `dispose()` (or
 * `unwatch(signal)`) permanently stops it: queued microtasks no longer run the
 * callback and the watcher is never re-armed.
 *
 * `unwatch()` accepts either the real watched signal or the original branded
 * reactive node passed to `watchValue` (mapped to the normalised signal).
 */
export type DisposableWatcher = Signal.subtle.Watcher & {
  dispose(): void
  unwatch(
    ...signals: (Signal.State<unknown> | Signal.Computed<unknown> | ReactiveNode<unknown>)[]
  ): void
}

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
  value: T | SignalSource<T>,
  callback: (value: T) => void,
): DisposableWatcher | null {
  if (!isSignal(value)) {
    callback(value as T)
    return null
  }

  const source = value as SignalSource<T>
  // Branded nodes (store nodes, reactive accessors, router snapshots) are
  // normalised before watching; the callback still reads through the original
  // wrapper so store snapshots stay frozen/user-visible.
  const signal = normaliseWatchSource(source)
  // Prime before watching so a synthesised fallback computed wrapper
  // establishes its dependencies (raw signals are not primed).
  primeWatchSource(signal)
  let disposed = false

  const watcher = new Signal.subtle.Watcher(() => {
    if (disposed) return
    queueMicrotask(() => {
      if (disposed) return
      // 回调抛错不得让 one-shot watcher 永久失效：错误上报后仍在
      // finally 中 re-arm，后续更新照常送达。
      try {
        callback(source.get())
      } catch (err) {
        reportError(err)
      } finally {
        if (!disposed) {
          // Re-evaluate a dirty fallback computed so the re-armed watcher has
          // fresh dependency edges. Re-arm with no arguments: the watched
          // source set is unchanged, and passing it again would append
          // duplicate producer entries on every update.
          primeWatchSource(signal)
          watcher.watch()
        }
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
  // watched signal as disposal too so a later microtask cannot re-arm. Accept
  // the original branded wrapper as well: it is mapped to the normalised
  // signal actually watched by the polyfill.
  const baseUnwatch = watcher.unwatch.bind(watcher)
  watcher.unwatch = ((
    ...inputs: (Signal.State<unknown> | Signal.Computed<unknown> | ReactiveNode<unknown>)[]
  ) => {
    const targets: (Signal.State<unknown> | Signal.Computed<unknown>)[] = []
    for (const input of inputs) {
      if (input === source || input === signal) {
        targets.push(signal)
        continue
      }
      // A branded wrapper other than the watched source cannot be one of this
      // watcher's normalised sources; ignore it (unwatching a non-watched
      // signal is a no-op). Real signals pass through.
      if (isReactiveNode(input)) continue
      targets.push(input as Signal.State<unknown> | Signal.Computed<unknown>)
    }
    if (targets.length > 0) baseUnwatch(...targets)
    if (!disposed && !Signal.subtle.hasSources(watcher)) {
      disposed = true
    }
  }) as DisposableWatcher["unwatch"]

  watcher.watch(signal)
  return watcher
}
