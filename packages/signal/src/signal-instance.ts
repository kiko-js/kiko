import type { Signal } from "signal-polyfill"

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
