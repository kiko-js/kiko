import { Signal } from "signal-polyfill"
import type { WatchableSignal } from "./signal"

/**
 * DOM-side reactive-source contract.
 *
 * Besides standard `Signal.State` / `Signal.Computed`, the DOM runtime accepts
 * reactive wrappers that expose `.get()` and are recognised through a global
 * symbol brand:
 * - `@kikojs/signal` store proxy nodes (`store.name`);
 * - control-flow accessors (`For` keyed `item` / `index`);
 * - `@kikojs/router` `ReactiveSnapshot` proxies.
 *
 * `isSignal()` returns true for branded values; `watchSignals()` normalises them
 * to a real watchable signal (`value.signal`, or a computed around `value.get()`)
 * before handing them to `signal-polyfill`'s watcher.
 */
export const REACTIVE_NODE_BRAND: unique symbol = Symbol.for("kiko.reactive-node")

export interface ReactiveNode<T> {
  get(): T
  /** Underlying watchable signal when the wrapper has one. */
  readonly signal?: WatchableSignal<T>
}

/** A callable accessor (`item()`) that is also directly bindable as a signal. */
export type ReactiveAccessor<T> = (() => T) &
  ReactiveNode<T> & { readonly signal: WatchableSignal<T> }

/** Structural shape of a callable reactive snapshot (`useParams()` etc.). */
export interface ReactiveSnapshotLike<T> {
  (): T
  get(): T
}

/** A plain value or any reactive source accepted by DOM APIs. */
export type MaybeSignal<T> = T | WatchableSignal<T> | ReactiveNode<T> | ReactiveSnapshotLike<T>

/** True for any branded reactive wrapper (or a proxy that forwards the brand). */
export function isReactiveNode(value: unknown): value is ReactiveNode<unknown> {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false
  try {
    return (value as Record<PropertyKey, unknown>)[REACTIVE_NODE_BRAND] === true
  } catch {
    return false
  }
}

/**
 * Build a callable accessor that can be read via `item()`, `item.get()`, or
 * bound directly as a child (`{item}`). It is branded so `isSignal()` and the
 * DOM binding paths subscribe to `signal`.
 */
export function createReactiveAccessor<T>(
  read: () => T,
  signal: WatchableSignal<T>,
): ReactiveAccessor<T> {
  const accessor = (() => read()) as unknown as ReactiveAccessor<T>
  const record = accessor as unknown as Record<PropertyKey, unknown>
  record.get = () => read()
  record.signal = signal
  Object.defineProperty(accessor, REACTIVE_NODE_BRAND, { value: true })
  return accessor
}

/**
 * Accessor backed by a private `Signal.State` — used by SSR's one-shot list
 * rendering so keyed `For` children receive the same signal-like shape as on
 * the client without creating a `createSignal()` that would desync the SSR
 * signal-capture order.
 */
export function createStaticReactiveAccessor<T>(value: T): ReactiveAccessor<T> {
  const state = new Signal.State<T>(value)
  return createReactiveAccessor(() => state.get(), state)
}

/**
 * A root passed to `render()` / `hydrate()` may be a node, fragment, array,
 * signal, control-flow fragment, or a thunk (`() => <App />`). Branded reactive
 * wrappers are values, not thunks; only plain functions are invoked.
 */
export function resolveRootValue(value: unknown): unknown {
  if (typeof value === "function" && !isReactiveNode(value)) {
    return resolveRootValue((value as () => unknown)())
  }
  return value
}

/** Fail fast when a plain getter function is passed where a value/signal is expected. */
export function assertReactiveSource(value: unknown, component: string, prop: string): void {
  if (typeof value === "function" && !isReactiveNode(value)) {
    throw new TypeError(
      `[kiko] <${component}> ${prop}=... received a plain function. ` +
        `Getters like () => x.get() are not tracked: pass the signal itself ` +
        `(e.g. ${prop}={count}), a reactive accessor, or a computed.`,
    )
  }
}

/**
 * Fail fast when a plain function reaches a value slot that only renders
 * nodes/text/signals. Function children are only meaningful for control-flow
 * components (Show/For/ErrorBoundary/NoSSR/Suspend); silently stringifying them
 * produces function source text and hides the mistake.
 */
export function assertRenderableValue(value: unknown, context = "children"): void {
  if (typeof value === "function" && !isReactiveNode(value)) {
    throw new TypeError(
      `[kiko] ${context}: a plain function was passed where a node/value is rendered. ` +
        `Use a control-flow component (Show / For / ErrorBoundary / NoSSR / Suspend), ` +
        `or pass a component as JSX (<Comp />) instead of a bare function.`,
    )
  }
}

/**
 * Duplicate keys in keyed `For` are a correctness bug (entries would collapse on
 * the next update). Reject them up front in every renderer (client, hydration
 * adoption, SSR) with the same message and the first/last index pair.
 */
export function assertUniqueForKeys<T>(
  list: readonly T[],
  getKey: (item: T, index: number) => unknown,
): void {
  const seen = new Map<unknown, number>()
  for (let i = 0; i < list.length; i++) {
    const key = getKey(list[i] as T, i)
    if (seen.has(key)) {
      throw new TypeError(
        `[kiko] <For getKey> produced a duplicate key ${String(key)} at index ${i} ` +
          `(first used at index ${seen.get(key)}); keys must be unique`,
      )
    }
    seen.set(key, i)
  }
}
