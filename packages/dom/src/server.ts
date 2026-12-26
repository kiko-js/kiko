/**
 * SSR 入口（`@kikojs/dom/server`）。
 *
 * 组件代码仍从 `@kikojs/dom` 导入 `jsx` / 控制流组件，运行时路由会把它们切到
 * 字符串模式。客户端 bundle 不导入本模块，SSR 代码可被 tree-shake 剔除。
 *
 * 并发渲染(HTTP 服务每请求一段)必须把请求处理包进 `withSSRScope()`,
 * SSR 运行时与信号捕获/恢复状态才按请求隔离;串行使用无需包裹。
 */
import { setSSRRuntime } from "./ssr-mode"
import { ssrRuntime } from "./ssr"

// 显式注册 SSR 运行时（区别于 ssr.ts 自注册：注册是可见副作用，不随模块导入隐式发生）
setSSRRuntime(ssrRuntime)

export { withSSRScope } from "./ssr-scope"

export { renderToFragment } from "./ssr"
export { renderToStream } from "./ssr-stream"
export type { RenderToStreamOptions } from "./ssr-stream"
export { renderToPage, renderToStreamPage } from "./ssr-page"
export type { RenderedPage } from "./ssr-page"
export {
  startSignalCapture,
  stopSignalCapture,
  serializeSignals,
  signalStateScript,
  setSignalStateCodec,
} from "./signal-serialize"
export type { SignalStateCodec } from "./signal-serialize"
export { createSignal, isSignal, createWatcher } from "./signal"
export { lazy } from "./lazy"
export type { WatchableSignal, Watcher } from "./signal"
export type { Component, AsyncComponent, Props, StyleProps } from "./jsx-runtime"
export type { JSX } from "./jsx-types"
