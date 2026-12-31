import { Signal } from "signal-polyfill"
import { createSignal, effect } from "@kikojs/signal"
import { createHashHistory, createMemoryHistory, createPathHistory } from "./history"
import { createMatcher } from "./matcher"
import { toReactive } from "./reactive"
import { mergeHeads, normalizeHead } from "./head"
import { getRouterErrorReset, setRouterDataWait, setRouterErrorReset } from "./data-state"
import { isNotFoundHelper, isRedirectHelper } from "./utils"
import type {
  ActionContext,
  EntryScroll,
  HeadDescriptor,
  HeadContext,
  HistoryAdapter,
  HistoryLocation,
  LoaderContext,
  NavigateOptions,
  NavigationState,
  NotFoundDescriptor,
  RedirectDescriptor,
  RouteComponentProps,
  RouteErrorContext,
  RouteGuard,
  RouteLocation,
  RouteMode,
  RouteParams,
  RouteQuery,
  RouteMatch,
  RouteLoader,
  RouteRecord,
  Router,
  RouterHydrationData,
  RouterOptions,
  RouterReadyResult,
  ScrollPosition,
  SubmitOptions,
  SubmitResult,
} from "./types"
import { claimManualScrollRestoration, releaseManualScrollRestoration } from "./history"

let keyCounter = 0
function nextKey(): string {
  return `${Date.now().toString(36)}-${++keyCounter}`
}

function parseQuery(search: string): RouteQuery {
  const query: RouteQuery = {}
  const params = new URLSearchParams(search)
  for (const [key, value] of params) {
    const existing = query[key]
    if (existing === undefined) {
      query[key] = value
    } else if (Array.isArray(existing)) {
      existing.push(value)
    } else {
      query[key] = [existing, value]
    }
  }
  return query
}

/** 规范化 base：`/app/` → `/app`，`app` → `/app`，`/` → `""`。 */
function normalizeBase(base: string | undefined): string {
  if (!base || base === "/") return ""
  const withLeading = base.startsWith("/") ? base : "/" + base
  const trimmed = withLeading.replace(/\/+$/, "")
  return trimmed === "" ? "" : trimmed
}

type GuardOutcome = RedirectDescriptor | false | null

/** 一次 commit 管线的落定结果（供初始管线判断是否应用滚动等） */
type CommitResult = "committed" | "blocked" | "stale" | "noop"

/**
 * 一次导航的数据阶段结果（loader + head）。`matches` / `values` 已经反映
 * notFound 兜底后的显示链（catch-all 替换尾部），`notFoundAt` 是当前匹配链
 * 的替换下标（null 表示未启用 notFound 兜底）。
 */
type DataPhase =
  | {
      kind: "ok"
      matches: RouteMatch[]
      values: unknown[]
      head: HeadDescriptor | null
      notFound: boolean
      /** 显示链与 path 派生链不同（loader notFound 兜底到 catch-all）时写入 matchedOverride */
      override: RouteMatch[] | null
      /** 按显示匹配深度的错误（无错为 null）；loader/action 错误不阻断提交 */
      errors: readonly (unknown | null)[]
    }
  | { kind: "redirect"; redirect: RedirectDescriptor }
  | { kind: "stale" }
  | { kind: "error"; error: unknown }

type LoaderResult =
  | { kind: "ok"; value: unknown }
  | { kind: "redirect"; redirect: RedirectDescriptor }
  | { kind: "notFound"; index: number; data: unknown }
  | { kind: "error"; error: unknown }
  | { kind: "aborted" }

/** 一次 commit 的内部选项（重定向递归复用同一 seq） */
interface CommitOptionsInternal {
  replace?: boolean
  state?: unknown
  redirectDepth?: number
  seq?: number
  initial?: boolean
  skipLeave?: boolean
  /** 本次提交的 action 载荷；仅首次目标执行，重定向后不再携带 */
  submit?: SubmitPayload
  /** 跳过同 URL noop 判定（submit / invalidate 需重跑数据） */
  force?: boolean
}

/** 已构造好的 action 提交载荷 */
interface SubmitPayload {
  method: string
  body?: FormData
  headers?: HeadersInit
}

/** commit 的完整落定结果 */
interface CommitOutcome {
  result: CommitResult
  actionData?: unknown
  actionError?: unknown
}

/** action 错误记录（深度 + 错误） */
interface ActionErrorInfo {
  index: number
  error: unknown
}

/** prefetch 缓存：一次已完成的 data phase，按目标 fullPath 复用一次 */
interface PrefetchEntry {
  phase: DataPhase
}

const REDIRECT_KEYS = new Set(["path", "replace", "state"])

/** 把控制流描述符与普通返回值区分开（helper 构造的优先识别）。 */
function isRedirectLike(value: unknown): value is RedirectDescriptor {
  if (isRedirectHelper(value)) return true
  if (typeof value !== "object" || value === null) return false
  const record = value as Record<string, unknown>
  if (typeof record.path !== "string") return false
  for (const key of Object.keys(record)) {
    if (!REDIRECT_KEYS.has(key)) return false
  }
  return true
}

function isNotFoundLike(value: unknown): value is NotFoundDescriptor {
  return (
    isNotFoundHelper(value) ||
    (typeof value === "object" && value !== null && (value as NotFoundDescriptor).notFound === true)
  )
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  )
}

/** 鸭子类型识别 FormData（兼容跨 realm 的 happy-dom / Node FormData 实例）。 */
function isFormDataLike(value: unknown): value is FormData {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as FormData).append === "function" &&
    typeof (value as FormData).get === "function" &&
    typeof (value as FormData).entries === "function"
  )
}

function appendFormValue(fd: FormData, key: string, value: unknown): void {
  if (value === undefined) return
  if (Array.isArray(value)) {
    for (const item of value) appendFormValue(fd, key, item)
    return
  }
  if (value === null) {
    fd.append(key, "")
    return
  }
  if (typeof value === "string") {
    fd.append(key, value)
    return
  }
  if (typeof value === "number" || typeof value === "boolean") {
    fd.append(key, String(value))
    return
  }
  if (typeof Blob !== "undefined" && value instanceof Blob) {
    fd.append(key, value)
    return
  }
  // 普通对象/数组以外的值按 JSON 文本提交，避免变成 "[object Object]"。
  let serialized: string
  try {
    serialized = JSON.stringify(value) ?? String(value)
  } catch {
    serialized = String(value)
  }
  fd.append(key, serialized)
}

/** 把 submit 选项里的 formData 归一化为 FormData body。 */
function normalizeSubmitBody(
  input: FormData | Record<string, unknown> | undefined,
): FormData | undefined {
  if (input === undefined) return undefined
  if (isFormDataLike(input)) return input
  const fd = new FormData()
  for (const [key, value] of Object.entries(input)) appendFormValue(fd, key, value)
  return fd
}

const BODYLESS_METHODS = new Set(["GET", "HEAD"])

/** 按目标位置构造 action 可读的 Request（客户端与 SSR 共用）。 */
function createActionRequest(url: string, payload: SubmitPayload): Request {
  const init: RequestInit = { method: payload.method }
  if (payload.headers !== undefined) init.headers = payload.headers
  if (payload.body !== undefined && !BODYLESS_METHODS.has(payload.method)) {
    init.body = payload.body
  }
  return new Request(url, init)
}

/**
 * action 返回值分类：只有 helper 构造的 redirect/notFound 才算控制流，普通数据
 * （即使恰好含有 `path` 字段）仍作为 actionData 提交。
 */
function classifyActionValue(value: unknown): LoaderResult {
  if (isRedirectHelper(value)) return { kind: "redirect", redirect: value }
  if (isNotFoundHelper(value)) return { kind: "notFound", index: 0, data: value.data }
  return { kind: "ok", value }
}

