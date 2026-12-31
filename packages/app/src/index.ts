/**
 * `@kikojs/app`：kiko 全栈请求运行时与 SSG 预渲染。
 *
 * - `createRequestHandler(options)`：Fetch 风格 SSR handler（GET/HEAD），
 *   每请求独立 memory history/router + withSSRRouter + renderToPage，自动
 *   处理重定向、404/500、head/title、状态脚本、路由数据脚本与安全响应头。
 * - `prerender(options, paths?, opts?)` / `generateStatic`：静态路由枚举 +
 *   getStaticPaths 的 SSG，输出 `{ path, html, status }` 并可写盘。
 * - 本包面向服务端（Node ≥18 / Bun）；客户端水合入口（`src/client.tsx`）
 *   仍使用 `@kikojs/dom` 的 `hydrate` + `@kikojs/router` 的 `createRouter`。
 */
export { createRequestHandler } from "./request-handler"
export {
  generateStatic,
  pageToFilePath,
  prerender,
  staticPathsOf,
  writePrerenderPages,
} from "./prerender"
export type {
  KikoAppOptions,
  KikoCacheControl,
  KikoDevtools,
  KikoDocumentContext,
  KikoErrorContext,
  KikoHeadersInput,
  KikoPageContext,
  KikoPrerenderOptions,
  KikoPrerenderPage,
  KikoRequestHandler,
  KikoRouter,
  KikoSecurityOptions,
} from "./types"
