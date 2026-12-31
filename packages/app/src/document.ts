import type { KikoAppOptions, KikoDocumentContext } from "./types"
import { escapeHtmlAttr, escapeHtmlText } from "./pages"

/**
 * 给 `<script>` 标签补上 CSP nonce（stateScript / routerScript 是现成 HTML
 * 片段，无法在生成时传 nonce，这里统一补）。已带 nonce 的标签不会重复添加。
 */
export function withNonce(html: string, nonce: string | undefined): string {
  if (!nonce || !html) return html
  const attr = ` nonce="${escapeHtmlAttr(nonce)}"`
  return html.replace(/<script(?=[\s>])(?![^>]*\snonce=)/g, `<script${attr}`)
}

/** 解析本次请求的 nonce：顶层 `nonce` 优先，其次 `security.nonce`。 */
export function resolveNonce(options: KikoAppOptions): string | undefined {
  try {
    const raw = options.nonce ?? (options.security === false ? undefined : options.security?.nonce)
    const value = typeof raw === "function" ? raw() : raw
    return typeof value === "string" && value !== "" ? value : undefined
  } catch {
    return undefined
  }
}

/** 解析 CSP（函数形式传入本次 nonce）；失败或不配置时返回 undefined。 */
export function resolveCsp(options: KikoAppOptions, nonce: string | undefined): string | undefined {
  if (options.security === false) return undefined
  const csp = options.security?.csp
  if (csp === undefined || csp === false) return undefined
  try {
    const value = typeof csp === "function" ? csp(nonce) : csp
    return typeof value === "string" && value !== "" ? value : undefined
  } catch {
    return undefined
  }
}

/** 有效页面标题：路由 head.title 优先，其次 options.title，否则空串。 */
export function resolveTitle(headTitle: string | undefined, fallback: string | undefined): string {
  return headTitle ?? fallback ?? ""
}

/** 生效的客户端入口：options.clientEntry，未配置时默认 "/client.js"。 */
export function resolveClientEntry(options: KikoAppOptions): string | false {
  return options.clientEntry === undefined ? "/client.js" : options.clientEntry
}

/**
 * 默认整页 HTML：
 * `<!doctype html><html lang><head><meta charset><meta viewport><title?><renderHead></head><body><div id="root">…</div>{stateScript}{routerScript}<script type="module" src={clientEntry}></script></body></html>`
 * —— 路由 head 已带 `<title>` 时不再重复输出；state/router 脚本已按 nonce 处理。
 */
export function buildDefaultDocument(options: KikoAppOptions, ctx: KikoDocumentContext): string {
  const lang = options.lang ?? "en"
  const clientEntry = resolveClientEntry(options)
  const clientScript =
    clientEntry === false || clientEntry === ""
      ? ""
      : `<script type="module" src="${escapeHtmlAttr(clientEntry)}"${nonceAttr(ctx.nonce)}></script>`
  const headHasTitle = /<\s*title(?:\s|>)/i.test(ctx.head)
  // 路由 head 没有 title 时始终输出一个 <title>（无标题时为空串），保证
  // 默认文档结构稳定（doctype/lang/head/title/meta/link/root/scripts/client）。
  const titleTag = headHasTitle ? "" : `<title>${escapeHtmlText(ctx.title)}</title>`
  const headLines = [titleTag, ctx.head].filter(part => part !== "")

  const lines = [
    "<!doctype html>",
    `<html lang="${escapeHtmlAttr(lang)}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    ...headLines,
    "</head>",
    "<body>",
    `<div id="root">${ctx.html}</div>`,
    ...(ctx.stateScript !== "" ? [ctx.stateScript] : []),
    ...(ctx.routerScript !== "" ? [ctx.routerScript] : []),
    ...(clientScript !== "" ? [clientScript] : []),
    "</body>",
    "</html>",
  ]
  return lines.join("\n")
}

function nonceAttr(nonce: string | undefined): string {
  return nonce ? ` nonce="${escapeHtmlAttr(nonce)}"` : ""
}

/**
 * 生成整页 HTML：优先调用 `options.document(ctx)`；自定义文档必须返回
 * 字符串，否则抛出 TypeError（由请求处理器转为 500）。默认文档不会抛错。
 */
export function renderDocument(options: KikoAppOptions, ctx: KikoDocumentContext): string {
  if (options.document) {
    const out = options.document(ctx)
    if (typeof out !== "string") {
      throw new TypeError("[kiko app] document(ctx) must return a string")
    }
    return out
  }
  return buildDefaultDocument(options, ctx)
}