/** action 抛错分类：抛出的控制流描述符（含结构同形）走重定向/404，其余记为 actionError。 */
function classifyActionError(err: unknown, signal: AbortSignal): LoaderResult {
  if (isRedirectLike(err)) return { kind: "redirect", redirect: err }
  if (isNotFoundLike(err)) return { kind: "notFound", index: 0, data: err.data }
  if (signal.aborted) return { kind: "aborted" }
  reportError(err)
  return { kind: "error", error: err }
}

function matchChainDiffers(a: RouteMatch[], b: RouteMatch[]): boolean {
  if (a.length !== b.length) return true
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.route !== b[i]!.route) return true
  }
  return false
}

function sameParams(a: RouteParams, b: RouteParams): boolean {
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) return false
  }
  return true
}

function chainHasBlockingData(list: RouteMatch[]): boolean {
  return list.some(
    match => match.route.loader !== undefined || typeof match.route.head === "function",
  )
}

function parseHydrationData(
  input: RouterHydrationData | string | null | undefined,
): RouterHydrationData | null {
  if (input === null || input === undefined) return null
  let value: unknown = input
  if (typeof input === "string") {
    try {
      value = JSON.parse(input)
    } catch {
      return null
    }
  }
  if (typeof value !== "object" || value === null) return null
  const data = value as Partial<RouterHydrationData>
  if (
    data.v !== 1 ||
    typeof data.location !== "string" ||
    typeof data.status !== "number" ||
    !Array.isArray(data.matched) ||
    !Array.isArray(data.data)
  ) {
    return null
  }
  return data as RouterHydrationData
}

function readHydrationScript(): RouterHydrationData | null {
  if (typeof document === "undefined") return null
  const script = document.getElementById("kiko-router-data")
  if (!script) return null
  return parseHydrationData(script.textContent)
}

function normalizeGuardResult(result: boolean | string | RedirectDescriptor | void): GuardOutcome {
  if (result === false) return false
  if (result === undefined || result === null || result === true) return null
  // 守卫返回的字符串目标可以是运行时拼出的任意路径（如登录后跳回），
  // 即使项目用 RouterPaths 收窄了 NavPath 也必须放行。
  if (typeof result === "string") return { path: result as RedirectDescriptor["path"] }
  if (
    result !== null &&
    typeof result === "object" &&
    typeof (result as RedirectDescriptor).path === "string"
  ) {
    return result as RedirectDescriptor
  }
  throw new TypeError(
    "Invalid guard result: expected boolean, string, or RedirectDescriptor with a string path",
  )
}

function resolveLocation(path: string, state: unknown, key: string): RouteLocation {
  const hashIndex = path.indexOf("#")
  const hash = hashIndex >= 0 ? path.slice(hashIndex + 1) : ""
  const beforeHash = hashIndex >= 0 ? path.slice(0, hashIndex) : path
  const queryIndex = beforeHash.indexOf("?")
  const query = queryIndex >= 0 ? parseQuery(beforeHash.slice(queryIndex + 1)) : {}
  const pathname = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash
  return {
    path: pathname || "/",
    hash,
    query,
    fullPath: path,
    state,
    key,
  }
}
/** 下一帧：浏览器走 rAF；无 rAF 的环境（测试/非 DOM）退化为微任务 */
function nextFrame(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve())
  else queueMicrotask(resolve)
  return promise
}

