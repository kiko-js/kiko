import { Signal } from "signal-polyfill"
import { trackSignal, nextRestoreValue, noteRestoreType } from "./signal-serialize"
import { isHydrating } from "./hydrate"
import { getSSRRealizeCache } from "./ssr-mode"
import { isReactiveNode, type ReactiveNode } from "./reactive"
import { registerWatcherDispose } from "./cleanup-registry"

/**
 * 启动时单例检查：`signal-polyfill` 是 peer dependency，同一 realm 内只应
 * 存在一份实例。重复副本会让 `Watcher` / `Computed` 的节点图各自为政，
 * 跨副本的读写不会触发通知——症状是 watcher/effect「静默失效」，极难排查。
 *
 * 用 `Symbol.for("kiko:signal-polyfill")` 在 `globalThis` 记录首次见到的
 * `Signal` 命名空间：`@kikojs/signal`、`@kikojs/dom`、`@kikojs/hmr` 各自在
 * 入口模块加载时登记，双包加载（源码 + dist）共享同一个 Symbol 键，
 * identity 一致则幂等通过；不一致直接抛错（fail-fast），避免带着坏掉的
 * 响应式图继续运行。
 */
const KIKO_SIGNAL_POLYFILL: unique symbol = Symbol.for("kiko:signal-polyfill")

export function registerSignalPolyfill(signal: typeof Signal): void {
  const g = globalThis as Record<symbol, unknown>
  const existing = g[KIKO_SIGNAL_POLYFILL]
  if (existing === undefined) {
    g[KIKO_SIGNAL_POLYFILL] = signal
    return
  }
  if (existing === signal) return
  throw new Error(
    "[kiko] Multiple copies of `signal-polyfill` detected at runtime. " +
      "@kikojs packages declare signal-polyfill as a peer dependency and require one shared " +
      "instance; duplicate copies silently break watcher/effect tracking. Deduplicate " +
      "signal-polyfill (for example `bun dedupe signal-polyfill`, or stop bundling your own " +
      "copy) so @kikojs/signal, @kikojs/dom and @kikojs/hmr load the same module instance.",
  )
}

registerSignalPolyfill(Signal)

const SIGNAL_HOOKS_KEY: unique symbol = Symbol.for("kiko:signal-hooks")

function restoreSignalValue(initial: unknown, key?: string): { value: unknown; restored: boolean } {
  const restored = nextRestoreValue(key)
  if (restored !== undefined) {
    noteRestoreType(restored, initial)
    return { value: restored, restored: true }
  }
  return { value: initial, restored: false }
}

/**
 * Install the shared runtime hooks consumed lazily by `@kikojs/signal`'s
 * `createSignal()` / `effect()`. `@kikojs/dom` owns the hydration, signal
 * capture/restore and SSR render-window state, so the signal package reaches
 * it through this `Symbol.for` global instead of importing DOM code.
 *
 * Overwriting an existing entry is acceptable (dual source + dist loads);
 * these functions only close over this module's own state. Loading
 * `@kikojs/signal` before `@kikojs/dom` simply means hooks are absent until
 * DOM loads; everything then behaves as a plain signal package.
 */
;(globalThis as Record<symbol, unknown>)[SIGNAL_HOOKS_KEY] = {
  isHydrating: () => isHydrating(),
  restore: restoreSignalValue,
  track: (sig: Signal.State<unknown>, key?: string) => trackSignal(sig, key),
  shouldRunEffects: () => getSSRRealizeCache() === null,
}

/**
 * A watchable signal — either `Signal.State` (writable) or `Signal.Computed`
 * (read-only derived).  Both expose `.get()` and are accepted by
 * `Signal.subtle.Watcher.watch()`.
 */
export type WatchableSignal<T> = Signal.State<T> | Signal.Computed<T>

/**
 * Any reactive source accepted by watchers: a real signal or a branded
 * reactive node (store node, reactive accessor, router snapshot).
 */
export type WatchSource<T = unknown> = WatchableSignal<T> | ReactiveNode<T>

export type Watcher = Signal.subtle.Watcher

/**
 * A plain signal-polyfill watcher with an explicit, permanent dispose.
 *
 * `unwatch()` accepts either the real watched signal or the original branded
 * reactive node passed to the helper (mapped to the normalised signal).
 */
