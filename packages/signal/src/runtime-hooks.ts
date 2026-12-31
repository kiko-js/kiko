import type { Signal } from "signal-polyfill"

/**
 * Runtime hooks installed by `@kikojs/dom` (at module load of its `signal.ts`)
 * so that `@kikojs/signal`'s `createSignal()` participates in the same
 * HMR/SSR machinery as the DOM signal without importing DOM code.
 *
 * The registry is a `globalThis` singleton keyed by `Symbol.for(...)` so dual
 * package loads (source + dist) share one slot. Lookups are lazy (at call
 * time), so loading `@kikojs/signal` before `@kikojs/dom` still works once DOM
 * has loaded, and the signal package works standalone (hooks absent).
 */
export interface SignalHooks {
  /** True while a DOM hydration root is evaluating (HMR reuse is skipped). */
  isHydrating?: () => boolean
  /** Consume the SSR restored value for `key` (or next positional slot), falling back to `initial`. */
  restore?: (initial: unknown, key?: string) => { value: unknown; restored: boolean }
  /** Record a signal (and optional SSR restore key) for capture. */
  track?: (sig: Signal.State<unknown>, key?: string) => void
  /**
   * False while an SSR render window is active: effects must not run or
   * register watchers in that window.
   */
  shouldRunEffects?: () => boolean
}

export const SIGNAL_HOOKS_KEY: unique symbol = Symbol.for("kiko:signal-hooks")

/** Read the hooks installed by `@kikojs/dom`; `undefined` when absent. */
export function getSignalHooks(): SignalHooks | undefined {
  try {
    const hooks = (globalThis as Record<symbol, unknown>)[SIGNAL_HOOKS_KEY]
    return hooks !== null && typeof hooks === "object" ? (hooks as SignalHooks) : undefined
  } catch {
    return undefined
  }
}
