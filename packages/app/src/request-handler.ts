import {
  createMemoryHistory,
  createRouter,
  renderHead,
  renderRouterDataScript,
} from "@kikojs/router"
import { withSSRRouter } from "@kikojs/router/server"
import { renderToPage } from "@kikojs/dom/server"
import type { RenderedPage } from "@kikojs/dom/server"
import {
  buildDefaultDocument,
  renderDocument,
  resolveClientEntry,
  resolveCsp,
  resolveNonce,
  resolveTitle,
  withNonce,
} from "./document"
import { defaultErrorPage, defaultNotFoundPage, describeError, fallbackErrorHtml } from "./pages"
import { installReportErrorHook, runInErrorScope, type RequestErrorScope } from "./error-scope"
import { wrapRoutesWithLoaderCapture } from "./routes"
import type {
  KikoAppOptions,
  KikoDocumentContext,
  KikoErrorContext,
  KikoPageContext,
  KikoRequestHandler,
  KikoRouter,
} from "./types"

const HTML_CONTENT_TYPE = "text/html; charset=utf-8"

/**
 * 创建 Fetch 风格的 SSR 请求处理器。每个请求独立创建 memory history 与
 * router，`await router.ready` 后再用 `withSSRRouter` + `renderToPage`
 * 做请求隔离渲染；重定向回 302 + Location，404/500 走可配置页面。
 */
export function createRequestHandler(options: KikoAppOptions): KikoRequestHandler {
  if (!options || typeof options !== "object") {
    throw new TypeError("[kiko app] createRequestHandler() requires an options object")
  }
  if (!Array.isArray(options.routes)) {
    throw new TypeError("[kiko app] options.routes must be a route array")
  }
  if (typeof options.render !== "function") {
    throw new TypeError("[kiko app] options.render must be a function")
  }
  const dev = options.dev === true
  // router / dom 的错误上报会调用 globalThis.reportError；装成请求作用域调度器，
  // 避免 Bun 原生 reportError 把 loader/守卫错误当未捕获异常终止进程。
  installReportErrorHook()
  return async function handleRequest(request: Request): Promise<Response> {
    // 若宿主/测试在创建 handler 之后替换过 globalThis.reportError，再次接管，
    // 确保请求内 router/dom 的上报始终进入本请求作用域。
    installReportErrorHook()
    const scope: RequestErrorScope = { errors: [] }
    return runInErrorScope(scope, async () => {
      const url = new URL(request.url)
      const path = url.pathname + url.search
      if (request.method !== "GET" && request.method !== "HEAD") {
        return handleMethodNotAllowed(request, url, path, options, dev)
      }
      return handleRenderRequest(request, url, path, options, dev, scope)
    })
  }
}