export type DisposableWatcher = Watcher & {
  dispose(): void
  unwatch(...signals: (WatchableSignal<unknown> | ReactiveNode<unknown>)[]): void
}

/**
 * Type guard: true for any standard watchable signal.
 *
 * Identical semantics to `@kikojs/signal`'s `isSignal()`:
 * 1. branded reactive nodes (`Symbol.for("kiko.reactive-node")`), including
 *    callable ones (store nodes, DOM accessors, router snapshots);
 * 2. the polyfill's own brand checks (`Signal.isState` / `Signal.isComputed`);
 * 3. constructor-name fallback ("State" / "Computed") for foreign copies;
 * 4. collection-shaped objects are rejected (`has()` or collection tags);
 * 5. generic get+set duck-typing for foreign objects (not callables).
 *
 * Duck-typing (instead of `instanceof`) keeps signals created by another copy
 * of `signal-polyfill` (or a compatible non-kiko implementation) recognised.
 * kiko's own entry points (`@kikojs/signal` / `@kikojs/dom`) fail fast at
 * startup when two signal-polyfill copies are loaded (see
 * `registerSignalPolyfill` above); this guard remains as defense for foreign
 * values.
 */
export function isSignal(
  value: unknown,
): value is WatchableSignal<unknown> | ReactiveNode<unknown> {
  // 1. Branded reactive wrappers (callable or object).
  if (isReactiveNode(value)) return true
  // Non-branded primitives/callables are never signals. The guard also keeps
  // `Signal.isState(null)` safe: the polyfill's brand check expects an object
  // receiver and throws on `null`.
  if (value === null || typeof value !== "object") return false

  // 2. Prefer the polyfill's own brand checks when present.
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
  // expose has() alongside get(), which no signal does.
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

/**
 * True for a genuine `Signal.State` / `Signal.Computed` from this
 * signal-polyfill instance (not a branded wrapper and not merely duck-typed).
 * Foreign/duck-typed get+set objects are not watchable by `Watcher.watch()`;
 * `normaliseWatchSource` wraps those in a computed instead.
 */
function isPolyfillSignal(value: unknown): value is WatchableSignal<unknown> {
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

/**
 * Computed wrappers synthesised by `normaliseWatchSource` for branded nodes
 * without a genuine `.signal`. Only these need priming: they are the one case
 * where a computed reaches `Watcher.watch()` without having been read first.
 * Raw signals keep their existing semantics (e.g. ErrorBoundary watches a
 * computed that is expected to throw and is evaluated by its render callback).
 */
const generatedWatchComputeds = new WeakSet<object>()

/** Wrap a non-watchable but signal-like / branded source in a primed computed. */
function createWatchComputed<T>(read: () => T): Signal.Computed<T> {
  const computed = new Signal.Computed(read)
  generatedWatchComputeds.add(computed)
  // Evaluate once so the computed has dependency edges before it is watched
  // (signal-polyfill's Watcher.watch() does not evaluate computeds).
  try {
    computed.get()
  } catch {
    // Errors surface through the normal render/callback read path; priming
    // must not report them as unhandled.
  }
  return computed
}

/**
 * Normalise a reactive source to a real watchable signal for
 * `Signal.subtle.Watcher.watch()`: branded wrappers use `.signal` when it is a
 * genuine signal, otherwise a computed around `value.get()`. Never hands
 * signal-polyfill a branded wrapper.
 */
export function normaliseWatchSource<T>(value: WatchSource<T>): WatchableSignal<T> {
  if (!isReactiveNode(value)) {
    if (isPolyfillSignal(value) || !isSignal(value)) return value as WatchableSignal<T>
    // Duck-typed get+set objects pass `isSignal()` but are not watchable by
    // signal-polyfill; derive a computed from `.get()` so bindings never throw.
    return createWatchComputed(() => (value as { get(): T }).get())
  }
  const candidate = (value as ReactiveNode<T>).signal
  if (candidate !== undefined && candidate !== value && isPolyfillSignal(candidate)) {
    // A `.signal` candidate that is an unread Computed (e.g. a keyed For item
    // accessor) has no dependency edges yet. Track it so the watcher helpers
    // prime/refresh it like synthesized wrappers.
    if (isComputedSignal(candidate)) generatedWatchComputeds.add(candidate)
    return candidate as WatchableSignal<T>
  }
  return createWatchComputed(() => (value as ReactiveNode<T>).get())
}

/**
 * Read synthesised fallback computeds once so they actually evaluate and link
 * their dependencies. `signal-polyfill`'s `Watcher.watch()` links the watcher
 * to a computed node but never evaluates it, so an unevaluated (or dirty,
 * after a notification) computed would never notify — and re-arming with it
 * would leave the watcher permanently dead. Only `generatedWatchComputeds`
 * are primed; raw signals and real `.signal` candidates keep their existing
 * semantics. Read errors are swallowed: the binding/render or callback read
 * path surfaces them (ErrorBoundary watches a computed expected to throw).
 */
function primeWatchSignals(signals: readonly WatchableSignal<unknown>[]): void {
  for (const signal of signals) {
    if (!generatedWatchComputeds.has(signal)) continue
    try {
      signal.get()
    } catch {
      // See normaliseWatchSource: swallow priming errors silently; genuine
      // failures are caught/reported by the binding/render callback.
    }
  }
}

/**
 * Convenience: create a `Signal.State<T>` (standard TC39 Signals interface).
 *
 * Pass `{ key: "name" }` to give the signal a stable SSR restore identity:
 * the server captures the key with the value, and the client restores by key
 * (even when signal creation order differs or happens after an `await`).
 * Payloads from older servers without keys keep the positional restore contract.
 */
export function createSignal<T>(initial: T, options?: { key?: string }): Signal.State<T> {
  const key = options?.key
  if (key !== undefined && typeof key !== "string") {
    throw new TypeError("[kiko] createSignal option `key` must be a string")
  }
  // HMR 热替换模式：实例/模块作用域内复用旧信号对象（身份与值保留）。
  // 水合期例外：此时必须走下面的恢复路径消费 SSR 快照，HMR 复用会把快照
  // 整体吞掉（组件信号在 dev 下全部退回初始值）。
  //
  // `process.env.NODE_ENV` 是给 bundler（Bun / Vite / esbuild / webpack）的
  // 裸字面量：构建期被静态替换为字面量，生产构建下整个分支连同
  // HMR 全局注册表访问一起被 DCE——生产包不含 HMR 代码。因此这里刻意
  // 不加 `typeof process` 守卫（那会让表达式无法折叠）。浏览器侧代码必经
  // bundler 处理（`@kikojs/dom` 使用裸模块说明符，无法直接在浏览器解析），
  // 运行期不会真正求值 `process`。
  //
  // HMR 注册表只通过 `globalThis[Symbol.for("kiko:hmr")]` 读取（由
  // `@kikojs/dom/hmr` 安装），dom 核心不静态 import `@kikojs/hmr`——否则
  // 所有 SPA 用户都会被拖入 HMR 运行时（及其构建期依赖）。符号与字符串
  // 都写在 dev 分支内，确保生产构建能完整消除。
  if (process.env.NODE_ENV !== "production" && !isHydrating()) {
    const registry = (globalThis as Record<symbol, unknown>)[Symbol.for("kiko:hmr")] as
      | { takeSignal?(initial: unknown): unknown }
      | undefined
    const hmr = registry?.takeSignal?.(initial)
    if (hmr) return hmr as Signal.State<T>
  }
  // 恢复模式：用序列化值替代初始值（客户端水合前恢复服务端状态；keyed 信号
  // 可在水合同步窗口结束后按 key 迟到恢复，解决 async/乱序创建）
  const restored = nextRestoreValue(key)
  const value = restored !== undefined ? (restored as T) : initial
  if (restored !== undefined) noteRestoreType(restored, initial)
  const sig = new Signal.State(value)
  // 捕获模式：记录信号（及可选 key）供序列化（服务端渲染后嵌入 HTML）
  trackSignal(sig, key)
  return sig
}

/** Create a `Signal.subtle.Watcher` — the standard signal-polyfill API. */
export function createWatcher(callback: () => void): Watcher {
  return new Signal.subtle.Watcher(callback)
}

/**
 * 安全的上报钩子：调用时查找宿主 `globalThis.reportError`（测试可
 * monkey-patch），缺失时退回 `console.error`；上报本身抛错不中断调用方。
 */
export function reportError(err: unknown): void {
  try {
    if (typeof globalThis.reportError === "function") {
      globalThis.reportError(err)
    } else {
      console.error(err)
    }
  } catch {
    // 上报失败不能影响调用方（如绑定渲染的回调链）
  }
}

/**
 * 订阅一组信号：变化后在微任务中执行 `run`（signal-polyfill 的通知阶段读
 * 信号会抛错，必须延迟到微任务），随后重新武装 watcher。
 *
 * `run` 抛错会被上报，但 re-arm 由 `finally` 保证——one-shot watcher 不会
 * 因为一次渲染错误而永久失效（否则该绑定从此静默死亡）。
 *
 * 返回的 watcher 带永久 `dispose()`：节点清理时把它标记为已销毁，已排队的
 * 微任务不会再执行、更不会在 `finally` 里重新绑定——卸载必须真正断开，
 * 而不是只做一次 `unwatch` 后又被下一轮通知复活。
 */
export function watchSignals(signals: readonly WatchSource[], run: () => void): DisposableWatcher {
  const watched: WatchableSignal<unknown>[] = []
  const watchedSet = new Set<WatchableSignal<unknown>>()
  const sourceMap = new Map<unknown, WatchableSignal<unknown>>()
  for (const source of signals) {
    let normalised = sourceMap.get(source)
    if (normalised === undefined) {
      normalised = normaliseWatchSource(source)
      sourceMap.set(source, normalised)
    }
    if (!watchedSet.has(normalised)) {
      watchedSet.add(normalised)
      watched.push(normalised)
    }
  }
  // A normalised computed wrapper must be evaluated before watching, otherwise
  // the watcher has no dependency edge to observe (see primeWatchSignals).
  primeWatchSignals(watched)
  let disposed = false
  const watcher = new Signal.subtle.Watcher(() => {
    if (disposed) return
    queueMicrotask(() => {
      if (disposed) return
      try {
        run()
      } catch (err) {
        reportError(err)
      } finally {
        if (!disposed) {
          // Re-evaluate a dirty fallback computed so the re-armed watcher has
          // fresh dependency edges (see primeWatchSignals). Re-arm with no
          // arguments: the watched source set is unchanged, and passing the
          // signals again would append duplicate producer entries on every
          // update (signal-polyfill's watch() does not dedupe).
          primeWatchSignals(watched)
          watcher.watch()
        }
      }
    })
  }) as DisposableWatcher
  watcher.dispose = () => {
    if (disposed) return
    disposed = true
    const sources = Signal.subtle.introspectSources(watcher)
    if (sources.length > 0) watcher.unwatch(...sources)
  }
  // Accept the original inputs (including branded wrappers) in `unwatch()` and
  // map them to the normalised signals the polyfill actually watches. Removing
  // the last source marks the watcher disposed so a queued microtask cannot
  // re-arm it.
  const baseUnwatch = watcher.unwatch.bind(watcher)
  watcher.unwatch = ((...inputs: WatchSource<unknown>[]) => {
    const targets: (Signal.State<unknown> | Signal.Computed<unknown>)[] = []
    for (const input of inputs) {
      const mapped = sourceMap.get(input)
      if (mapped !== undefined) {
        targets.push(mapped)
        continue
      }
      // A branded wrapper that was never handed to this watcher cannot be one
      // of the normalised signals it watches; ignore it (the polyfill's own
      // unwatch of a non-watched signal is a no-op). Real signals are passed
      // through so unwatching `store.node.signal` still works.
      if (isReactiveNode(input)) continue
      targets.push(input as Signal.State<unknown> | Signal.Computed<unknown>)
    }
    if (targets.length > 0) baseUnwatch(...targets)
    if (!disposed && !Signal.subtle.hasSources(watcher)) disposed = true
  }) as DisposableWatcher["unwatch"]
  // Registered with the node cleanup registry so cleanupWatchers() can mark
  // this binding dead before unwatching it (see registerWatcherDispose).
  registerWatcherDispose(watcher, watcher.dispose)
  watcher.watch(...watched)
  return watcher
}

/** 订阅单个信号；同 `watchSignals`，只是单源便捷形式。 */
export function watchSignal<T>(signal: WatchSource<T>, run: () => void): DisposableWatcher {
  return watchSignals([signal], run)
}
