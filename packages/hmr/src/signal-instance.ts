import type { Signal } from "signal-polyfill"

/**
 * HMR 运行时也直接创建 `Signal.State`（`takeSignal` 复用/恢复信号）。它必须与
 * `@kikojs/dom` 的 `createSignal` 使用同一份 `signal-polyfill`，否则热替换后
 * 恢复的信号与组件里的 watcher 属于不同节点图，更新静默失效。
 *
 * 与 `@kikojs/signal` / `@kikojs/dom` 的入口检查共用同一个全局 symbol 键：
 * 任一入口先加载时登记 `Signal` 命名空间，后续入口 identity 不一致即抛错。
 * 三个包各自保留一份等价实现（互不依赖，保持包边界独立）。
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