async function handleRenderRequest(
  request: Request,
  url: URL,
  path: string,
  options: KikoAppOptions,
  dev: boolean,
  scope: RequestErrorScope,
): Promise<Response> {
  const nonce = resolveNonce(options)
  const csp = resolveCsp(options, nonce)
  const history = createMemoryHistory(path)
  const loaderErrors: unknown[] = []
  const headErrors: unknown[] = []
  const routes = wrapRoutesWithLoaderCapture(options.routes, loaderErrors, headErrors)
  const router = createRouter({ routes, history })
  try {
    const ready = await router.ready
    const reported = scope.errors.slice()
    const fatalReported = reported.filter(error => !headErrors.includes(error))
    if (loaderErrors.length > 0 || fatalReported.length > 0) {
      return await renderErrorResponse({
        request,
        url,
        path,
        options,
        dev,
        nonce,
        csp,
        router,
        errors: uniqueErrors([...loaderErrors, ...reported]),
        phase: loaderErrors.length > 0 ? "loader" : "ssr",
      })
    }
    // 初始导航发生重定向时 router.ready 已沿 redirect 链落定到最终位置；
    // 与请求的 path+search 对比即可识别，回 302 + Location。
    if (ready.fullPath !== path) {
      if (reported.length > 0) {
        await reportErrors(options, reported, {
          request,
          url,
          path,
          status: 302,
          phase: "ssr",
          router,
          dev,
        })
      }
      return await renderRedirectResponse({
        request,
        url,
        path,
        options,
        dev,
        nonce,
        csp,
        router,
        target: ready.fullPath,
      })
    }

    const unmatched = ready.notFound && router.matched.get().length === 0
    let rendered: RenderedPage
    let headHtml: string
    let title: string
    if (unmatched) {
      rendered = await withSSRRouter(router, () =>
        renderToPage(() => {
          const pageCtx: KikoPageContext = {
            request,
            url,
            path,
            status: 404,
            title: options.title ?? "",
            dev,
            router,
          }
          return options.notFound ? options.notFound(pageCtx) : defaultNotFoundPage(pageCtx)
        }),
      )
      headHtml = ""
      title = options.title ?? ""
    } else {
      rendered = await withSSRRouter(router, () => renderToPage(() => options.render(router)))
      headHtml = renderHead(router)
      title = resolveTitle(ready.head?.title, options.title)
    }
    const status = ready.status
    const stateScript = withNonce(rendered.stateScript, nonce)
    const routerScript = withNonce(renderRouterDataScript(router), nonce)
    const ctx: KikoDocumentContext = {
      html: rendered.html,
      head: headHtml,
      stateScript,
      routerScript,
      status,
      title,
      nonce,
      request,
      url,
      path,
      router,
      clientEntry: resolveClientEntry(options),
      dev,
    }
    setSsrState(options.devtools, {
      path,
      status,
      title,
      head: ready.head,
      loaderData: [...router.loaderData.get()],
      notFound: ready.notFound,
    })

    let body: string
    try {
      body = renderDocument(options, ctx)
    } catch (err) {
      return await renderErrorResponse({
        request,
        url,
        path,
        options,
        dev,
        nonce,
        csp,
        router,
        errors: uniqueErrors([err, ...scope.errors]),
        phase: "document",
      })
    }
    const headers = await buildHeaders({ ctx, options, dev, nonce, csp })
    // 非致命上报（如函数 head 出错被 router 吞掉、组件 ErrorBoundary 上报）：
    // 仍通知 onError/devtools，但不改变成功响应。
    const lateReported = scope.errors.slice()
    if (lateReported.length > 0) {
      await reportErrors(options, lateReported, {
        request,
        url,
        path,
        status,
        phase: "ssr",
        router,
        dev,
      })
    }
    return new Response(request.method === "HEAD" ? null : body, { status, headers })
  } catch (error) {
    return await renderErrorResponse({
      request,
      url,
      path,
      options,
      dev,
      nonce,
      csp,
      router,
      errors: uniqueErrors([error, ...scope.errors]),
      phase: "ssr",
    })
  } finally {
    disposeQuietly(router)
    disposeQuietly(history)
  }
}

/** 非 GET/HEAD 返回 405（app handler 暂不支持表单 POST；Allow 头标明可用方法）。 */
async function handleMethodNotAllowed(
  request: Request,
  url: URL,
  path: string,
  options: KikoAppOptions,
  dev: boolean,
): Promise<Response> {
  const nonce = resolveNonce(options)
  const csp = resolveCsp(options, nonce)
  const ctx: KikoDocumentContext = {
    html: "",
    head: "",
    stateScript: "",
    routerScript: "",
    status: 405,
    title: options.title ?? "",
    nonce,
    request,
    url,
    path,
    clientEntry: resolveClientEntry(options),
    dev,
  }
  const headers = await buildHeadersSafe({ ctx, options, dev, nonce, csp })
  headers.set("content-type", "text/plain; charset=utf-8")
  headers.set("allow", "GET, HEAD")
  return new Response("Method Not Allowed", { status: 405, headers })
}

