import type { RouteRecord, RouterInstance } from "@kikojs/router"

/**
 * 路由器类型别名：`@kikojs/router` 同时导出 `Router` 组件，类型侧统一用
 * `RouterInstance` 指代实例。
 */
export type KikoRouter = RouterInstance

/**
 * 与 `@kikojs/devtools` 的结构接线（不 import 运行时代码）：devtools 包缺失
 * 或未接线时完全可选。`recordError` 是唯一必需方法；`recordMismatch` 与
 * `setState` 存在时由 app 自动调用。
 */
export interface KikoDevtools {
  recordError(error: unknown, meta?: Record<string, unknown>): void
  recordMismatch?(mismatch: unknown): void
  setState?(key: string, value: unknown): void
}

/** 安全响应头配置；`security: false` 可整体关闭默认安全头。 */
export interface KikoSecurityOptions {
  /** 每个响应内联脚本使用的 nonce；函数形式按请求调用。 */
  nonce?: string | (() => string)
  /**
   * Content-Security-Policy。函数形式收到本次请求的 nonce（未配置时为
   * undefined），便于生成 `script-src 'nonce-...'`。默认不发送 CSP。
   */
  csp?: string | ((nonce: string | undefined) => string) | false
  /** 默认 `nosniff`；false 关闭。 */
  xContentTypeOptions?: string | false
  /** 默认 `SAMEORIGIN`；false 关闭。 */
  xFrameOptions?: string | false
  /** 默认 `strict-origin-when-cross-origin`；false 关闭。 */
  referrerPolicy?: string | false
  /** 可选 Permissions-Policy；默认不发送。 */
  permissionsPolicy?: string | false
}

/** 自定义 document(ctx) 与 headers 回调拿到的页面上下文。 */
export interface KikoDocumentContext {
  /** 应用根 HTML（放进 `<div id="root">`）。 */
  html: string
  /** 路由 head 的 HTML（`renderHead(router)` 产物，可能已含 `<title>`）。 */
  head: string
  /** 信号水合状态脚本（含 `<script id="kiko-state">`；配置 nonce 时已带 nonce）。 */
  stateScript: string
  /** 路由水合数据脚本（含 `<script id="kiko-router-data">`；配置 nonce 时已带 nonce）。 */
  routerScript: string
  /** 响应状态码（200 / 404 / 500 / 路由自定义状态等）。 */
  status: number
  /** 有效标题：路由 head.title 优先，否则 options.title，否则空串。 */
  title: string
  /** 本次请求的 CSP nonce（未配置时 undefined）；供自定义文档内联脚本使用。 */
  nonce?: string
  /** 当前请求与解析后的 URL。 */
  request: Request
  url: URL
  /** 请求路径（pathname + search，不含 hash）。 */
  path: string
  /** 当前路由器；405 等方法拒绝响应时没有路由器。 */
  router?: KikoRouter
  /** 生效的客户端入口（options.clientEntry，默认 "/client.js"；false 表示不注入）。 */
  clientEntry: string | false
  /** 是否开发模式。 */
  dev: boolean
}

/** 自定义 404 / 500 页面工厂的上下文。 */
export interface KikoPageContext {
  request: Request
  url: URL
  path: string
  status: number
  title: string
  dev: boolean
  router: KikoRouter
  /** 仅 500 错误页有值。 */
  error?: unknown
}

/** onError / devtools.recordError 的错误上下文。 */
export interface KikoErrorContext {
  request: Request
  url: URL
  path: string
  status: number
  /** loader / ssr（渲染或错误页渲染）/ document（自定义文档）/ notfound。 */
  phase: "loader" | "ssr" | "document" | "notfound"
  router?: KikoRouter
  dev: boolean
}

/** 额外响应头：对象或按页面上下文求值的函数（可异步）。 */
export type KikoHeadersInput =
  | Record<string, string | undefined>
  | ((
      ctx: KikoDocumentContext,
    ) =>
      | Record<string, string | undefined>
      | Headers
      | Promise<Record<string, string | undefined> | Headers>)

