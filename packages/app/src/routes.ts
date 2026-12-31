import type { RouteLoader, RouteRecord } from "@kikojs/router"

/**
 * 静态路由枚举：递归拼接父子路径，跳过包含 `:param`（含可选 `:param?`）或
 * `*` 通配的路由、以及带 `redirect` 的路由（重定向没有可预渲染的 HTML）。
 * 结果按声明顺序去重，`/` 始终以规范形式出现。
 */
export function staticPathsOf(routes: readonly RouteRecord[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const visit = (list: readonly RouteRecord[], parent: string): void => {
    for (const route of list) {
      const full = joinRoutePath(parent, route.path)
      // 按完整路径判断是否静态：父路由动态/通配时，静态子路由的完整路径
      // 仍包含参数段（如 /posts/:id/edit），必须一并跳过。
      if (route.redirect === undefined && isStaticPattern(full)) {
        if (!seen.has(full)) {
          seen.add(full)
          out.push(full)
        }
      }
      if (route.children && route.children.length > 0) {
        visit(route.children, full)
      }
    }
  }
  visit(routes, "/")
  return out
}

/** 拼接父/子路由模式（子路由为相对路径；与 router matcher 的匹配方式一致）。 */
export function joinRoutePath(parent: string, child: string): string {
  if (!child) return normalizeRoutePath(parent)
  const childPath = child.replace(/^\/+/, "")
  const base = parent === "/" ? "" : parent.replace(/\/+$/, "")
  const joined = base + "/" + childPath
  return normalizeRoutePath(joined)
}

/** 规范化路由路径：保留前导斜杠、去掉尾部斜杠（根保持 `/`）。 */
export function normalizeRoutePath(path: string): string {
  if (!path) return "/"
  let p = path.startsWith("/") ? path : "/" + path
  if (p.length > 1) p = p.replace(/\/+$/, "")
  return p || "/"
}

function isStaticPattern(pattern: string): boolean {
  if (pattern === "*" || pattern.includes("*")) return false
  return pattern.split("/").every(segment => !segment.startsWith(":"))
}

function isControlDescriptor(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false
  const record = value as Record<string, unknown>
  if (record.notFound === true) return true
  if (typeof record.path !== "string") return false
  // 与 router 的 redirect 描述符形状一致：只含 path / replace / state。
  return Object.keys(record).every(key => key === "path" || key === "replace" || key === "state")
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  )
}

/**
 * 克隆路由表并包一层 loader，用来在 SSR 过程中观测 loader 抛错（redirect /
 * notFound 控制流描述符不计入错误，仍原样交给 router 处理）。不改变 loader
 * 的返回语义：同步返回保持同步，Promise 原样透传，抛出的错误原样重抛。
 * 每个请求独立克隆，闭包写入本请求的 errors 数组，并发请求互不串扰。
 */
export function wrapRoutesWithLoaderCapture(
  routes: readonly RouteRecord[],
  errors: unknown[],
  headErrors: unknown[] = [],
): RouteRecord[] {
  const capture = (err: unknown, signal: AbortSignal): void => {
    if (signal.aborted || isControlDescriptor(err)) return
    errors.push(err)
  }
  const wrapLoader = (loader: RouteLoader<unknown>): RouteLoader<unknown> => {
    return (context: Parameters<RouteLoader<unknown>>[0]) => {
      let raw: unknown
      try {
        raw = loader(context)
      } catch (err) {
        capture(err, context.signal)
        throw err
      }
      if (isPromiseLike(raw)) {
        return raw.then(
          value => value,
          (err: unknown) => {
            capture(err, context.signal)
            throw err
          },
        )
      }
      return raw
    }
  }
  type HeadFn = Extract<NonNullable<RouteRecord["head"]>, (...args: never[]) => unknown>
  const wrapHead = (head: HeadFn): HeadFn => {
    return (context => {
      let raw: unknown
      try {
        raw = head(context)
      } catch (err) {
        headErrors.push(err)
        throw err
      }
      if (isPromiseLike(raw)) {
        return raw.then(
          value => value,
          (err: unknown) => {
            headErrors.push(err)
            throw err
          },
        )
      }
      return raw
    }) as HeadFn
  }
  const visit = (list: readonly RouteRecord[]): RouteRecord[] =>
    list.map(route => {
      const next: RouteRecord = { ...route }
      if (route.loader) next.loader = wrapLoader(route.loader)
      if (typeof route.head === "function") next.head = wrapHead(route.head as HeadFn)
      if (route.children) next.children = visit(route.children)
      return next
    })
  return visit(routes)
}
