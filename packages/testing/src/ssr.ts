import { getSSRRuntime, isSignal, setSSRRuntime } from "@kikojs/dom"
import type { Renderable } from "@kikojs/dom"
import { normalizeMarkers as normalizeMarkersHTML } from "./markers"

export type SSRMode = "page" | "fragment"

export interface RenderHTMLOptions {
  /**
   * `"page"`（默认）走 `renderToPage`：返回 `{ html, stateScript }`，信号状态可
   * 直接交给 `hydrateStrict(..., { stateScript })`。
   * `"fragment"` 走 `renderToFragment`：只返回片段 HTML，`stateScript` 为空串。
   */
  mode?: SSRMode
  /**
   * 去除 kiko 注释标记（默认 `false`，保留以便水合/精确断言）。
   * 开启后输出更可读，但**不能**再喂给 `hydrateStrict`。
   */
  normalizeMarkers?: boolean
}

export interface RenderHTMLResult {
  html: string
  /** `renderToPage` 的状态脚本块（`<script id="kiko-state" ...>`）；fragment 模式为空串。 */
  stateScript: string
}

type ServerModule = typeof import("@kikojs/dom/server")
type SSRRuntimeValue = NonNullable<ReturnType<typeof getSSRRuntime>>

interface LoadedServer {
  module: ServerModule
  runtime: SSRRuntimeValue
}

let loadedServer: LoadedServer | null = null
let loadingServer: Promise<LoadedServer> | null = null

/**
 * 懒加载 `@kikojs/dom/server`，并捕获它作为导入副作用注册的 SSR 运行时。
 *
 * 该入口在模块求值时调用 `setSSRRuntime(ssrRuntime)` 写入进程级兜底槽；
 * 测试经常在同一进程里既做 SSR 又做客户端 `mount`，所以这里在 import 后
 * 立刻还原调用方原来的槽位，只有渲染窗口内才临时换入服务端运行时，
 * 避免 `renderHTML` 把后续客户端渲染永久切成 SSR 模式。
 */
async function loadServer(): Promise<LoadedServer> {
  if (loadedServer) return loadedServer
  if (!loadingServer) {
    loadingServer = (async () => {
      const previous = getSSRRuntime()
      const module = await import("@kikojs/dom/server")
      const registered = getSSRRuntime()
      setSSRRuntime(previous)
      if (registered === null) {
        throw new Error(
          "[kiko testing] @kikojs/dom/server did not register an SSR runtime on import",
        )
      }
      const entry: LoadedServer = { module, runtime: registered }
      loadedServer = entry
      return entry
    })().catch((err: unknown) => {
      loadingServer = null
      throw err
    })
  }
  return await loadingServer
}

function looksLikeDomNode(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false
  const candidate = value as { nodeType?: unknown; nodeName?: unknown }
  return typeof candidate.nodeType === "number" && typeof candidate.nodeName === "string"
}

/** 把 root 归一化成 SSR 入口需要的 `() => unknown` thunk（响应式可调用节点仍是值）。 */
function asComponent(renderable: Renderable | (() => Renderable)): () => unknown {
  if (typeof renderable === "function" && !isSignal(renderable)) {
    return () => (renderable as () => Renderable)()
  }
  return () => renderable
}

/**
 * 服务端渲染一个组件树（字符串模式）。首次调用会懒加载 `@kikojs/dom/server`。
 *
 * 与 `@kikojs/dom/server` 一样接受 thunk / 组件函数：`renderHTML(() => <App />)`。
 * 不要传已经求值过的 intrinsic JSX（如 `<div>hi</div>`）：kiko JSX 是急切的，
 * 客户端模式求值会生成真实 DOM 节点而不是 SSR 字符串；直接传组件占位或 thunk。
 */
export async function renderHTML(
  renderable: Renderable | (() => Renderable),
  options: RenderHTMLOptions = {},
): Promise<RenderHTMLResult> {
  if (looksLikeDomNode(renderable)) {
    throw new Error(
      "[kiko testing] renderHTML() received a DOM node. Pass a thunk `() => <App />` (or a " +
        "component) so JSX is evaluated in SSR mode; eager JSX evaluated in client mode builds " +
        "real DOM nodes instead of SSR markup.",
    )
  }
  const { module, runtime } = await loadServer()
  const component = asComponent(renderable)
  const mode = options.mode ?? "page"
  const task = async (): Promise<RenderHTMLResult> => {
    if (mode === "fragment") {
      const html = await module.renderToFragment(component)
      return { html, stateScript: "" }
    }
    return await module.renderToPage(component)
  }
  // 运行时临时换入同步完成，withSSRScope 会在同步调用期间把运行时复制进
  // AsyncLocalStorage 请求槽；因此可以立刻还原兜底槽，且并发调用不会互相覆盖。
  const previous = getSSRRuntime()
  setSSRRuntime(runtime)
  const pending = (() => {
    try {
      return module.withSSRScope(task)
    } finally {
      setSSRRuntime(previous)
    }
  })()
  const result = await pending
  return {
    html: options.normalizeMarkers === true ? normalizeMarkersHTML(result.html) : result.html,
    stateScript: result.stateScript,
  }
}

/** 导出归一化函数，供快照断言复用。 */
export { normalizeMarkers } from "./markers"
