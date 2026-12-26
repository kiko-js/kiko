/**
 * 单调用 SSR（`@kikojs/dom/server`）。
 *
 * 把字符串模式的整套仪式收进一次调用：请求作用域 → 信号捕获 →
 * 渲染 → 序列化 → 状态脚本块。等价于手写
 * `withSSRScope` + `startSignalCapture` + `renderToFragment` +
 * `signalStateScript` + `stopSignalCapture`，顺序错一步就会静默丢状态，
 * 所以默认走这里；需要细粒度控制（流式、多次渲染复用一次捕获）才用底层函数。
 */
import { withSSRScope } from "./ssr-scope"
import { renderToFragment } from "./ssr"
import { renderToStream } from "./ssr-stream"
import type { RenderToStreamOptions } from "./ssr-stream"
import { signalStateScript, startSignalCapture, stopSignalCapture } from "./signal-serialize"

/** `renderToPage` 的产物：`html` 进 `<div id="root">`，`stateScript` 紧跟其后。 */
export interface RenderedPage {
  html: string
  stateScript: string
}

/**
 * 服务端渲染一页（字符串模式）：返回 HTML 与可直接嵌入的状态脚本块。
 *
 * ```ts
 * import { renderToPage } from "@kikojs/dom/server"
 *
 * app.get("/", async () => {
 *   const { html, stateScript } = await renderToPage(() => <App />)
 *   return new Response(`<div id="root">${html}</div>${stateScript}`, {
 *     headers: { "content-type": "text/html; charset=utf-8" },
 *   })
 * })
 * ```
 *
 * 请求态（cookie / 登录）仍按老 recipe：在外层读 `req.headers`、以 props
 * 传进组件树；渲染期间创建的 `createSignal(会话派生初值)` 会被一并捕获。
 */
export async function renderToPage(component: () => unknown): Promise<RenderedPage> {
  return withSSRScope(async () => {
    startSignalCapture()
    try {
      const html = await renderToFragment(component)
      return { html, stateScript: signalStateScript() }
    } finally {
      stopSignalCapture()
    }
  })
}

/**
 * 流式整页渲染：返回的 HTML 流先输出同步骨架（`<Suspend>` 的 fallback 立即可见），
 * 迟到内容流式补发；流末尾追加与服务端信号快照一致的 `stateScript`。客户端
 * `hydrate()` 会自动找到末尾的 `kiko-state` 脚本并恢复信号状态，与
 * `renderToPage` 的字符串模式对齐。
 *
 * 请求作用域与信号捕获跨越整个流生命周期：必须在流被消费完（或 cancel/error）
 * 前保持 `withSSRScope` 提供的异步上下文；`start` 在构造时同步执行，后续
 * await 都会延续同一 ALS 上下文。消费方提前取消时，捕获状态在 `cancel`/
 * error 时停止。
 *
 * ```ts
 * const stream = renderToStreamPage(() => <App />, { signal: req.signal })
 * return new Response(stream, { headers: { "content-type": "text/html" } })
 * ```
 */
export function renderToStreamPage(
  component: () => unknown,
  options?: RenderToStreamOptions,
): ReadableStream<string> {
  return withSSRScope(() => {
    startSignalCapture()
    let stopped = false
    const stop = (): void => {
      if (stopped) return
      stopped = true
      stopSignalCapture()
    }
    let inner: ReadableStream<string>
    try {
      inner = renderToStream(component, options)
    } catch (err) {
      stop()
      throw err
    }
    return new ReadableStream<string>({
      async start(controller) {
        const reader = inner.getReader()
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            controller.enqueue(value)
          }
          // 所有信号创建/迟到内容都已结束，此时生成快照覆盖完整状态。
          controller.enqueue(signalStateScript())
          controller.close()
          stop()
        } catch (err) {
          stop()
          controller.error(err)
        } finally {
          try {
            reader.releaseLock()
          } catch {
            // reader 已释放
          }
        }
      },
      async cancel(reason) {
        stop()
        await inner.cancel(reason).catch(() => {})
      },
    })
  })
}
