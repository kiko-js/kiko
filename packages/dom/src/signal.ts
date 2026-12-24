import { Signal } from "signal-polyfill"
import { trackSignal, nextRestoreValue, noteRestoreType } from "./signal-serialize"
import { isHydrating } from "./hydrate"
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

/**
 * A watchable signal — either `Signal.State` (writable) or `Signal.Computed`
 * (read-only derived).  Both expose `.get()` and are accepted by
 * `Signal.subtle.Watcher.watch()`.
 */
export type WatchableSignal<T> = Signal.State<T> | Signal.Computed<T>

export type Watcher = Signal.subtle.Watcher

/** A plain signal-polyfill watcher with an explicit, permanent dispose. */
export type DisposableWatcher = Watcher & { dispose(): void }

/**
 * Type guard: true for any standard watchable signal.
 *
 * Uses duck-typing (constructor-name + accessor shape) instead of `instanceof`
 * so a signal created by another copy of `signal-polyfill` (or a compatible
 * non-kiko implementation) is still recognised. kiko's own entry points
 * (`@kikojs/signal` / `@kikojs/dom`) fail fast at startup when two
 * signal-polyfill copies are loaded (see `registerSignalPolyfill` above); this
 * guard remains as defense for foreign values. `State` exposes `get`+`set`,
 * `Computed` exposes `get` only; both are named identically across copies.
 * kiko store proxy nodes are callable proxies (typeof "function") and are
 * excluded by the typeof guard.
 */
export function isSignal(value: unknown): value is WatchableSignal<unknown> {
  if (value === null || typeof value !== "object") return false
  const v = value as Record<PropertyKey, unknown>
  if (typeof v.get !== "function") return false
  const ctor = (value as { constructor?: { name?: string } }).constructor
  const name = ctor?.name
  if (name === "State" || name === "Computed") return true
  // Generic fallback: any get+set accessor object is treated as a State-like signal.
  return typeof v.set === "function"
}

/** Convenience: create a `Signal.State<T>` (standard TC39 Signals interface). */
export function createSignal<T>(initial: T): Signal.State<T> {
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
  // 恢复模式：用序列化值替代初始值（客户端水合前恢复服务端状态）
  const restored = nextRestoreValue()
  const value = restored !== undefined ? (restored as T) : initial
  if (restored !== undefined) noteRestoreType(restored, initial)
  const sig = new Signal.State(value)
  // 捕获模式：记录信号供序列化（服务端渲染后嵌入 HTML）
  trackSignal(sig)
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
export function watchSignals(
  signals: readonly WatchableSignal<unknown>[],
  run: () => void,
): DisposableWatcher {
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
        if (!disposed) watcher.watch(...signals)
      }
    })
  }) as DisposableWatcher
  watcher.dispose = () => {
    if (disposed) return
    disposed = true
    const sources = Signal.subtle.introspectSources(watcher)
    if (sources.length > 0) watcher.unwatch(...sources)
  }
  // Registered with the node cleanup registry so cleanupWatchers() can mark
  // this binding dead before unwatching it (see registerWatcherDispose).
  registerWatcherDispose(watcher, watcher.dispose)
  watcher.watch(...signals)
  return watcher
}

/** 订阅单个信号；同 `watchSignals`，只是单源便捷形式。 */
export function watchSignal<T>(signal: WatchableSignal<T>, run: () => void): DisposableWatcher {
  return watchSignals([signal], run)
}
