import type {
  NavPath,
  NotFoundDescriptor,
  RedirectDescriptor,
  RouteQuery,
  RouteRecord,
  Router,
} from "./types"

// 记录由 Helper 构造的控制流描述符：loader 可以 `throw redirect(...)` /
// `throw notFound(...)`，也可以直接 `return`；用 WeakSet 区分“Helper 返回值”
// 与恰好同形的普通 loader 数据，不污染描述符的可枚举字段（既有测试按
// `toEqual({ path, state })` 断言）。
const redirectDescriptors = new WeakSet<object>()
const notFoundDescriptors = new WeakSet<object>()

/** 重定向工具：返回一个 RedirectDescriptor */
export function redirect(path: NavPath, state?: unknown): RedirectDescriptor {
  const descriptor: RedirectDescriptor = { path, state }
  redirectDescriptors.add(descriptor)
  return descriptor
}

/** 重定向工具（替换当前历史记录） */
export function redirectReplace(path: NavPath, state?: unknown): RedirectDescriptor {
  const descriptor: RedirectDescriptor = { path, replace: true, state }
  redirectDescriptors.add(descriptor)
  return descriptor
}

/**
 * 404 控制流：在 loader 中 `throw notFound()` 会让本次导航以 404 落定并渲染
 * 顶层 catch-all（`path: "*"`）路由；URL 保持目标地址不变。
 */
export function notFound(data?: unknown): NotFoundDescriptor {
  const descriptor: NotFoundDescriptor =
    data === undefined ? { notFound: true } : { notFound: true, data }
  notFoundDescriptors.add(descriptor)
  return descriptor
}

/** 判断值是否由 `redirect` / `redirectReplace` 构造（loader 返回值识别用） */
export function isRedirectHelper(value: unknown): value is RedirectDescriptor {
  return typeof value === "object" && value !== null && redirectDescriptors.has(value)
}

/** 判断值是否由 `notFound` 构造（loader 返回值识别用） */
export function isNotFoundHelper(value: unknown): value is NotFoundDescriptor {
  return typeof value === "object" && value !== null && notFoundDescriptors.has(value)
}

/**
 * 声明路由表：原样返回，但保留 path 的字面量类型，供
 * `RoutePaths<typeof routes>` 展开导航目标联合。
 */
export function defineRoutes<const R extends readonly RouteRecord[]>(routes: R): R {
  return routes
}

/** 构建带查询字符串的路径 */
export function buildPath(path: NavPath, query?: RouteQuery): string {
  if (!query || Object.keys(query).length === 0) return path
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) {
      for (const v of value) params.append(key, v)
    } else {
      params.append(key, value)
    }
  }
  const qs = params.toString()
  return qs ? `${path}?${qs}` : path
}

/** 从 query 对象读取单个值 */
export function getQueryValue(query: RouteQuery, key: string): string | undefined {
  const value = query[key]
  return Array.isArray(value) ? value[0] : value
}

/** 比较两个路径是否匹配（忽略尾部斜杠和查询字符串） */
export function pathsEqual(a: string, b: string): boolean {
  const normalize = (s: string) => s.split("?")[0]!.replace(/#.*$/, "").replace(/\/$/, "") || "/"
  return normalize(a) === normalize(b)
}

/** 在当前 router 上执行导航（注意：这是柯里化函数，不是 hook）。 */
export function navigateFrom(
  router: Router,
): (to: NavPath | number, options?: { replace?: boolean; state?: unknown }) => Promise<void> {
  return (to, options) => router.navigate(to, options)
}
