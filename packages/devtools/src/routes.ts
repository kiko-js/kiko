import { sanitizeValue } from "./sanitize"
import type { RouteFlags, RouteRecord, SerializedRoute } from "./types"

function isDefined(value: unknown): boolean {
  return value !== undefined && value !== null && value !== false
}

function normalizeFullPath(path: string): string {
  let out = path.replace(/\/{2,}/g, "/")
  if (out.length > 1 && out.endsWith("/")) out = out.slice(0, -1)
  return out || "/"
}

function resolveFullPath(parentFullPath: string, path: string): string {
  const raw = path.trim()
  if (raw === "") return parentFullPath || "/"
  if (raw === "*") {
    if (!parentFullPath || parentFullPath === "/" || parentFullPath === "*") return "*"
    return parentFullPath.replace(/\/+$/, "") + "/*"
  }
  if (raw.startsWith("/")) return normalizeFullPath(raw)
  const base =
    parentFullPath && parentFullPath !== "/" && parentFullPath !== "*"
      ? parentFullPath.replace(/\/+$/, "")
      : ""
  return normalizeFullPath(`${base}/${raw}`)
}

function buildFlags(record: RouteRecord): RouteFlags {
  return {
    component: isDefined(record.component),
    loader: isDefined(record.loader),
    action: isDefined(record.action),
    head: isDefined(record.head),
    errorComponent: isDefined(record.errorComponent),
    keepAlive: isDefined(record.keepAlive),
    beforeEnter: isDefined(record.beforeEnter),
    beforeLeave: isDefined(record.beforeLeave),
    redirect: isDefined(record.redirect),
  }
}

function isRouteLike(value: unknown): value is RouteRecord {
  return (
    typeof value === "object" && value !== null && typeof (value as RouteRecord).path === "string"
  )
}

function serializeChildren(
  children: readonly RouteRecord[],
  parentFullPath: string,
): SerializedRoute[] {
  const out: SerializedRoute[] = []
  for (const child of children) {
    if (!isRouteLike(child)) continue
    out.push(serializeRoute(child, parentFullPath))
  }
  return out
}

function serializeRoute(record: RouteRecord, parentFullPath: string): SerializedRoute {
  const rawPath = typeof record.path === "string" ? record.path : ""
  const fullPath = resolveFullPath(parentFullPath, rawPath)
  const explicitId = typeof record.id === "string" && record.id.length > 0 ? record.id : undefined
  const out: SerializedRoute = {
    id: explicitId ?? fullPath,
    path: rawPath,
    fullPath,
    flags: buildFlags(record),
    children: [],
  }
  if (typeof record.status === "number" && Number.isFinite(record.status))
    out.status = record.status
  if (record.meta !== undefined && record.meta !== null) out.meta = sanitizeValue(record.meta)
  if (Array.isArray(record.children)) out.children = serializeChildren(record.children, fullPath)
  return out
}

/**
 * 把路由表序列化为可安全 JSON 化的结构：保留 path / id / fullPath / status /
 * meta 与能力 flags，children 递归；函数体（component / loader / action /
 * head / errorComponent / beforeEnter / beforeLeave / redirect）永不输出。
 * 非对象或缺少字符串 path 的条目被跳过。
 */
export function serializeRoutes(routes: readonly RouteRecord[]): SerializedRoute[] {
  if (!Array.isArray(routes)) return []
  const out: SerializedRoute[] = []
  for (const route of routes) {
    if (!isRouteLike(route)) continue
    out.push(serializeRoute(route, ""))
  }
  return out
}