/** cache-control 配置；false 不发该头。dev 模式强制 no-store。 */
export type KikoCacheControl =
  | string
  | false
  | ((ctx: KikoDocumentContext) => string | false | undefined)

/** 创建请求处理器的完整选项（`src/app.tsx` 模块可直接展开传入）。 */
export interface KikoAppOptions {
  /** 路由表（`defineRoutes` 产出的 readonly 数组也可直接传入）。 */
  routes: readonly RouteRecord[]
  /**
   * 渲染整棵组件树：`(router) => <Router router={router}><App /></Router>`。
   * 返回值交给 `renderToPage`，可以是节点、数组、字符串或 thunk。
   */
  render: (router: KikoRouter) => unknown
  /** 覆盖默认整页 HTML；ctx 提供 html/head/stateScript/routerScript/status/title/nonce。 */
  document?: (ctx: KikoDocumentContext) => string
  /**
   * 客户端水合入口 URL，默认 `"/client.js"`；传 `false` 或空串则不注入
   * `<script type="module">`。app handler 不负责提供该文件（由 CLI/部署层服务）。
   */
  clientEntry?: string | false
  /** 没有路由 head.title 时的页面标题回退，也用于 404 / 500 页。 */
  title?: string
  /** 默认文档的 `<html lang>`，默认 `"en"`。 */
  lang?: string
  /** 开发模式：强制 cache-control: no-store，500 页展示错误信息/堆栈。 */
  dev?: boolean
  /** devtools 接线（结构类型，不 import 运行时代码）。 */
  devtools?: KikoDevtools
  /** 致命错误回调（loader 抛错、渲染抛错、错误页/自定义文档失败）。 */
  onError?: (error: unknown, context: KikoErrorContext) => void | Promise<void>
  /**
   * 404 页面工厂：返回 Renderable（JSX 节点/树），走 SSR 渲染。仅当没有任何
   * 匹配路由（且未定义 catch-all）时使用；有 `path: "*"` catch-all 时由路由自身渲染。
   */
  notFound?: (ctx: KikoPageContext) => unknown
  /** 500 页面工厂：返回 Renderable；默认生产模式不泄露错误细节。 */
  errorPage?: (ctx: KikoPageContext) => unknown
  /**
   * SSG 静态路径提供器。`prerender` 在未显式传 paths 时会将其返回值与自动
   * 枚举的静态路由合并（去重）。
   */
  getStaticPaths?: () => readonly string[] | Promise<readonly string[]>
  /** 额外响应头；在安全头/cache-control 之后应用，可覆盖默认值。 */
  headers?: KikoHeadersInput
  /**
   * 生产环境 cache-control；未配置默认 `no-store`。dev 模式恒为 `no-store`。
   * 传 false 关闭该头。
   */
  cacheControl?: KikoCacheControl
  /** 安全响应头与 nonce/CSP 配置；传 false 关闭全部默认安全头。 */
  security?: KikoSecurityOptions | false
  /** `security.nonce` 的顶层便捷写法。 */
  nonce?: string | (() => string)
  /** SSG 源站（prerender 构造 Request 用），默认 `"http://localhost"`。 */
  origin?: string
}

/** `prerender` 选项。 */
export interface KikoPrerenderOptions {
  /** 输出目录；存在即默认写 HTML 文件（也可传 write 控制）。 */
  outDir?: string
  /** 构造 Request 用的源站，默认 `"http://localhost"`。 */
  origin?: string
  /** 覆盖 options.getStaticPaths。 */
  getStaticPaths?: () => readonly string[] | Promise<readonly string[]>
  /** 是否写文件；默认 `Boolean(outDir)`。显式 true 时必须提供 outDir。 */
  write?: boolean
  /** 每渲染完一页回调；file 为写入路径，未写入（非 2xx 或 write=false）时为 null。 */
  onPage?: (page: KikoPrerenderPage, file: string | null) => void | Promise<void>
}

/** 预渲染产物：`path` 为规范化请求路径（含 query，若有）。 */
export interface KikoPrerenderPage {
  path: string
  html: string
  status: number
}

/** 请求处理器签名。 */
export type KikoRequestHandler = (request: Request) => Promise<Response>
