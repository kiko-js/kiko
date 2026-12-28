import type { RouteMatch, RouteParams, RouteRecord } from "./types"

export interface Matcher {
  matchAll(path: string): RouteMatch[]
  /** 顶层 catch-all（`path: "*"`）路由；不存在时为 null */
  readonly catchAll: RouteRecord | null
  /** 路径是否被路由表完整匹配（忽略 catch-all 兜底） */
  isComplete(path: string): boolean
  /**
   * 为 loader 抛出 `notFound()` 计算显示链：保留能作为布局前缀的父路由，
   * 以 catch-all 路由替换命中的叶子。没有 catch-all 时返回 null（调用方
   * 继续显示原匹配链，仅把状态码置为 404）。
   */
  matchNotFound(path: string): RouteMatch[] | null
}

interface CompiledRoute {
  route: RouteRecord
  exactRegex: RegExp
  prefixRegex: RegExp | null
  paramNames: string[]
  /** 逐段特异性（静态 4 / 可选 2 / 参数 1 / 通配 0），用于稳定排序 */
  rank: number[]
  /** 预编译的子路由（matchAll 逐层下钻时无需重新编译） */
  children: CompiledRoute[]
}

/** 去除尾部斜杠，保留前导斜杠 */
function normalizeForMatch(path: string): string {
  return path.replace(/\/*$/, "") || "/"
}

/** 去除前导斜杠，用于嵌套匹配时的剩余路径 */
function stripLeadingSlash(path: string): string {
  return path.replace(/^\//, "")
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * 单段特异性：静态 > 可选参数 > 必选参数 > 通配。
 * 比较时「路由已结束」用 3（介于静态与可选之间）：静态段越多越优先，但
 * 仅靠可选段延伸出来的路由不能压过同前缀的精确路由（`/u` 胜过 `/u/:id?`）。
 */
function segmentRank(segment: string): number {
  if (segment === "*") return 0
  if (segment.startsWith(":")) return /^:[^?]+\?/.test(segment) ? 2 : 1
  return 4
}

const MISSING_RANK = 3

/** 逐段字典序比较，缺段视为 3；越具体越靠前 */
function compareRank(a: number[], b: number[]): number {
  const length = Math.max(a.length, b.length)
  for (let i = 0; i < length; i++) {
    const av = a[i] ?? MISSING_RANK
    const bv = b[i] ?? MISSING_RANK
    if (av !== bv) return bv - av
  }
  return a.length - b.length
}

/** 将路径模式编译为正则 */
function compileRoute(route: RouteRecord): CompiledRoute {
  const paramNames: string[] = []
  const normalized = route.path.replace(/\/$/, "").replace(/^\//, "")
  let pattern = ""
  const segments = normalized === "" ? [] : normalized.split("/")

  for (const segment of segments) {
    if (segment === "*") {
      paramNames.push("__wild")
      pattern += "/(.*)"
    } else if (segment.startsWith(":")) {
      const match = /^:(\w+)(\?)?(?:\(([^)]+)\))?$/.exec(segment)
      if (!match) {
        pattern += "/" + escapeRegex(segment)
      } else {
        const name = match[1]!
        const optional = match[2] === "?"
        const custom = match[3]
        paramNames.push(name)
        const inner = custom ? custom.replace(/\\\//g, "/") : "[^/]+"
        // 可选段把前导斜杠纳入可选组：`/u/:id?` 必须同时匹配 `/u`、`/u/`
        // 与 `/u/1`，而不是只匹配带斜杠的形态。
        pattern += optional ? `(?:/(${inner}))?` : `/(${inner})`
      }
    } else {
      pattern += "/" + escapeRegex(segment)
    }
  }

  const hasChildren = (route.children?.length ?? 0) > 0
  const exactRegex = new RegExp(`^${pattern}(?:/)?$`)
  const prefixRegex = hasChildren ? new RegExp(`^${pattern}(?:/|$)`) : null

  return {
    route,
    exactRegex,
    prefixRegex,
    paramNames,
    rank: segments.map(segmentRank),
    children: compileRoutes(route.children ?? []),
  }
}

/**
 * 递归编译整个路由树（顶层与每层 children），创建时一次完成。
 * 同一层内按特异性稳定排序：`/about` 优先于 `/:slug`，`*` 永远最后；
 * 特异性相同时保留声明顺序。
 */
function compileRoutes(routes: readonly RouteRecord[]): CompiledRoute[] {
  return routes.map(compileRoute).sort((a, b) => compareRank(a.rank, b.rank))
}

function extractParams(item: CompiledRoute, match: RegExpExecArray): RouteParams {
  const params: RouteParams = {}
  for (let i = 0; i < item.paramNames.length; i++) {
    const name = item.paramNames[i]!
    const value = match[i + 1]
    if (value === undefined) continue
    const decoded = decodeParam(value)
    if (name === "__wild") {
      params["*"] = decoded
    } else {
      params[name] = decoded
    }
  }
  return params
}

/**
 * 路径参数按 URL 语义解码（`%20` → 空格、`%2F` → `/`、unicode）。非法编码
 * （如孤立的 `%`）回退为原始文本，不让路由匹配抛错。
 */
function decodeParam(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** 创建路由匹配器 */
export function createMatcher(routes: RouteRecord[]): Matcher {
  const compiled = compileRoutes(routes)

  // 顶层 catch-all：path === "*" 作为 404 兜底，仅当没有任何其他路由匹配
  // 完整路径时才被使用。
  const catchAll = compiled.find(item => item.route.path === "*")?.route ?? null
  const top = compiled.filter(item => item.route !== catchAll)

  function matchAll(path: string): RouteMatch[] {
    const normalized = normalizeForMatch(path)
    // 先尝试“完整消费路径”的候选链：父级前缀路由（如 /users 带 children）
    // 命中后若子树无法消费剩余路径，回退尝试同层更具体的兄弟路由
    // （如 /users/:id），避免父前缀遮蔽更具体的兄弟路由。
    const full = matchFull(top, stripLeadingSlash(normalized))
    let matches: RouteMatch[]
    let remaining: string
    if (full) {
      matches = full
      remaining = ""
    } else {
      // 没有任何候选链完整消费路径：保留旧的逐层贪心结果（最深已匹配的
      // 前缀链），由下方 catch-all 兜底，布局层仍可渲染 404。
      matches = []
      remaining = stripLeadingSlash(normalized)
      let candidates: CompiledRoute[] = top
      while (candidates.length > 0) {
        // Single exec per candidate: the previous test-then-exec ran every
        // regex twice on the winning route.
        let item: CompiledRoute | undefined
        let m: RegExpExecArray | null = null
        for (const c of candidates) {
          m = (c.prefixRegex ?? c.exactRegex).exec("/" + remaining)
          if (m) {
            item = c
            break
          }
        }
        if (!item || !m) break
        const params = extractParams(item, m)
        const consumed = m[0]!.replace(/\/$/, "")
        matches.push({ route: item.route, params, remaining })
        // consumed 含前导 "/"，减 1 得到剩余路径应切掉的长度；根路由 "/" 时
        // consumed 被剥成空串（长度 -1），钳制到 0 避免 slice(-1) 吃掉字符。
        remaining = stripLeadingSlash(remaining.slice(Math.max(consumed.length - 1, 0)))
        candidates = item.children
      }
    }

    // 零匹配，或最深的匹配未消费完整路径（如 /users/abc 落在 users 的
    // children 上但无一命中）→ 追加 catch-all 兜底，避免静默渲染空 Outlet。
    if (catchAll && (matches.length === 0 || remaining !== "")) {
      matches.push({ route: catchAll, params: {}, remaining: "" })
    }

    return matches
  }

  /**
   * 完整消费路径的递归匹配（支持回溯）：按特异性顺序尝试候选；某候选匹配
   * 后若仍有剩余路径，则下钻其 children；子树无法完整消费时继续尝试下一个
   * 候选。找不到完整链返回 null，由调用方走贪心兜底。
   */
  function matchFull(candidates: CompiledRoute[], remaining: string): RouteMatch[] | null {
    for (const c of candidates) {
      const m = (c.prefixRegex ?? c.exactRegex).exec("/" + remaining)
      if (!m) continue
      const params = extractParams(c, m)
      const consumed = m[0]!.replace(/\/$/, "")
      const nextRemaining = stripLeadingSlash(remaining.slice(Math.max(consumed.length - 1, 0)))
      if (nextRemaining === "") {
        return [{ route: c.route, params, remaining }]
      }
      if (c.children.length === 0) continue
      const deeper = matchFull(c.children, nextRemaining)
      if (deeper) return [{ route: c.route, params, remaining }, ...deeper]
    }
    return null
  }

  function isComplete(path: string): boolean {
    const normalized = normalizeForMatch(path)
    return matchFull(top, stripLeadingSlash(normalized)) !== null
  }

  function matchNotFound(path: string): RouteMatch[] | null {
    const original = matchAll(path)
    // 优先用当前布局层级下的嵌套 catch-all（保留布局外壳），把命中的叶子
    // 路由替换为 catch-all；没有嵌套 catch-all 时退到顶层 `*`。
    for (let i = original.length - 1; i >= 0; i--) {
      const entry = original[i]!
      if (entry.route.path === "*") continue
      const nested = entry.route.children?.find(child => child.path === "*")
      if (nested) {
        return [...original.slice(0, i + 1), { route: nested, params: {}, remaining: "" }]
      }
    }
    if (!catchAll) return null
    // 顶层 `*`：保留能作为布局外壳的前缀路由（带 children 的匹配项）。
    const layouts: RouteMatch[] = []
    for (const entry of original) {
      if (!entry.route.children || entry.route.children.length === 0) break
      if (entry.route.path === "*") break
      layouts.push(entry)
    }
    return [...layouts, { route: catchAll, params: {}, remaining: "" }]
  }

  return { matchAll, catchAll, isComplete, matchNotFound }
}