interface ResponseBase {
  request: Request
  url: URL
  path: string
  options: KikoAppOptions
  dev: boolean
  nonce?: string
  csp?: string
}
interface RedirectParams extends ResponseBase {
  router: KikoRouter
  target: string
}
interface ErrorParams extends ResponseBase {
  router: KikoRouter
  errors: unknown[]
  phase: KikoErrorContext["phase"]
}

async function renderRedirectResponse(params: RedirectParams): Promise<Response> {
  const { request, url, path, options, dev, nonce, csp, router, target } = params
  const ctx: KikoDocumentContext = {
    html: "",
    head: "",
    stateScript: "",
    routerScript: "",
    status: 302,
    title: options.title ?? "",
    nonce,
    request,
    url,
    path,
    router,
    clientEntry: resolveClientEntry(options),
    dev,
  }
  setSsrState(options.devtools, { path, status: 302, redirect: target })
  const headers = await buildHeadersSafe({ ctx, options, dev, nonce, csp })
  headers.set("location", target)
  return new Response(null, { status: 302, headers })
}

/** 渲染 500 错误页并调用 onError / devtools.recordError；任何路径都不应再抛错。 */
async function renderErrorResponse(params: ErrorParams): Promise<Response> {
  const { request, url, path, options, dev, nonce, csp, router, errors, phase } = params
  const primary = errors[0]
  await reportErrors(options, errors, { request, url, path, status: 500, phase, router, dev })

  let html = ""
  let stateScriptRaw = ""
  try {
    const pageCtx: KikoPageContext = {
      request,
      url,
      path,
      status: 500,
      title: options.title ?? "",
      dev,
      router,
      error: primary,
    }
    const rendered = await withSSRRouter(router, () =>
      renderToPage(() =>
        options.errorPage ? options.errorPage(pageCtx) : defaultErrorPage(pageCtx),
      ),
    )
    html = rendered.html
    stateScriptRaw = rendered.stateScript
  } catch (err) {
    await reportErrors(options, [err], {
      request,
      url,
      path,
      status: 500,
      phase: "ssr",
      router,
      dev,
    })
    html = fallbackErrorHtml(dev, primary)
    stateScriptRaw = ""
  }

  let routerScriptRaw = ""
  try {
    routerScriptRaw = renderRouterDataScript(router)
  } catch {
    routerScriptRaw = ""
  }
  const ctx: KikoDocumentContext = {
    html,
    head: "",
    stateScript: withNonce(stateScriptRaw, nonce),
    routerScript: withNonce(routerScriptRaw, nonce),
    status: 500,
    title: options.title ?? "",
    nonce,
    request,
    url,
    path,
    router,
    clientEntry: resolveClientEntry(options),
    dev,
  }
  setSsrState(options.devtools, {
    path,
    status: 500,
    title: options.title ?? "",
    head: null,
    loaderData: safeLoaderData(router),
    notFound: false,
    error: describeError(primary),
  })

  let body: string
  try {
    body = renderDocument(options, ctx)
  } catch (docErr) {
    await reportErrors(options, [docErr], {
      request,
      url,
      path,
      status: 500,
      phase: "document",
      router,
      dev,
    })
    body = buildDefaultDocument(options, ctx)
  }
  let headers: Headers
  try {
    headers = await buildHeaders({ ctx, options, dev, nonce, csp })
  } catch {
    headers = await buildHeadersSafe({ ctx, options, dev, nonce, csp })
  }
  return new Response(request.method === "HEAD" ? null : body, { status: 500, headers })
}

async function reportErrors(
  options: KikoAppOptions,
  errors: unknown[],
  context: KikoErrorContext,
): Promise<void> {
  for (const error of uniqueErrors(errors)) {
    try {
      options.devtools?.recordError(error, {
        request: context.request.url,
        path: context.path,
        phase: context.phase,
      })
    } catch {
      // devtools 记录失败不能影响错误响应
    }
    try {
      await options.onError?.(error, context)
    } catch {
      // onError 自身抛错不能递归触发新的 500
    }
  }
}

function uniqueErrors(errors: unknown[]): unknown[] {
  const out: unknown[] = []
  for (const error of errors) {
    if (!out.includes(error)) out.push(error)
  }
  return out
}

