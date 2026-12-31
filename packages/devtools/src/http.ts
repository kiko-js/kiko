import { MCP_PATH, DEVTOOLS_BASE_PATH } from "./types"

/** 本地开发用的宽松 CORS 头（仅 dev 启用；切勿暴露公网）。 */
export const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers":
    "content-type, accept, authorization, mcp-protocol-version, mcp-session-id",
  "access-control-max-age": "86400",
}

const BASE_HEADERS: Record<string, string> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
}

/** 去掉末尾斜杠（根路径除外），并补全默认 base，便于精确匹配端点。 */
export function normalizePathname(pathname: string): string {
  let out = pathname || "/"
  if (!out.startsWith("/")) out = "/" + out
  if (out.length > 1) out = out.replace(/\/+$/, "") || "/"
  return out
}

/** 解析请求路径；相对 URL 以 localhost 为基准，解析失败返回 null。 */
export function requestPathname(request: Request): string | null {
  try {
    return normalizePathname(new URL(request.url, "http://localhost").pathname)
  } catch {
    return null
  }
}

/** 构建 JSON 响应：统一 application/json、no-store 与 CORS `*`。 */
export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = new Headers({ ...BASE_HEADERS, ...CORS_HEADERS })
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) headers.set(key, value)
  }
  let text: string
  try {
    text = JSON.stringify(body) ?? "null"
  } catch {
    text = JSON.stringify({ error: "serialization_failed" })
  }
  return new Response(text, { status, headers })
}

/** 构建 JS 源文本响应（overlay.js）：no-store、CORS `*` 与 nosniff。 */
export function javascriptResponse(script: string, status = 200): Response {
  const headers = new Headers({
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...CORS_HEADERS,
  })
  return new Response(script, { status, headers })
}

/** 空响应（202 通知确认 / 204 预检）。 */
export function emptyResponse(status: number, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers(CORS_HEADERS)
  if (status !== 204) headers.set("cache-control", "no-store")
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) headers.set(key, value)
  }
  return new Response(null, { status, headers })
}

/** OPTIONS 预检响应（204 + CORS 允许头）；本地开发用。 */
export function preflightResponse(allowedMethods = "GET, POST, OPTIONS"): Response {
  return emptyResponse(204, {
    "access-control-allow-methods": allowedMethods,
    "access-control-allow-headers": CORS_HEADERS["access-control-allow-headers"] ?? "content-type",
    "access-control-max-age": CORS_HEADERS["access-control-max-age"] ?? "86400",
  })
}

/** devtools 是否应接管该路径（`/__kiko` 或 `/__kiko/*`，不匹配 `/__kiko-other`）。 */
export function isDevtoolsPath(pathname: string): boolean {
  return pathname === DEVTOOLS_BASE_PATH || pathname.startsWith(DEVTOOLS_BASE_PATH + "/")
}

export { MCP_PATH, DEVTOOLS_BASE_PATH }