export function createRouter(options: RouterOptions): Router {
  // 规范化 base：去尾斜杠（"/app/" → "/app"）、补前导斜杠（"app" → "/app"）；
  // 空串/"/" 视为无 base。未规范化会让 base "/app/" + "/users" 拼出
  // "//users" 这类双斜杠 URL，history 读回时也匹配不上。
  const base = normalizeBase(options.base)
  const ownsHistory = options.history === undefined
  const history: HistoryAdapter =
    options.history ??
    (options.mode === "hash"
      ? createHashHistory()
      : options.mode === "memory"
        ? createMemoryHistory()
        : createPathHistory(base))
  const mode: RouteMode = history.kind

  // --- scrollBehavior 接管 -------------------------------------------------
  const scrollHandler = options.scrollBehavior
  let scrollOwned = false
  let detachScrollListener: (() => void) | undefined
  if (scrollHandler) {
    scrollOwned = claimManualScrollRestoration()
    // 持续把用户滚动写回当前条目，前进/后退时才有准确的 savedPosition
    if (typeof window !== "undefined") {
      let raf = 0
      const scheduleSave = (): void => {
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => {
            raf = 0
            history.setEntryScroll(currentScroll())
          })
        } else {
          queueMicrotask(() => {
            raf = 0
            history.setEntryScroll(currentScroll())
          })
        }
      }
      const onScroll = (): void => {
        if (raf) return
        raf = 1
        scheduleSave()
      }
      window.addEventListener("scroll", onScroll, { passive: true })
      detachScrollListener = () => {
        window.removeEventListener("scroll", onScroll)
        raf = 0
      }
    }
  }

  const currentScroll = (): EntryScroll => ({ top: window.scrollY ?? 0, left: window.scrollX ?? 0 })

  /** 离开当前条目前存下滚动位置（仅配置了 scrollBehavior 时） */
  function saveCurrentScroll(): void {
    if (!scrollHandler || typeof window === "undefined") return
    history.setEntryScroll(currentScroll())
  }

  /** 导航完成、DOM 渲染落定后应用滚动目标 */
  async function applyScroll(
    to: RouteLocation,
    from: RouteLocation | null,
    savedPosition: ScrollPosition | null,
    seq: number,
  ): Promise<void> {
    if (!scrollHandler || typeof window === "undefined") return
    let result: ScrollPosition | false | void
    try {
      result = await scrollHandler(to, from, savedPosition)
    } catch (err) {
      reportError(err)
      return
    }
    await nextFrame()
    if (disposed || seq !== navigationSeq || result === false || result === undefined) return
    try {
      if (result.el !== undefined) {
        const el = typeof result.el === "string" ? document.querySelector(result.el) : result.el
        el?.scrollIntoView({ behavior: result.behavior, block: "start", inline: "start" })
        return
      }
      window.scrollTo({
        top: result.top ?? 0,
        left: result.left ?? 0,
        behavior: result.behavior,
      })
    } catch (err) {
      // 滚动本身失败（自定义 scrollTo / 无效选择器等）不应打断导航。
      reportError(err)
    }
  }

  /** 拼回完整路径（路径 + query + # 片段），三种 history 语义一致 */
  function joinRaw(raw: HistoryLocation): string {
    return raw.path + (raw.hash ? "#" + raw.hash : "")
  }

  /**
   * 从 history 原始位置得到 router 视角的路径。memory history 不触碰 URL，
   * 深链（`createMemoryHistory("/app/users")`）不会像 path history 那样自己
   * 剥掉 base；这里按 path 模式同样的规则补上 base 剥离，保证 memory 深链
   * 与 `base` 一致。
   */
  function historyPath(raw: HistoryLocation): string {
    if (mode !== "memory" || !base) return raw.path
    const queryIndex = raw.path.indexOf("?")
    const pathname = queryIndex >= 0 ? raw.path.slice(0, queryIndex) : raw.path
    const search = queryIndex >= 0 ? raw.path.slice(queryIndex) : ""
    if (pathname !== base && !pathname.startsWith(base + "/")) return raw.path
    return (pathname.slice(base.length) || "/") + search
  }

  /** 用于识别“本次变化是否由 router 自己写入”的位置键（路径 + hash） */
  function rawKey(raw: HistoryLocation): string {
    return joinRaw(raw)
  }

  const routes = options.routes ?? []
  const matcher = createMatcher(routes)

  const beforeEachOpt = options.beforeEach
  // 拷贝调用方传入的数组：后续注册/移除守卫不能改动调用方的配置对象。
  const globalBefore: RouteGuard[] = Array.isArray(beforeEachOpt)
    ? [...beforeEachOpt]
    : beforeEachOpt
      ? [beforeEachOpt]
      : []
  const afterEachOpt = options.afterEach
  const globalAfter: ((to: RouteLocation, from: RouteLocation | null) => void)[] =
    afterEachOpt === undefined
      ? []
      : Array.isArray(afterEachOpt)
        ? [...afterEachOpt]
        : [afterEachOpt]

  const initialRaw = history.location.get()
  const initialLocation = resolveLocation(
    historyPath(initialRaw) + (initialRaw.hash ? "#" + initialRaw.hash : ""),
    initialRaw.state,
    nextKey(),
  )
  const location = createSignal<RouteLocation>(initialLocation)
  // 独立 path 信号：location.set 每次导航都会变，但 path 只在真正改变时通知，
  // 让 matched 及依赖它的订阅不被 query/hash 变化无效化。
  const path = createSignal(initialLocation.path)

  // loader / head 状态。loaderData 按显示匹配链下标存储；matchedOverride 用于
  // loader 抛出 notFound() 时把叶子替换为 catch-all（路径本身没变，单纯
  // path 派生的 matched 无法表达）。
  const loaderData = createSignal<readonly unknown[]>([])
  // action 状态：actionData 是最近一次提交的返回数据；actionError 是 action 抛出的
  // 非控制流错误（无错为 null）。actionErrorIndex 记录错误所在匹配深度，供 reset 清理。
  const actionData = createSignal<unknown>(undefined)
  const actionError = createSignal<unknown>(null)
  let actionErrorIndex = -1
  // 按匹配深度的错误数组（loader / action 错误；无错为 null）。
  const errors = createSignal<readonly (unknown | null)[]>([])
  const navigationState = createSignal<NavigationState>("idle")
  const navigation = new Signal.Computed(() => navigationState.get())
  const head = createSignal<HeadDescriptor | null>(null)
  const matchedOverride = createSignal<RouteMatch[] | null>(null)
  const notFoundFlag = createSignal(false)
  const statusFixed = createSignal<number | null>(null)

  const matched = new Signal.Computed(() => {
    return matchedOverride.get() ?? matcher.matchAll(path.get())
  })

  const currentRoute = new Signal.Computed(() => {
    const list = matched.get()
    return list[list.length - 1]?.route ?? null
  })

  const params = new Signal.Computed(() => {
    const list = matched.get()
    const result: RouteParams = {}
    for (const item of list) {
      Object.assign(result, item.params)
    }
    return result
  })

  const query = new Signal.Computed(() => location.get().query)

  const status = new Signal.Computed(() => {
    const fixed = statusFixed.get()
    if (fixed !== null) return fixed
    if (notFoundFlag.get()) return 404
    const list = matched.get()
    const last = list[list.length - 1]
    if (!last) return 404
    if (last.route.path === "*") return last.route.status ?? 404
    // 未完整消费路径（无 catch-all 兜底）也是 404，而不是把部分前缀布局
    // 当成命中返回 200。
    if (!matcher.isComplete(path.get())) return 404
    return last.route.status ?? 200
  })

  const notFound = new Signal.Computed(() => status.get() === 404)

  const dataWait = createSignal(false)

  /** 当前在途 loader / head 的 AbortController；新导航覆盖或 dispose 时 abort。 */
  const activeControllers = new Set<AbortController>()
  function abortActiveLoaders(): void {
    for (const controller of activeControllers) controller.abort()
    activeControllers.clear()
  }

  /** action Request 使用的 origin：配置值优先，其次浏览器 location，SSR 回退 localhost。 */
  function requestOrigin(): string {
    if (options.origin) return options.origin
    if (typeof window !== "undefined" && window.location?.origin) return window.location.origin
    const globalLocation = (globalThis as { location?: { origin?: string } }).location
    if (globalLocation?.origin) return globalLocation.origin
    return "http://localhost"
  }

  /** 按目标位置拼出 logic URL：path/memory 带 base，hash 模式不带。 */
  function requestUrlFor(to: RouteLocation): string {
    const prefix = mode === "hash" ? "" : base
    const full = to.fullPath.startsWith("/") ? to.fullPath : "/" + to.fullPath
    return requestOrigin() + prefix + full
  }

  /** 构造本次提交的 action 载荷（含 FormData body）。 */
  function buildSubmitPayload(options: SubmitOptions | undefined): SubmitPayload {
    const method = (options?.method ?? "POST").toUpperCase()
    const payload: SubmitPayload = { method }
    if (options?.headers !== undefined) payload.headers = options.headers
    const body = normalizeSubmitBody(options?.formData)
    if (body !== undefined) payload.body = body
    return payload
  }

  // prefetch 缓存：key 为目标 fullPath；consumed once（下一次导航复用后删除）。
  // invalidate() 递增 epoch 并清空；在途 prefetch 在 epoch 变化后丢弃结果。
  const prefetchCache = new Map<string, PrefetchEntry>()
  const prefetchInFlight = new Map<string, { promise: Promise<void> }>()
  const prefetchControllers = new Set<AbortController>()
  let prefetchEpoch = 0
  let invalidateCounter = 0

  function abortPrefetches(): void {
    for (const controller of prefetchControllers) controller.abort()
    prefetchControllers.clear()
  }

  /** 匹配链上到第 index 项为止合并后的参数（loader / head 的 ctx.params）。 */
  function paramsUpTo(list: RouteMatch[], index: number): RouteParams {
    const result: RouteParams = {}
    for (let i = 0; i <= index && i < list.length; i++) {
      Object.assign(result, list[i]!.params)
    }
    return result
  }

  function classifyLoaderValue(value: unknown, index: number): LoaderResult {
    if (isRedirectLike(value)) return { kind: "redirect", redirect: value }
    if (isNotFoundLike(value)) return { kind: "notFound", index, data: value.data }
    return { kind: "ok", value }
  }

  function classifyLoaderError(err: unknown, index: number, signal: AbortSignal): LoaderResult {
    if (isRedirectLike(err)) return { kind: "redirect", redirect: err }
    if (isNotFoundLike(err)) return { kind: "notFound", index, data: err.data }
    if (signal.aborted) return { kind: "aborted" }
    // 非控制流错误：报告并记录到 errors[index]，但导航仍提交（向后兼容）。
    reportError(err)
    return { kind: "error", error: err }
  }

  function evaluateHeadsSync(list: RouteMatch[]): HeadDescriptor | null {
    let merged: HeadDescriptor | null = null
    for (const match of list) {
      const routeHead = match.route.head
      if (routeHead === undefined || typeof routeHead === "function") continue
      merged = mergeHeads(merged, normalizeHead(routeHead))
    }
    return merged
  }

  async function evaluateHeadsAsync(
    list: RouteMatch[],
    values: unknown[],
    to: RouteLocation,
    signal: AbortSignal,
  ): Promise<HeadDescriptor | null> {
    let merged: HeadDescriptor | null = null
    for (let i = 0; i < list.length; i++) {
      const match = list[i]!
      const routeHead = match.route.head
      if (routeHead === undefined) continue
      if (typeof routeHead === "function") {
        const context: HeadContext = {
          params: paramsUpTo(list, i),
          query: to.query,
          location: to,
          route: match.route,
          router,
          signal,
          data: values[i],
        }
        try {
          const result = await routeHead(context)
          merged = mergeHeads(merged, normalizeHead(result))
        } catch (err) {
          // head 出错不阻断导航；控制流描述符也不在 head 里生效。
          if (!isRedirectLike(err) && !isNotFoundLike(err) && !signal.aborted) {
            reportError(err)
          }
        }
      } else {
        merged = mergeHeads(merged, normalizeHead(routeHead))
      }
    }
    return merged
  }

  function evaluateHeads(
    list: RouteMatch[],
    values: unknown[],
    to: RouteLocation,
    signal: AbortSignal,
  ): HeadDescriptor | null | Promise<HeadDescriptor | null> {
    if (!list.some(match => typeof match.route.head === "function")) {
      return evaluateHeadsSync(list)
    }
    return evaluateHeadsAsync(list, values, to, signal)
  }

  function finishDataPhase(
    matches: RouteMatch[],
    cells: Array<LoaderResult | undefined>,
    to: RouteLocation,
    signal: AbortSignal,
    actionError?: ActionErrorInfo | null,
  ): DataPhase | Promise<DataPhase> {
    const values: unknown[] = new Array(matches.length).fill(undefined)
    const errs: (unknown | null)[] = new Array(matches.length).fill(null)
    let control:
      | { kind: "redirect"; redirect: RedirectDescriptor }
      | { kind: "notFound"; index: number; data: unknown }
      | null = null
    for (let i = 0; i < matches.length; i++) {
      const cell = cells[i]
      if (!cell) continue
      if (cell.kind === "ok") {
        values[i] = cell.value
      } else if (cell.kind === "error") {
        errs[i] = cell.error
      } else if (cell.kind === "redirect" || cell.kind === "notFound") {
        if (!control) control = cell
      }
    }
    if (control?.kind === "redirect") {
      return { kind: "redirect", redirect: control.redirect }
    }

    let display: RouteMatch[] = matches
    let displayValues: unknown[] = values
    let displayErrors: (unknown | null)[] = errs
    let notFoundHit = false
    let override: RouteMatch[] | null = null
    if (control?.kind === "notFound") {
      notFoundHit = true
      const fallback = matcher.matchNotFound(to.path)
      if (fallback) {
        // 布局前缀保留原 loader 值；新换入的 catch-all 叶子取 notFound(data)。
        const mapped: unknown[] = new Array(fallback.length).fill(undefined)
        const mappedErrors: (unknown | null)[] = new Array(fallback.length).fill(null)
        for (let i = 0; i < fallback.length; i++) {
          const entry = fallback[i]!
          if (i < matches.length && matches[i]!.route === entry.route) {
            mapped[i] = values[i]
            mappedErrors[i] = errs[i] ?? null
          }
        }
        mapped[fallback.length - 1] = control.data
        display = fallback
        displayValues = mapped
        displayErrors = mappedErrors
        if (matchChainDiffers(fallback, matches)) override = fallback
      }
    }
    if (actionError && actionError.index >= 0 && actionError.index < displayErrors.length) {
      displayErrors[actionError.index] = actionError.error
    }

    const headResult = evaluateHeads(display, displayValues, to, signal)
    const build = (resolvedHead: HeadDescriptor | null): DataPhase => ({
      kind: "ok",
      matches: display,
      values: displayValues,
      head: resolvedHead,
      notFound: notFoundHit,
      override,
      errors: displayErrors,
    })
    if (isPromiseLike(headResult)) {
      return Promise.resolve(headResult).then(result => build(result ?? null))
    }
    return build(headResult)
  }

  function runDataPhase(
    matches: RouteMatch[],
    to: RouteLocation,
    parentSignal: AbortSignal,
    seed?: { index: number; data: unknown },
    actionError?: ActionErrorInfo | null,
  ): DataPhase | Promise<DataPhase> {
    // 每个 loader 独立 controller（受导航级 controller 联动）：
    // - redirect：立即中止所有兄弟 loader；
    // - notFound：只中止比它更深的 loader，保留布局前缀 loader 的数据；
    // - 新导航 / dispose：导航级 parentSignal 一并中止全部。
    const controllers: AbortController[] = []
    for (let i = 0; i < matches.length; i++) {
      const c = new AbortController()
      if (parentSignal.aborted) c.abort()
      else parentSignal.addEventListener("abort", () => c.abort(), { once: true })
      controllers[i] = c
    }
    const cells: Array<LoaderResult | undefined> = new Array(matches.length)
    const taskByIdx = new Map<number, Promise<void>>()
    const tasks: Array<Promise<void>> = []
    let control: { index: number; result: LoaderResult } | null = null
    let resolveControl: (() => void) | null = null
    const controlPromise = new Promise<void>(resolve => {
      resolveControl = resolve
    })
    const abortFrom = (index: number): void => {
      for (let i = index; i < controllers.length; i++) controllers[i]!.abort()
    }
    const setControl = (index: number, result: LoaderResult): void => {
      if (control) return
      control = { index, result }
      // redirect 改道时其它 loader 全部作废；notFound 只作废更深层。
      abortFrom(result.kind === "redirect" ? 0 : index + 1)
      resolveControl?.()
    }
    // action 返回 notFound()：等价于最深层 loader 抛出 notFound，只跑前缀
    // 布局 loader，把 notFound(data) 交给 catch-all 叶子。
    if (seed && seed.index >= 0 && seed.index < matches.length) {
      const seeded: LoaderResult = { kind: "notFound", index: seed.index, data: seed.data }
      cells[seed.index] = seeded
      control = { index: seed.index, result: seeded }
      abortFrom(seed.index + 1)
      ;(resolveControl as (() => void) | null)?.()
    }
    for (let i = 0; i < matches.length; i++) {
      if (seed && i >= seed.index) break
      const match = matches[i]!
      const loader = match.route.loader as RouteLoader<unknown> | undefined
      if (!loader) continue
      const controller = controllers[i]!
      const context: LoaderContext = {
        params: paramsUpTo(matches, i),
        query: to.query,
        location: to,
        route: match.route,
        router,
        signal: controller.signal,
      }
      let raw: unknown
      try {
        raw = loader(context)
      } catch (err) {
        const result = classifyLoaderError(err, i, controller.signal)
        cells[i] = result
        if (result.kind === "redirect" || result.kind === "notFound") {
          setControl(i, result)
          break
        }
        continue
      }
      if (isPromiseLike(raw)) {
        const task = Promise.resolve(raw).then(
          value => {
            const result = classifyLoaderValue(value, i)
            cells[i] = result
            if (result.kind === "redirect" || result.kind === "notFound") {
              setControl(i, result)
            }
          },
          err => {
            const result = classifyLoaderError(err, i, controller.signal)
            cells[i] = result
            if (result.kind === "redirect" || result.kind === "notFound") {
              setControl(i, result)
            }
          },
        )
        taskByIdx.set(i, task)
        tasks.push(task)
      } else {
        const result = classifyLoaderValue(raw, i)
        cells[i] = result
        if (result.kind === "redirect" || result.kind === "notFound") {
          setControl(i, result)
          break
        }
      }
    }

    const finishWithControl = (): DataPhase | Promise<DataPhase> => {
      const current = control
      if (!current) return finishDataPhase(matches, cells, to, parentSignal, actionError)
      if (current.result.kind === "redirect") {
        // 立即改道，不等兄弟 loader。
        return { kind: "redirect", redirect: current.result.redirect }
      }
      // notFound：等前缀布局的 loader 落定，保留其数据后再替换叶子。
      const prefix: Array<Promise<void>> = []
      for (const [index, task] of taskByIdx) {
        if (index < current.index) prefix.push(task)
      }
      return Promise.all(prefix).then(() =>
        finishDataPhase(matches, cells, to, parentSignal, actionError),
      )
    }

    if (control) return finishWithControl()
    if (tasks.length === 0) return finishDataPhase(matches, cells, to, parentSignal, actionError)
    return Promise.race([Promise.all(tasks), controlPromise]).then(finishWithControl)
  }

  function updateLocation(pathname: string, state: unknown, key: string): void {
    const loc = resolveLocation(pathname, state, key)
    location.set(loc)
    // State.set 对相同值不通知：query/hash 变化时 path 信号保持静默
    if (loc.path !== path.get()) path.set(loc.path)
  }

  function sameHydratedChain(
    chain: RouteMatch[],
    hydrated: Array<{ path: string; params: RouteParams }>,
  ): boolean {
    if (chain.length !== hydrated.length) return false
    for (let i = 0; i < chain.length; i++) {
      const match = chain[i]!
      const entry = hydrated[i]!
      if (match.route.path !== entry.path) return false
      if (!sameParams(match.params, entry.params)) return false
    }
    return true
  }

  /** 采用服务端序列化的路由数据（loader / head / status）；不匹配返回 false。 */
  function adoptHydration(input: RouterHydrationData | null | undefined): boolean {
    const hydration = parseHydrationData(input)
    if (!hydration) return false
    if (hydration.location !== initialLocation.fullPath) return false
    const natural = matcher.matchAll(initialLocation.path)
    let display: RouteMatch[] | null = null
    if (hydration.notFound === true) {
      const fallback = matcher.matchNotFound(initialLocation.path)
      if (fallback && sameHydratedChain(fallback, hydration.matched)) display = fallback
      else if (sameHydratedChain(natural, hydration.matched)) display = natural
    } else if (sameHydratedChain(natural, hydration.matched)) {
      display = natural
    }
    if (!display) return false
    const values: unknown[] = new Array(display.length).fill(undefined)
    for (const entry of hydration.data) {
      if (Number.isInteger(entry.index) && entry.index >= 0 && entry.index < display.length) {
        values[entry.index] = entry.value
      }
    }
    loaderData.set(values)
    head.set(hydration.head ?? null)
    matchedOverride.set(matchChainDiffers(display, natural) ? display : null)
    notFoundFlag.set(hydration.notFound === true)
    statusFixed.set(hydration.status)
    // 水合恢复错误/action 状态：服务端 loader 抛出错误并渲染 errorComponent 时，
    // 客户端不能因为跳过 loader 而把错误分支丢掉（否则水合失配）。
    const hydratedErrors: (unknown | null)[] = new Array(display.length).fill(null)
    for (const entry of hydration.errors ?? []) {
      if (Number.isInteger(entry.index) && entry.index >= 0 && entry.index < display.length) {
        hydratedErrors[entry.index] = entry.error
      }
    }
    errors.set(hydratedErrors)
    if (hydration.actionError !== undefined) {
      actionError.set(hydration.actionError)
      actionErrorIndex = display.length - 1
    } else {
      actionError.set(null)
      actionErrorIndex = -1
    }
    actionData.set(hydration.actionData)
    return true
  }

  async function runGuards(
    to: RouteLocation,
    from: RouteLocation | null,
    skipLeave = false,
  ): Promise<GuardOutcome> {
    // 标准顺序：global beforeEach → beforeLeave（child→parent）→
    // beforeEnter（parent→child）→ 路由 redirect（重定向在离开守卫之后
    // 处理）。目标路由的 redirect 仍需先于它的 beforeEnter 生效，否则
    // 重定向路由自己的进入守卫会在目标上错误执行。
    let pendingRedirect: RedirectDescriptor | null = null
    // 迭代快照：守卫/钩子内部注册或移除不影响本次执行序列。
    for (const guard of [...globalBefore]) {
      const result = normalizeGuardResult(await guard(to, from, router))
      if (result === false) return false
      if (result) {
        // 守卫重定向也要等离开守卫放行后再处理，不能在离开守卫之前跳走。
        pendingRedirect = result
        break
      }
    }
    // 离开旧路由的守卫：由最深（最具体）的子路由向父路由回退。
    if (from && !skipLeave) {
      const leaving = matcher.matchAll(from.path)
      for (let i = leaving.length - 1; i >= 0; i--) {
        const beforeLeave = leaving[i]!.route.beforeLeave
        if (!beforeLeave) continue
        const result = normalizeGuardResult(await beforeLeave(to, from, router))
        if (result === false) return false
        if (result) {
          pendingRedirect ??= result
          break
        }
      }
    }
    if (pendingRedirect) return pendingRedirect
    // 目标路由的重定向（在离开守卫之后生效）与进入守卫（parent→child）。
    // redirect 先于 beforeEnter：重定向路由自身不应被“进入”。
    for (const item of matcher.matchAll(to.path)) {
      if (item.route.redirect) {
        const redirect = item.route.redirect
        const target = typeof redirect === "string" ? redirect : await redirect(to, from)
        return { path: target, replace: true }
      }
      if (item.route.beforeEnter) {
        const result = normalizeGuardResult(await item.route.beforeEnter(to, from, router))
        if (result === false) return false
        if (result) return result
      }
    }
    return null
  }

  const MAX_REDIRECT_DEPTH = 10

  // Monotonic navigation id: async guard results from older navigations are
  // discarded once a newer navigation starts.
  let navigationSeq = 0

  // 自己写入 history 的位置键：effect 看到这些键时跳过守卫管线（守卫已在
  // commit 前跑过）。用键集合而非计数器：若注入的 history 写入后不通知
  // 信号、或多次写入被微任务合并成一次通知，计数器会永久泄漏并吞掉后续
  // 外部导航；键集合在每次 effect 运行时清空，不会残留。
  const selfWrites = new Set<string>()
  // 被守卫拦截的 popstate 会 history.go(-1) 回退；期望回退到的位置键。
  // 若已在首条记录（go(-1) 不产生事件），该期望保留，但后续外部位置键
  // 不匹配时会清除并正常处理，不会像旧计数器那样泄漏。
  let pendingCompensationKey: string | null = null

  /** 未配置 scrollBehavior 时的 hash 自动滚动：导航到 #id 后滚到对应元素（SSR 无操作）。 */
  function applyHashScroll(to: RouteLocation, seq: number): void {
    if (scrollHandler || disposed || typeof window === "undefined" || !to.hash) return
    void nextFrame().then(() => {
      if (disposed || seq !== navigationSeq) return
      if (typeof document === "undefined") return
      const hash = to.hash
      let el: Element | null = null
      try {
        el = document.getElementById(hash)
      } catch {
        el = null
      }
      if (!el) {
        try {
          el = document.getElementById(decodeURIComponent(hash))
        } catch {
          el = null
        }
      }
      if (!el) {
        try {
          const escaped =
            typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(hash) : hash
          el = document.querySelector(`#${escaped}`)
        } catch {
          el = null
        }
      }
      if (!el) return
      try {
        el.scrollIntoView({ block: "start", inline: "nearest" })
      } catch (err) {
        reportError(err)
      }
    })
  }

  async function commit(target: string, opts: CommitOptionsInternal): Promise<CommitOutcome> {
    const {
      redirectDepth = 0,
      seq = navigationSeq,
      initial = false,
      skipLeave = false,
      submit,
    } = opts
    // A disposed router is inert: reject every navigation, including a fresh
    // one started after dispose() (its new sequence id would otherwise pass
    // the stale check and write history / location / afterEach).
    if (disposed || seq !== navigationSeq) return { result: "stale" }
    // 新一次导航覆盖旧的在途 loader（守卫阶段也要中止，否则被快速导航
    // 取代的 loader 会继续占用请求；自身重定向递归时上一阶段已移除 controller）。
    abortActiveLoaders()
    if (redirectDepth > MAX_REDIRECT_DEPTH) {
      throw new Error(`Too many redirects when navigating to ${target}`)
    }
    const state = opts.state
    // 初始管线没有“离开的旧路由”：beforeLeave 不参与首屏守卫。
    const from = initial ? null : location.get()
    const to = resolveLocation(target, state, nextKey())
    // Avoid duplicate history entries for the same URL (unless explicitly
    // replacing). Query-only and hash-only changes still navigate because
    // fullPath differs. submit 需要重跑 action/loader，用 force 跳过 noop。
    if (
      !opts.force &&
      !opts.replace &&
      from &&
      to.fullPath === from.fullPath &&
      to.state === from.state
    ) {
      return { result: "noop" }
    }
    const guardOutcome = await runGuards(to, from, skipLeave)
    if (seq !== navigationSeq) return { result: "stale" }
    if (guardOutcome === false) {
      // 被守卫阻止，不执行导航
      return { result: "blocked" }
    }
    if (guardOutcome) {
      // 重定向时递归处理，避免无限循环由调用方控制；重定向目标不执行原 action。
      return commit(guardOutcome.path, {
        state: guardOutcome.state,
        replace: guardOutcome.replace ?? true,
        redirectDepth: redirectDepth + 1,
        seq,
        initial,
        // 离开守卫已经为本次导航放行：重定向目标不再重复执行 beforeLeave。
        skipLeave: true,
        force: opts.force,
      })
    }

    if (seq !== navigationSeq) return { result: "stale" }
    const dataMatches = matcher.matchAll(to.path)

    // ---- action 阶段：仅 submit 且目标 leaf 路由定义了 action 时执行 ----
    let actionErrorInfo: ActionErrorInfo | null = null
    let actionDataValue: unknown = undefined
    let notFoundSeed: { index: number; data: unknown } | null = null
    if (submit) {
      // 提交可能修改数据：目标 URL 的 prefetch 缓存作废（action 提交不复用缓存）。
      prefetchCache.delete(to.fullPath)
      const leafIndex = dataMatches.length - 1
      const leaf = dataMatches[leafIndex]
      const action = leaf?.route.action
      if (leaf && action) {
        abortActiveLoaders()
        const controller = new AbortController()
        activeControllers.add(controller)
        let outcome: LoaderResult
        try {
          const request = createActionRequest(requestUrlFor(to), submit)
          const context: ActionContext = {
            request,
            params: paramsUpTo(dataMatches, leafIndex),
            query: to.query,
            location: to,
            route: leaf.route,
            router,
            signal: controller.signal,
          }
          const raw = action(context)
          outcome = isPromiseLike(raw) ? classifyActionValue(await raw) : classifyActionValue(raw)
        } catch (err) {
          outcome = classifyActionError(err, controller.signal)
        } finally {
          activeControllers.delete(controller)
        }
        if (seq !== navigationSeq) return { result: "stale" }
        if (outcome.kind === "redirect") {
          return commit(outcome.redirect.path, {
            state: outcome.redirect.state,
            replace: outcome.redirect.replace ?? true,
            redirectDepth: redirectDepth + 1,
            seq,
            initial,
            skipLeave: true,
            force: true,
          })
        }
        if (outcome.kind === "notFound") {
          notFoundSeed = { index: leafIndex, data: outcome.data }
        } else if (outcome.kind === "error") {
          actionErrorInfo = { index: leafIndex, error: outcome.error }
        } else if (outcome.kind === "ok") {
          actionDataValue = outcome.value
        } else {
          // aborted（dispose / 新导航）且 seq 未变化：丢弃。
          return { result: "stale" }
        }
      }
    }
    if (seq !== navigationSeq) return { result: "stale" }

    // ---- 数据阶段：prefetch 缓存复用（有 action 的提交不复用）→ loader/head ----
    let data: DataPhase | null = null
    if (!submit) {
      const key = to.fullPath
      const inFlight = prefetchInFlight.get(key)
      if (inFlight) {
        await inFlight.promise
        if (seq !== navigationSeq) return { result: "stale" }
      }
      const cached = prefetchCache.get(key)
      if (cached) {
        prefetchCache.delete(key)
        data = cached.phase
      }
    }
    if (data?.kind === "redirect") {
      return commit(data.redirect.path, {
        state: data.redirect.state,
        replace: data.redirect.replace ?? true,
        redirectDepth: redirectDepth + 1,
        seq,
        initial,
        skipLeave: true,
        force: true,
      })
    }
    if (!data) {
      const blocking = chainHasBlockingData(dataMatches)
      if (!blocking && !notFoundSeed) {
        const fastErrors: (unknown | null)[] = new Array(dataMatches.length).fill(null)
        if (
          actionErrorInfo &&
          actionErrorInfo.index >= 0 &&
          actionErrorInfo.index < fastErrors.length
        ) {
          fastErrors[actionErrorInfo.index] = actionErrorInfo.error
        }
        data = {
          kind: "ok",
          matches: dataMatches,
          values: [],
          head: evaluateHeadsSync(dataMatches),
          notFound: false,
          override: null,
          errors: fastErrors,
        }
      } else {
        abortActiveLoaders()
        const controller = new AbortController()
        activeControllers.add(controller)
        const phase = runDataPhase(
          dataMatches,
          to,
          controller.signal,
          notFoundSeed ?? undefined,
          actionErrorInfo,
        )
        data = isPromiseLike(phase) ? await phase : phase
        activeControllers.delete(controller)
        if (seq !== navigationSeq) return { result: "stale" }
        if (data.kind === "stale") return { result: "stale" }
        if (data.kind === "error") {
          reportError(data.error)
          return { result: "blocked" }
        }
        if (data.kind === "redirect") {
          return commit(data.redirect.path, {
            state: data.redirect.state,
            replace: data.redirect.replace ?? true,
            redirectDepth: redirectDepth + 1,
            seq,
            initial,
            skipLeave: true,
            force: true,
          })
        }
      }
    }
    if (seq !== navigationSeq) return { result: "stale" }
    const okData = data as Extract<DataPhase, { kind: "ok" }>
    // 同 URL 提交（无 replace）不产生新的历史条目，表单重提不会堆积重复记录。
    const sameUrlSubmit =
      submit !== undefined &&
      !opts.replace &&
      from !== null &&
      to.fullPath === from.fullPath &&
      to.state === from.state
    // 初始管线在没有发生重定向时不需要写 history：location 本来就来自
    // 当前条目，写回会覆盖初始加载期间（守卫 await 期间）已经发生的
    // popstate / 外部导航，并被自写入识别静默吞掉。
    if (!initial || redirectDepth > 0) {
      if (!sameUrlSubmit) {
        // Internal write: the history-location effect must not treat our own
        // push/replace as an external navigation.
        saveCurrentScroll()
        if (opts.replace) {
          history.replace(target, state)
        } else {
          history.push(target, state)
        }
        const written = history.location.get()
        if (written !== lastRaw) selfWrites.add(rawKey(written))
      }
    }
    loaderData.set(okData.values)
    head.set(okData.head)
    matchedOverride.set(okData.override)
    notFoundFlag.set(okData.notFound)
    statusFixed.set(null)
    errors.set(okData.errors)
    if (submit) {
      actionData.set(actionDataValue)
      actionError.set(actionErrorInfo ? actionErrorInfo.error : null)
      actionErrorIndex = actionErrorInfo ? actionErrorInfo.index : -1
    } else {
      actionData.set(undefined)
      actionError.set(null)
      actionErrorIndex = -1
    }
    updateLocation(target, state, to.key)
    // 初始管线不是一次“导航完成”：不触发全局 afterEach（沿用既有语义），
    // 滚动目标由 ready 用条目保存的位置应用（见下方 applyScroll 调用）。
    if (!initial) {
      for (const hook of [...globalAfter]) {
        hook(to, from)
      }
      if (!sameUrlSubmit) void applyScroll(to, from, null, seq)
    }
    if (!sameUrlSubmit) applyHashScroll(to, seq)
    return {
      result: "committed",
      actionData: submit ? actionDataValue : undefined,
      actionError: submit && actionErrorInfo ? actionErrorInfo.error : undefined,
    }
  }

  function navigate(to: string | number, opts: NavigateOptions = {}): Promise<void> {
    if (disposed) return Promise.resolve()
    if (typeof to === "number") {
      history.go(to)
      return Promise.resolve()
    }
    const seq = ++navigationSeq
    const finishLoading = (): void => {
      if (seq === navigationSeq && !disposed && navigationState.get() === "loading") {
        navigationState.set("idle")
      }
    }
    navigationState.set("loading")
    return commit(to, { state: opts.state, replace: opts.replace, seq }).then(
      () => {
        finishLoading()
      },
      err => {
        finishLoading()
        throw err
      },
    )
  }

  async function submit(to: string, options: SubmitOptions = {}): Promise<SubmitResult> {
    if (disposed) {
      return { status: "stale", location: location.get(), actionData: undefined, actionError: null }
    }
    const seq = ++navigationSeq
    navigationState.set("submitting")
    try {
      const payload = buildSubmitPayload(options)
      const outcome = await commit(to, {
        replace: options.replace,
        state: options.state,
        seq,
        submit: payload,
        force: true,
      })
      const status: SubmitResult["status"] =
        outcome.result === "committed" || outcome.result === "noop"
          ? "committed"
          : outcome.result === "blocked"
            ? "blocked"
            : "stale"
      return {
        status,
        location: location.get(),
        actionData: outcome.actionData,
        actionError: outcome.actionError ?? null,
      }
    } finally {
      if (seq === navigationSeq && !disposed && navigationState.get() === "submitting") {
        navigationState.set("idle")
      }
    }
  }

  async function invalidate(): Promise<void> {
    if (disposed) return
    const seq = navigationSeq
    const revalidateId = ++invalidateCounter
    prefetchEpoch++
    prefetchCache.clear()
    prefetchInFlight.clear()
    abortPrefetches()
    const ownsLoading = navigationState.get() === "idle"
    if (ownsLoading) navigationState.set("loading")
    try {
      const to = location.get()
      const chain = matcher.matchAll(to.path)
      if (!chainHasBlockingData(chain)) {
        if (disposed || seq !== navigationSeq || revalidateId !== invalidateCounter) return
        loaderData.set([])
        head.set(evaluateHeadsSync(chain))
        matchedOverride.set(null)
        notFoundFlag.set(false)
        statusFixed.set(null)
        // 无 loader 可重试：保留 errors / actionError / actionData（reset 会先清除）
        return
      }
      const controller = new AbortController()
      activeControllers.add(controller)
      let data: DataPhase
      try {
        const phase = runDataPhase(chain, to, controller.signal)
        data = isPromiseLike(phase) ? await phase : phase
      } finally {
        activeControllers.delete(controller)
      }
      if (disposed || seq !== navigationSeq || revalidateId !== invalidateCounter) return
      if (data.kind === "stale") return
      if (data.kind === "error") {
        reportError(data.error)
        return
      }
      if (data.kind === "redirect") {
        await commit(data.redirect.path, {
          state: data.redirect.state,
          replace: data.redirect.replace ?? true,
          seq,
          skipLeave: true,
          force: true,
        })
        return
      }
      // 保留仍存在的 action 错误（reset 会清除 actionError）；loader 结果里
      // 若同深度为空则把 action 错误补回 errors，避免错误边界在重验证后消失。
      const mergedErrors = [...data.errors]
      const currentActionError = actionError.get()
      if (
        currentActionError !== null &&
        actionErrorIndex >= 0 &&
        actionErrorIndex < mergedErrors.length &&
        mergedErrors[actionErrorIndex] === null
      ) {
        mergedErrors[actionErrorIndex] = currentActionError
      }
      loaderData.set(data.values)
      head.set(data.head)
      matchedOverride.set(data.override)
      notFoundFlag.set(data.notFound)
      statusFixed.set(null)
      errors.set(mergedErrors)
    } finally {
      if (ownsLoading && !disposed && revalidateId === invalidateCounter && seq === navigationSeq) {
        if (navigationState.get() === "loading") navigationState.set("idle")
      }
    }
  }

  async function resetRouteError(index: number): Promise<void> {
    if (disposed) return
    const current = errors.get()
    let changed = false
    const next = current.map((err, i) => {
      if (i >= index && err !== null) {
        changed = true
        return null
      }
      return err
    })
    if (changed) errors.set(next)
    if (actionError.get() !== null && actionErrorIndex >= index) {
      actionError.set(null)
      actionErrorIndex = -1
    }
    await invalidate()
  }

  function prefetch(to: string): Promise<void> {
    if (disposed) return Promise.resolve()
    const loc = resolveLocation(to, undefined, nextKey())
    const key = loc.fullPath
    const existing = prefetchInFlight.get(key)
    if (existing) return existing.promise
    const entry: { promise: Promise<void> } = { promise: Promise.resolve() }
    const epoch = prefetchEpoch
    const task = Promise.resolve()
      .then(async () => {
        if (disposed || epoch !== prefetchEpoch) return
        const chain = matcher.matchAll(loc.path)
        // 没有 loader 的路由链无可预取的数据（函数 head 仍在导航时执行）。
        if (!chain.some(match => match.route.loader !== undefined)) return
        const controller = new AbortController()
        prefetchControllers.add(controller)
        try {
          const phase = runDataPhase(chain, loc, controller.signal)
          const resolved = isPromiseLike(phase) ? await phase : phase
          if (disposed || controller.signal.aborted || epoch !== prefetchEpoch) return
          if (resolved.kind === "stale") return
          if (resolved.kind === "error") {
            reportError(resolved.error)
            return
          }
          if (resolved.kind === "redirect") {
            prefetchCache.set(key, { phase: resolved })
            return
          }
          // 任一 loader 失败：错误已由 classifyLoaderError 报告；丢弃不缓存。
          if (resolved.errors.some(error => error !== null)) return
          prefetchCache.set(key, { phase: resolved })
        } catch (err) {
          if (!disposed) reportError(err)
        } finally {
          prefetchControllers.delete(controller)
        }
      })
      .catch(err => {
        if (!disposed) reportError(err)
      })
      .finally(() => {
        if (prefetchInFlight.get(key) === entry) prefetchInFlight.delete(key)
      })
    entry.promise = task
    prefetchInFlight.set(key, entry)
    return task
  }
  function push(to: string, state?: unknown): void {
    void navigate(to, { state }).catch(err => {
      reportError(err)
    })
  }

  function replace(to: string, state?: unknown): void {
    void navigate(to, { replace: true, state }).catch(err => {
      reportError(err)
    })
  }

  function back(): void {
    if (disposed) return
    history.go(-1)
  }

  function forward(): void {
    if (disposed) return
    history.go(1)
  }

  function go(delta: number): void {
    if (disposed) return
    history.go(delta)
  }

  function beforeEach(guard: RouteGuard): () => void {
    globalBefore.push(guard)
    return () => {
      const idx = globalBefore.indexOf(guard)
      if (idx >= 0) globalBefore.splice(idx, 1)
    }
  }

  function afterEach(hook: (to: RouteLocation, from: RouteLocation | null) => void): () => void {
    globalAfter.push(hook)
    return () => {
      const idx = globalAfter.indexOf(hook)
      if (idx >= 0) globalAfter.splice(idx, 1)
    }
  }

  let disposed = false

  function dispose(): void {
    if (disposed) return
    disposed = true
    // Invalidate every in-flight navigation (guards / loaders / redirects):
    // aborting the loader signal only tells the loader to stop; a promise that
    // resolves anyway must not commit into a disposed router — no history
    // write, no location update, no afterEach hooks.
    navigationSeq++
    abortActiveLoaders()
    prefetchEpoch++
    prefetchCache.clear()
    prefetchInFlight.clear()
    abortPrefetches()
    navigationState.set("idle")
    dataWait.set(false)
    stopObserving()
    detachScrollListener?.()
    if (scrollOwned) releaseManualScrollRestoration()
    // 注入的 history 归调用方所有，router 只释放自己创建的
    if (ownsHistory) history.dispose()
  }

  /**
   * 外部变化统一入口：popstate / hashchange / go(delta) / 共享同一 history
   * 的其他 router 的写入，都通过 history.location 信号进入守卫管线。
   * 自身 push/replace 用 selfWrites 键集合跳过（守卫已在 commit 前跑过）。
   */
  let lastRaw = history.location.get()
  const stopObserving = effect(() => {
    const raw = history.location.get()
    if (raw === lastRaw || disposed) return
    const key = rawKey(raw)
    const previousKey = rawKey(lastRaw)
    const selfWrite = selfWrites.has(key)
    selfWrites.clear()
    lastRaw = raw
    if (selfWrite) {
      pendingCompensationKey = null
      return
    }
    if (pendingCompensationKey !== null) {
      const expected = pendingCompensationKey
      pendingCompensationKey = null
      // 只有“回退到当前 location 所在的条目”才算补偿事件；若用户之后
      // 真实导航到同一路径（location 已不在那里），仍按外部导航处理。
      if (key === expected && location.get().fullPath === key) return
    }
    const seq = ++navigationSeq
    navigationState.set("loading")
    const from = location.get()
    const to = resolveLocation(
      historyPath(raw) + (raw.hash ? "#" + raw.hash : ""),
      raw.state,
      nextKey(),
    )
    // 目标条目离开时存储的滚动位置（manual 模式下浏览器不会自动恢复，
    // 此刻页面仍停在原位置，读取安全）
    const savedPosition = scrollHandler ? history.getEntryScroll() : undefined
    abortActiveLoaders()
    runGuards(to, from)
      .then(async outcome => {
        if (seq !== navigationSeq) return
        if (outcome === false) {
          // 被阻止时回退到上一个历史记录；补偿产生的变化同样跳过
          // （location 从未更新到被阻止的目标，无需再同步）。
          pendingCompensationKey = previousKey
          history.go(-1)
          return
        }
        if (outcome) {
          // Redirects on popstate go through the full commit path so the
          // target re-runs guards and redirect chains stay depth-limited —
          // same semantics as programmatic navigation. Leave guards already
          // passed for this navigation, so the redirect target skips them.
          await commit(outcome.path, {
            state: outcome.state,
            replace: true,
            seq,
            skipLeave: true,
          })
          return
        }
        await applyExternalData(to, from, seq, savedPosition ?? null)
      })
      .catch(err => {
        reportError(err)
      })
      .finally(() => {
        if (seq === navigationSeq && !disposed && navigationState.get() === "loading") {
          navigationState.set("idle")
        }
      })
  })

  /** popstate 等外部变化的数据阶段：守卫通过后先加载数据再同步 location。 */
  async function applyExternalData(
    to: RouteLocation,
    from: RouteLocation | null,
    seq: number,
    savedPosition: ScrollPosition | null,
  ): Promise<void> {
    const chain = matcher.matchAll(to.path)
    if (!chainHasBlockingData(chain)) {
      if (seq !== navigationSeq) return
      loaderData.set([])
      head.set(evaluateHeadsSync(chain))
      matchedOverride.set(null)
      notFoundFlag.set(false)
      statusFixed.set(null)
      errors.set(new Array(chain.length).fill(null))
      actionData.set(undefined)
      actionError.set(null)
      actionErrorIndex = -1
      updateLocation(to.fullPath, to.state, to.key)
      for (const hook of [...globalAfter]) hook(to, from)
      void applyScroll(to, from, savedPosition, seq)
      applyHashScroll(to, seq)
      return
    }
    abortActiveLoaders()
    const controller = new AbortController()
    activeControllers.add(controller)
    const phase = runDataPhase(chain, to, controller.signal)
    const resolved = isPromiseLike(phase) ? await phase : phase
    activeControllers.delete(controller)
    if (seq !== navigationSeq || resolved.kind === "stale") return
    if (resolved.kind === "error") {
      reportError(resolved.error)
      return
    }
    if (resolved.kind === "redirect") {
      await commit(resolved.redirect.path, {
        state: resolved.redirect.state,
        replace: resolved.redirect.replace ?? true,
        seq,
        skipLeave: true,
        force: true,
      })
      return
    }
    loaderData.set(resolved.values)
    head.set(resolved.head)
    matchedOverride.set(resolved.override)
    notFoundFlag.set(resolved.notFound)
    statusFixed.set(null)
    errors.set(resolved.errors)
    actionData.set(undefined)
    actionError.set(null)
    actionErrorIndex = -1
    updateLocation(to.fullPath, to.state, to.key)
    for (const hook of [...globalAfter]) hook(to, from)
    void applyScroll(to, from, savedPosition, seq)
    applyHashScroll(to, seq)
  }
  let ready!: Promise<RouterReadyResult>
  const router: Router = {
    mode,
    base,
    location,
    path,
    params,
    query,
    matched,
    currentRoute,
    loaderData,
    actionData,
    actionError,
    errors,
    navigation,
    head,
    status,
    notFound,
    get ready() {
      return ready
    },
    navigate,
    submit,
    invalidate,
    prefetch,
    push,
    replace,
    back,
    forward,
    go,
    dispose,
    beforeEach,
    afterEach,
  }

  setRouterDataWait(router, dataWait)
  setRouterErrorReset(router, resetRouteError)

  const readyResult = (): RouterReadyResult => ({
    ...location.get(),
    status: status.get(),
    head: head.get(),
    notFound: notFound.get(),
  })

  // 服务端序列化的初始数据（显式传入或自动扫描 #kiko-router-data）。
  const hydrationInput =
    options.hydrationData !== undefined
      ? parseHydrationData(options.hydrationData)
      : readHydrationScript()
  const hydrated = adoptHydration(hydrationInput)

  if (hydrated) {
    dataWait.set(false)
    ready = Promise.resolve(readyResult())
  } else {
    // 初始路由自身带 loader / 函数 head 时，Outlet 等到数据落定再渲染组件，
    // 使组件首次执行时数据已就绪（组件函数只执行一次）。
    dataWait.set(chainHasBlockingData(matcher.matchAll(initialLocation.path)))
    navigationState.set("loading")
    // 受保护内容。`ready` 让服务端能在渲染前 await 这次管线——否则重定向页
    // 会按重定向前的内容输出。初始管线与编程式导航共用 commit 递归：重定向
    // 目标会重新跑守卫（含 beforeEnter / 链式重定向与 MAX_REDIRECT_DEPTH），
    // 而不是只跑一次就 replace。若守卫返回前用户已发起导航，则放弃本次结果，
    // 避免覆盖更新的导航意图。
    const initialSeq = ++navigationSeq
    ready = commit(initialLocation.fullPath, {
      replace: true,
      state: initialRaw.state,
      seq: initialSeq,
      initial: true,
    })
      .then(outcome => {
        if (!disposed && initialSeq === navigationSeq && outcome.result === "committed") {
          // 刷新/重开：恢复该条目上次离开时的滚动位置（scrollRestoration 已是 manual）
          void applyScroll(location.get(), null, history.getEntryScroll() ?? null, initialSeq)
        }
        return readyResult()
      })
      .catch(err => {
        reportError(err)
        return readyResult()
      })
      .finally(() => {
        dataWait.set(false)
        if (initialSeq === navigationSeq && !disposed && navigationState.get() === "loading") {
          navigationState.set("idle")
        }
      })
  }

  return router
}

/**
 * 辅助函数：将匹配到的路由转换为组件 props。
 * params / query / location 是响应式快照（访问时读取信号），同一路由身份下
 * 组件实例复用、props 无需重建即可拿到最新值；`props.params.id` 这类直接
 * 字段访问在非响应式上下文里仍取当前值。
 */
export function getRouteProps(router: Router): RouteComponentProps {
  return {
    params: toReactive(router.params),
    query: toReactive(router.query),
    location: toReactive(router.location),
    router,
  }
}

/**
 * 错误组件 props：error / params / query / location 都是响应式快照（错误更新时
 * 绑定原地刷新，错误组件函数只执行一次）；reset 清除本层及更深错误并重跑 loader。
 */
export function getRouteErrorProps(
  router: Router,
  index: number,
  route: RouteRecord,
): RouteErrorContext {
  const resetError = getRouterErrorReset(router)
  return {
    error: toReactive(new Signal.Computed(() => router.errors.get()[index] ?? null)),
    route,
    params: toReactive(router.params),
    query: toReactive(router.query),
    location: toReactive(router.location),
    router,
    reset: () => (resetError ? resetError(index) : router.invalidate()),
  }
}
