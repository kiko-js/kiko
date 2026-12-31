/** @jsxImportSource @kikojs/dom */
import type { KikoPageContext } from "./types"

/** 错误对象的可读描述（开发模式 500 页展示用）。 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.stack || `${error.name}: ${error.message}`
  }
  try {
    return typeof error === "string" ? error : JSON.stringify(error)
  } catch {
    return String(error)
  }
}

/** 默认 404 页面：由 app handler 在无匹配路由（且无 catch-all）时渲染。 */
export function defaultNotFoundPage(_ctx: KikoPageContext): unknown {
  return (
    <main data-kiko-status="404">
      <h1>404</h1>
      <p>Not Found</p>
    </main>
  )
}

/**
 * 默认 500 页面：生产模式只输出通用文案，开发模式附带错误信息与堆栈。
 * 页面内容由 SSR 渲染器转义，不会把错误消息当 HTML 注入。
 */
export function defaultErrorPage(ctx: KikoPageContext): unknown {
  const detail = ctx.dev && ctx.error !== undefined ? describeError(ctx.error) : null
  return (
    <main data-kiko-status="500">
      <h1>500</h1>
      <p>Internal Server Error</p>
      {detail !== null ? <pre>{detail}</pre> : null}
    </main>
  )
}

/** 错误页自身渲染失败时的静态兜底 HTML（已转义，不依赖 JSX/SSR 运行时）。 */
export function fallbackErrorHtml(dev: boolean, error?: unknown): string {
  const detail =
    dev && error !== undefined ? `<pre>${escapeHtmlText(describeError(error))}</pre>` : ""
  return `<main data-kiko-status="500"><h1>500</h1><p>Internal Server Error</p>${detail}</main>`
}

/** HTML 文本/属性转义（供 app 内部生成回退 HTML 与文档属性）。 */
export function escapeHtmlText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

export function escapeHtmlAttr(value: string): string {
  return escapeHtmlText(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;")
}
