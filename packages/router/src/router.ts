import { Signal } from "signal-polyfill"
import { createSignal, effect } from "@kikojs/signal"
import { createHashHistory, createMemoryHistory, createPathHistory } from "./history"
import { createMatcher } from "./matcher"
import { toReactive } from "./reactive"
import type {
  EntryScroll,
  HistoryAdapter,
  HistoryLocation,
  NavigateOptions,
  RedirectDescriptor,
  RouteComponentProps,
  RouteGuard,
  RouteLocation,
  RouteMode,
  RouteParams,
  RouteQuery,
  Router,
  RouterOptions,
  ScrollPosition,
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

  const matched = new Signal.Computed(() => {
    return matcher.matchAll(path.get())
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

  function updateLocation(pathname: string, state: unknown, key: string): void {
    const loc = resolveLocation(pathname, state, key)
    location.set(loc)
    // State.set 对相同值不通知：query/hash 变化时 path 信号保持静默
    if (loc.path !== path.get()) path.set(loc.path)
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

  async function commit(
    target: string,
    opts: NavigateOptions,
    redirectDepth = 0,
    seq = ++navigationSeq,
    initial = false,
    skipLeave = false,
  ): Promise<CommitResult> {
    if (seq !== navigationSeq) return "stale"
    if (redirectDepth > MAX_REDIRECT_DEPTH) {
      throw new Error(`Too many redirects when navigating to ${target}`)
    }
    const state = opts.state
    // 初始管线没有“离开的旧路由”：beforeLeave 不参与首屏守卫。
    const from = initial ? null : location.get()
    const to = resolveLocation(target, state, nextKey())
    // Avoid duplicate history entries for the same URL (unless explicitly
    // replacing). Query-only and hash-only changes still navigate because
    // fullPath differs.
    if (!opts.replace && from && to.fullPath === from.fullPath && to.state === from.state) {
      return "noop"
    }
    const guardOutcome = await runGuards(to, from, skipLeave)
    if (seq !== navigationSeq) return "stale"
    if (guardOutcome === false) {
      // 被守卫阻止，不执行导航
      return "blocked"
    }
    if (guardOutcome) {
      // 重定向时递归处理，避免无限循环由调用方控制
      return commit(
        guardOutcome.path,
        { state: guardOutcome.state, replace: guardOutcome.replace ?? true },
        redirectDepth + 1,
        seq,
        initial,
        // 离开守卫已经为本次导航放行：重定向目标不再重复执行 beforeLeave。
        true,
      )
    }

    if (seq !== navigationSeq) return "stale"
    // 初始管线在没有发生重定向时不需要写 history：location 本来就来自
    // 当前条目，写回会覆盖初始加载期间（守卫 await 期间）已经发生的
    // popstate / 外部导航，并被自写入识别静默吞掉。
    if (!initial || redirectDepth > 0) {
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
    updateLocation(target, state, to.key)
    // 初始管线不是一次“导航完成”：不触发全局 afterEach（沿用既有语义），
    // 滚动目标由 ready 用条目保存的位置应用（见下方 applyScroll 调用）。
    if (!initial) {
      for (const hook of [...globalAfter]) {
        hook(to, from)
      }
      void applyScroll(to, from, null, seq)
    }
    return "committed"
  }

  function navigate(to: string | number, opts: NavigateOptions = {}): Promise<void> {
    if (typeof to === "number") {
      history.go(to)
      return Promise.resolve()
    }
    const seq = ++navigationSeq
    return commit(to, opts, 0, seq).then(() => {})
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
    history.go(-1)
  }

  function forward(): void {
    history.go(1)
  }

  function go(delta: number): void {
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
    const from = location.get()
    const to = resolveLocation(
      historyPath(raw) + (raw.hash ? "#" + raw.hash : ""),
      raw.state,
      nextKey(),
    )
    // 目标条目离开时存储的滚动位置（manual 模式下浏览器不会自动恢复，
    // 此刻页面仍停在原位置，读取安全）
    const savedPosition = scrollHandler ? history.getEntryScroll() : undefined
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
          await commit(outcome.path, { state: outcome.state, replace: true }, 0, seq, false, true)
          return
        }
        updateLocation(to.fullPath, to.state, to.key)
        for (const hook of [...globalAfter]) {
          hook(to, from)
        }
        void applyScroll(to, from, savedPosition ?? null, seq)
      })
      .catch(err => {
        reportError(err)
      })
  })

  let ready!: Promise<RouteLocation>
  const router: Router = {
    mode,
    base,
    location,
    path,
    params,
    query,
    matched,
    currentRoute,
    get ready() {
      return ready
    },
    navigate,
    push,
    replace,
    back,
    forward,
    go,
    dispose,
    beforeEach,
    afterEach,
  }

  // 受保护内容。`ready` 让服务端能在渲染前 await 这次管线——否则重定向页
  // 会按重定向前的内容输出。初始管线与编程式导航共用 commit 递归：重定向
  // 目标会重新跑守卫（含 beforeEnter / 链式重定向与 MAX_REDIRECT_DEPTH），
  // 而不是只跑一次就 replace。若守卫返回前用户已发起导航，则放弃本次结果，
  // 避免覆盖更新的导航意图。
  const initialSeq = ++navigationSeq
  ready = commit(
    initialLocation.fullPath,
    { replace: true, state: initialRaw.state },
    0,
    initialSeq,
    true,
  )
    .then(status => {
      if (disposed || initialSeq !== navigationSeq) return location.get()
      // 刷新/重开：恢复该条目上次离开时的滚动位置（scrollRestoration 已是 manual）
      if (status === "committed") {
        void applyScroll(location.get(), null, history.getEntryScroll() ?? null, initialSeq)
      }
      return location.get()
    })
    .catch(err => {
      reportError(err)
      return location.get()
    })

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