function safeLoaderData(router: KikoRouter): unknown[] {
  try {
    return [...router.loaderData.get()]
  } catch {
    return []
  }
}

function setSsrState(devtools: KikoAppOptions["devtools"], value: Record<string, unknown>): void {
  try {
    devtools?.setState?.("ssr", value)
  } catch {
    // 可选钩子；失败不影响响应
  }
}

function disposeQuietly(resource: { dispose(): void }): void {
  try {
    resource.dispose()
  } catch {
    // 清理失败不覆盖已生成的响应
  }
}

interface HeadersParams {
  ctx: KikoDocumentContext
  options: KikoAppOptions
  dev: boolean
  nonce?: string
  csp?: string
}

/** 组装响应头：content-type → 安全头 → cache-control → 用户 headers。 */
async function buildHeaders(params: HeadersParams): Promise<Headers> {
  const { ctx, options, dev, csp } = params
  const headers = new Headers()
  headers.set("content-type", HTML_CONTENT_TYPE)
  applySecurityHeaders(headers, options, csp)
  const cache = resolveCacheControl(options, ctx, dev)
  if (cache !== undefined) headers.set("cache-control", cache)
  if (options.headers) {
    const extra =
      typeof options.headers === "function" ? await options.headers(ctx) : options.headers
    applyExtraHeaders(headers, extra)
  }
  return headers
}

/** 出错路径的响应头兜底：忽略可能抛错的自定义 headers/csp 函数。 */
async function buildHeadersSafe(params: HeadersParams): Promise<Headers> {
  try {
    return await buildHeaders(params)
  } catch {
    const { options, dev } = params
    const headers = new Headers()
    headers.set("content-type", HTML_CONTENT_TYPE)
    try {
      applySecurityHeaders(headers, options, undefined)
    } catch {
      // ignore
    }
    let cache: string | undefined
    try {
      cache = dev
        ? "no-store"
        : typeof options.cacheControl === "string"
          ? options.cacheControl
          : "no-store"
      if (cache === "") cache = undefined
    } catch {
      cache = "no-store"
    }
    if (cache !== undefined) headers.set("cache-control", cache)
    // headers 函数可能依赖 ctx；兜底时若它是对象仍可安全应用静态头。
    if (options.headers && typeof options.headers !== "function") {
      applyExtraHeaders(headers, options.headers)
    }
    return headers
  }
}

function applyExtraHeaders(
  headers: Headers,
  extra: Record<string, string | undefined> | Headers,
): void {
  if (extra instanceof Headers) {
    extra.forEach((value, key) => {
      headers.set(key, value)
    })
    return
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) continue
    headers.set(key, value)
  }
}

function applySecurityHeaders(
  headers: Headers,
  options: KikoAppOptions,
  csp: string | undefined,
): void {
  if (options.security === false) return
  const sec = options.security ?? {}
  setHeader(headers, "x-content-type-options", sec.xContentTypeOptions ?? "nosniff")
  setHeader(headers, "x-frame-options", sec.xFrameOptions ?? "SAMEORIGIN")
  setHeader(headers, "referrer-policy", sec.referrerPolicy ?? "strict-origin-when-cross-origin")
  setHeader(headers, "permissions-policy", sec.permissionsPolicy)
  if (csp !== undefined) headers.set("content-security-policy", csp)
}

function setHeader(headers: Headers, name: string, value: string | false | undefined): void {
  if (value === false || value === undefined) return
  headers.set(name, value)
}

function resolveCacheControl(
  options: KikoAppOptions,
  ctx: KikoDocumentContext,
  dev: boolean,
): string | undefined {
  if (dev) return "no-store"
  const configured = options.cacheControl
  if (configured === undefined) return "no-store"
  if (configured === false) return undefined
  if (typeof configured === "function") {
    const value = configured(ctx)
    return value === false || value === undefined || value === "" ? undefined : value
  }
  return configured === "" ? undefined : configured
}
