/** @jsxImportSource @kikojs/dom */
import { computed, createWatcher, effect, untrack } from "@kikojs/signal"
import { getSSRRuntime, isHydrating, isLazy, jsx, realize } from "@kikojs/dom"
import {
  createHydrateAnchor,
  hydrateFragment,
  hydratePendingElement,
  hydratePendingGroup,
  hydrateValue,
  onHydrateCleanup,
} from "@kikojs/dom/hydrate"
import {
  cleanupWatchers,
  runWithOwner,
  swapBranch,
  swapNodes,
  toNodes,
  trackCleanup,
} from "@kikojs/dom/jsx-runtime"
import {
  bindRouter,
  clearActiveRouter,
  currentFrame,
  currentRouter,
  popFrame,
  pushFrame,
  releaseRouter,
  retainRouter,
  setActiveRouter,
  withFrame,
} from "./context"
import { getRouteErrorProps, getRouteProps } from "./router"
import { getRouterDataWait } from "./data-state"
import { installRouterHead } from "./head"
import type {
  KeepAlive,
  NavPath,
  RouteComponentProps,
  RouteErrorComponent,
  RouteErrorContext,
  RouteMatch,
  RouteRecord,
  Router,
} from "./types"

interface RouterProps {
  router: Router
  children?: unknown
}

export function Router(props: RouterProps): Node {
  const router = props.router
  if (getSSRRuntime()) {
    // SSR 字符串模式：无 DOM、无 effect。压帧让直接 children 里的
    // <Outlet/> / <Link/> / hooks 能拿到 router 与 base；帧只覆盖同步物化
    // 窗口（不 await），因此不会与 ssr-stream 的异步 chunkify 跨请求串扰。
    // 服务端异步组件仍走 withSSRRouter 的 AsyncLocalStorage 请求作用域。
    return withFrame({ router, depth: 0 }, () =>
      realizeSSRChildren(resolveChildren(props.children)),
    ) as unknown as Node
  }

  if (isHydrating()) {
    // 水合：SSR 输出就是 children 的序列化结果（Router 不产生包装标记），
    // 按标准协议采纳。children 组件在 hydrateFragment 的同步 walk 里执行，
    // 创建时刻从渲染帧捕获 router；信号兜底覆盖帧外的早创建组件。清理挂
    // 水合根：路由内容会被 Outlet 的分支交换移出初始位置，挂在子树节点上
    // 的 cleanup 会随交换丢失。
    setActiveRouter(router)
    retainRouter(router)
    const stopHead = installRouterHead(router)
    onHydrateCleanup(() => {
      stopHead()
      clearActiveRouter(router)
      if (releaseRouter(router)) router.dispose()
    })
    return withFrame({ router, depth: 0 }, () =>
      hydrateFragment(resolveChildren(props.children)),
    ) as unknown as Node
  }
  // 渲染帧 + activeRouter 信号：帧覆盖 children 的同步 walk（布局组件体内
  // 创建的组件精确捕获帧内 router）；作为 JSX children 早创建的组件由信号
  // 在挂载后补跑并一次性绑定。卸载出栈恢复上一个活动 router。
  setActiveRouter(router)
  retainRouter(router)
  const container = document.createDocumentFragment()
  pushFrame({ router, depth: 0 })
  try {
    const nodes = toNodes(resolveChildren(props.children) ?? [])
    for (const node of nodes) {
      container.appendChild(node)
    }
  } finally {
    popFrame()
  }
  // 清理挂到随子树移动的 marker 上，而不是 container fragment——render() /
  // swapNodes 会把 fragment 抽干，空 fragment 脱离 DOM 后 cleanupWatchers
  // 永远够不到它。放末尾：children 顺序不变（既有测试依赖 firstChild）。
  const marker = document.createComment("router")
  container.appendChild(marker)
  const stopHead = installRouterHead(router)
  trackCleanup(marker, () => {
    stopHead()
    clearActiveRouter(router)
    if (releaseRouter(router)) router.dispose()
  })

  return container
}

/**
 * children thunk 协议（兼容形态）：惰性物化后词法 children 已在 Router 帧内
 * 求值、精确绑定内层；thunk 形态（`() => node`）保留兼容——且 lazy/async
 * 组件在帧外微任务执行时仍依赖信号兜底（bindRouter 一次性绑定）。与
 * @kikojs/dom 渲染函数的 thunk 惯例一致。
 */
function resolveChildren(children: unknown): unknown {
  return typeof children === "function" ? (children as () => unknown)() : children
}

/**
 * SSR 下组件 JSX 是 KikoLazy 占位、在消费点才物化；Router 的 children 在
 * Router 体返回后才被消费，若此时才物化就脱离了 Router 的渲染帧。在帧内
 * 递归物化 children，保证子组件/Outlet/Link/hooks 创建时能解析到本 router。
 * 数组逐项处理（不把信号当普通值解包，保留 SSR 信号快照标记）。
 */
function realizeSSRChildren(value: unknown): unknown {
  if (isLazy(value)) return realizeSSRChildren(realize(value))
  if (Array.isArray(value)) return value.map(item => realizeSSRChildren(item))
  return value
}

interface LinkProps {
  to: NavPath
  replace?: boolean
  state?: unknown
  children?: unknown
  class?: string
  activeClass?: string
  exact?: boolean
  [key: string]: unknown
}

/** 分段感知的路径匹配：/user 不匹配 /users；/ 匹配所有路径（非 exact 时）。 */
export function isActivePath(path: string, to: string, exact: boolean): boolean {
  if (exact) return path === to
  if (to === "/") return path.startsWith("/")
  const prefix = to.endsWith("/") ? to : to + "/"
  return path === to || path.startsWith(prefix)
}

/** Build an href that works with the active router mode/base for middle-click,
 *  new-tab, and copy-link. Absolute URLs pass through unchanged. */
function resolveHref(router: Router | null, to: string): string {
  if (isExternalTarget(to)) return to
  if (!router) return to
  const normalized = to.startsWith("/") ? to : "/" + to
  if (router.mode === "hash") return "#" + normalized
  return router.base + normalized
}

/** 是否应交给浏览器原生处理：带 scheme 的绝对 URL 或协议相对 URL（//）。 */
function isExternalTarget(to: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(to) || to.startsWith("//")
}

function isAnchorElement(node: EventTarget | null): node is HTMLAnchorElement {
  return (
    node !== null &&
    typeof (node as Element).getAttribute === "function" &&
    (node as Element).tagName === "A"
  )
}

/**
 * Resolve the anchor that owns this click. Delegated dispatch shadows
 * `event.currentTarget` to the handler-owning element; if a dispatcher leaves
 * it as the mount root (older/foreign implementation), fall back to the
 * closest anchor from `event.target` so nested markup still works.
 */
function resolveLinkAnchor(event: MouseEvent): HTMLAnchorElement | null {
  if (isAnchorElement(event.currentTarget)) return event.currentTarget
  let node = event.target as (Element & { parentElement?: Element | null }) | null
  if (node !== null && typeof node.closest !== "function") node = node.parentElement ?? null
  if (node !== null && typeof node.closest === "function") {
    const anchor = node.closest("a")
    if (anchor) return anchor as HTMLAnchorElement
  }
  return null
}

/**
 * Router-aware anchor. Plain clicks navigate through the router; clicks that
 * belong to the browser (modified clicks, external URLs, `target`, `download`,
 * `rel="external"`) are left alone. A user `onClick` runs first and can cancel
 * navigation with `preventDefault()`.
 */
export function Link(props: LinkProps): Node {
  // 一次性绑定槽位：创建时刻先试帧/ALS/信号；作为 Router 的 JSX children
  // 早创建时为 null，effect/点击时补绑——首个非空 router 永久生效。
  const slot = { router: currentRouter() }
  const resolve = (): Router | null => bindRouter(slot)
  if (getSSRRuntime()) {
    // SSR：只输出静态 <a href>。activeClass 高亮与点击导航依赖 DOM/effect，
    // 无法序列化，由水合后的客户端分支接管。onClick 由 ssrJsx 丢弃，无需取出。
    const { to, replace: _r, state: _s, activeClass: _ac, exact: _ex, children, ...rest } = props
    return jsx("a", {
      ...rest,
      href: resolveHref(resolve(), to),
      children,
    })
  }
  const { to, replace, state, activeClass, exact, children, onClick: userOnClick, ...rest } = props
  const userClickHandler = userOnClick as ((e: MouseEvent) => void) | undefined

  const onClick = (e: MouseEvent): void => {
    // Preserve user-supplied onClick: call it first and respect preventDefault.
    userClickHandler?.(e)
    if (e.defaultPrevented) return
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return
    // 外部目标 / 下载 / 显式新窗口链接交给浏览器原生行为，不拦截。
    if (isExternalTarget(to)) return
    const anchor = resolveLinkAnchor(e)
    const target = anchor?.getAttribute("target") ?? null
    if (target && target !== "_self") return
    if (anchor?.hasAttribute("download")) return
    const rel = anchor?.getAttribute("rel") ?? null
    // HTML rel tokens are ASCII case-insensitive (`external`, `External`).
    if (rel && rel.toLowerCase().split(/\s+/).includes("external")) return
    e.preventDefault()
    // 点击时惰性补绑（JSX children 先于 Router 体创建，槽位此刻可能仍空）
    const router = resolve()
    if (router) {
      void router.navigate(to, { replace, state }).catch(err => {
        reportError(err)
      })
    } else {
      window.location.href = to
    }
  }

  if (isHydrating()) {
    // 水合：SSR 已输出 <a href>。采纳现有元素并重放 props（onClick 委托等），
    // 采纳后补上响应式部分：href 按 mode/base 修正 + activeClass 高亮。
    // children 交由标准游标采纳。
    return hydratePendingElement("a", { ...rest, onClick, children }, el => {
      const stop = attachLinkEffects(el as HTMLAnchorElement, to, activeClass, exact, resolve)
      trackCleanup(el, stop)
    })
  }

  // children 走 jsx 工厂：dom 的 appendChild 会给信号子节点建 marker+watcher，
  // 语言等信号变化时精准更新。手动 toNodes(children) 不认信号，会 String() 成
  // "[object Object]"（`t()` 返回 computed 时，导航后链接文本损坏）。
  const anchor = jsx("a", {
    ...rest,
    href: resolveHref(resolve(), to),
    onClick,
    children,
  })

  const stop = attachLinkEffects(anchor as HTMLAnchorElement, to, activeClass, exact, resolve)
  // effect 的 watcher 不挂在 anchor 上，不 track 会在 Router 卸载后泄漏
  trackCleanup(anchor, stop)

  return anchor
}
/** href 修正 + activeClass 高亮的响应式绑定（客户端与水合共用）。
 *  resolve 为一次性绑定读取：effect 首个非空 router 永久生效，此后只订阅
 *  path 变化，不会被其后挂载的其他 Router 串扰。 */
function attachLinkEffects(
  anchorEl: HTMLAnchorElement,
  to: string,
  activeClass: string | undefined,
  exact: boolean | undefined,
  resolve: () => Router | null,
): () => void {
  const el = anchorEl as HTMLElement
  return effect(() => {
    const router = resolve()
    anchorEl.setAttribute("href", resolveHref(router, to))
    if (!activeClass || !router) return
    const match = isActivePath(router.path.get(), to, exact ?? false)
    // classList tokens must not contain whitespace — split once, use for both
    // add and remove ("nav active" would throw in classList.add as-is).
    const classes = activeClass.split(" ").filter(c => c !== "")
    if (match) {
      for (const c of classes) el.classList.add(c)
    } else {
      for (const c of classes) el.classList.remove(c)
    }
  })
}

interface OutletProps {
  router?: Router
  /** 离屏保留开关/配置；显式 false 可关闭路由表里的 keepAlive */
  keepAlive?: KeepAlive
  /**
   * 自定义实例键。默认只按路由身份（route.path）缓存——params/query 都是
   * 组件内部通过 hook 响应式消费的数据，变化不重建组件。若想按参数/URL
   * 区分实例（如不同 id 各自独立表单状态），返回一个稳定值即可。
   */
  keyBy?: (entry: RouteMatch, router: Router) => unknown
}

const DEFAULT_KEEP_ALIVE_MAX = 10

interface ResolvedKeepAlive {
  max: number
}

/**
 * 该层级是否启用离屏保留：
 * - Outlet 的 keepAlive prop 优先（显式 false 关闭）
 * - 否则看当前层级及后代路由的 route.keepAlive——后代要保留，祖先必须
 *   连带保留，否则整个分支被父级清理后子级缓存毫无意义。
 */
function resolveKeepAlive(
  matched: RouteMatch[],
  depth: number,
  prop: KeepAlive | undefined,
): ResolvedKeepAlive | null {
  if (prop === false) return null
  if (prop === true) return { max: DEFAULT_KEEP_ALIVE_MAX }
  if (prop !== undefined && prop !== null && typeof prop === "object") {
    const max = prop.max
    return max !== undefined && max > 0 ? { max } : null
  }
  for (let i = depth; i < matched.length; i++) {
    const ka = matched[i]?.route.keepAlive
    if (ka === true) return { max: DEFAULT_KEEP_ALIVE_MAX }
    if (ka !== undefined && ka !== null && typeof ka === "object") {
      const max = ka.max
      return max !== undefined && max > 0 ? { max } : null
    }
  }
  return null
}

interface OutletSnapshot {
  router: Router | null
  component: NonNullable<RouteRecord["component"]> | RouteErrorComponent | null
  /** true 表示当前渲染的是 errorComponent（对应匹配深度存在错误） */
  error: boolean
  /** 当前渲染分支对应的匹配深度下标 */
  index: number
  /** 当前渲染分支的路由记录（错误组件上下文用） */
  route: RouteRecord | null
  key: string | null
  keep: ResolvedKeepAlive | null
  /** 渲染该组件时应压入的帧深度（跳过无 component 的布局层级后 +1） */
  frameDepth: number
}

/**
 * 找到从 `depth` 起第一个可渲染的匹配项：该深度存在错误且路由定义了
 * `errorComponent` 时优先渲染错误组件；否则沿用组件渲染（无 component 的
 * 布局路由直接透传，由下一层 Outlet 渲染子路由组件）。
 */
function findRenderable(
  matched: RouteMatch[],
  depth: number,
  errors?: readonly (unknown | null)[],
): { entry: RouteMatch; index: number; mode: "route" | "error" } | null {
  for (let i = depth; i < matched.length; i++) {
    const entry = matched[i]!
    const error = errors?.[i] ?? null
    if (error !== null && entry.route.errorComponent) {
      return { entry, index: i, mode: "error" }
    }
    if (entry.route.component) return { entry, index: i, mode: "route" }
  }
  return null
}

export function Outlet(props: OutletProps): Node {
  if (getSSRRuntime()) {
    // SSR 字符串模式：无 DOM/watcher/effect，静态输出当前深度匹配的路由
    // 组件。router 取 props.router ?? 渲染帧 ?? 请求作用域（ALS）；都拿不到
    // 时输出空（与客户端"无 router 渲染空"语义一致）。
    const staticRouter = props.router ?? currentRouter()
    const depth = currentFrame()?.depth ?? 0
    // SSR 边界：无 router / 无匹配组件时输出空（客户端同语义）；类型层面
    // Node 在 SSR 下实际为序列化字符串，空即空串。
    if (!staticRouter) return null as unknown as Node
    if (getRouterDataWait(staticRouter)?.get()) return null as unknown as Node
    const found = findRenderable(staticRouter.matched.get(), depth, staticRouter.errors.get())
    if (!found) return null as unknown as Node
    pushFrame({ router: staticRouter, depth: found.index + 1 })
    try {
      if (found.mode === "error") {
        const errorComponent = found.entry.route.errorComponent
        if (!errorComponent) return null as unknown as Node
        return errorComponent(
          getRouteErrorProps(staticRouter, found.index, found.entry.route),
        ) as unknown as Node
      }
      const component = found.entry.route.component
      if (!component) return null as unknown as Node
      return component(getRouteProps(staticRouter)) as unknown as Node
    } finally {
      popFrame()
    }
  }
  // 一次性绑定槽位：嵌套 Outlet 创建于父帧内精确捕获；作为 Router 的 JSX
  // children 早创建的根 Outlet 为 null，快照响应式补绑（首个非空生效）。
  const slot = { router: props.router ?? currentRouter() }
  const resolve = (): Router | null => bindRouter(slot)
  const depth = currentFrame()?.depth ?? 0

  if (isHydrating()) {
    // 水合：SSR 输出就是匹配路由组件的渲染结果（Outlet 不产生包装标记），
    // 无现成锚点。Router 的水合帧覆盖本 walk：创建时刻已捕获 router，
    return hydratePendingGroup(() => {
      const router = resolve()
      if (!router) return []
      const found = findRenderable(router.matched.get(), depth, router.errors.get())
      if (!found) return []
      let adopted: Node[]
      let ownerDispose: (() => void) | null = null
      pushFrame({ router, depth: found.index + 1 })
      try {
        // 路由组件体（或错误组件）建立 owner（水合期同样）：返回 null/空内容时
        // 没有节点可挂，owner 由 Outlet 循环按分支持有。
        const result = runWithOwner(() =>
          hydrateValue(
            found.mode === "error"
              ? (found.entry.route.errorComponent as RouteErrorComponent)(
                  getRouteErrorProps(router, found.index, found.entry.route),
                )
              : (found.entry.route.component as NonNullable<RouteRecord["component"]>)(
                  getRouteProps(router),
                ),
          ),
        )
        adopted = result.value
        ownerDispose = result.dispose
      } finally {
        popFrame()
      }
      // 首屏路由可能返回 null / 空数组（modal 路由、数据未就绪的占位等）。
      // 没有可接管的内容时也必须留下锚点并建立循环，否则后续导航永远没有
      // 插入目标，Outlet 会静默失效。
      const first = adopted[0]
      let marker: Comment | null = null
      if (first?.parentNode) {
        marker = document.createComment("outlet")
        first.parentNode.insertBefore(marker, first)
      } else if (adopted.length === 0) {
        marker = createHydrateAnchor("outlet")
      }
      if (!marker) {
        // 没有可托管的锚点（采纳出的节点尚未接入文档）：Outlet 循环不会
        // 建立，owner 改挂到组件输出节点；没有节点时立即释放。
        if (adopted[0] && ownerDispose) trackCleanup(adopted[0], ownerDispose)
        else ownerDispose?.()
        return adopted
      }
      attachOutletLoop(marker, props, resolve, depth, adopted, ownerDispose)
      return adopted.length > 0 ? adopted : [marker]
    })
  }

  const marker = document.createComment("outlet")
  const parent = document.createDocumentFragment()
  parent.appendChild(marker)
  attachOutletLoop(marker, props, resolve, depth, null)
  return parent
}

/**
 * Outlet 的响应式交换循环（客户端与水合共用）。`preset` 非空表示水合：
 * 初始分支已在 DOM（刚采纳），只补登记 + 挂 watcher，不重渲染组件。
 */
function attachOutletLoop(
  marker: Comment,
  props: OutletProps,
  resolve: () => Router | null,
  depth: number,
  preset: Node[] | null,
  presetOwnerDispose: (() => void) | null = null,
): void {
  let currentNodes: Node[] = []
  let currentKey: string | null = null
  let currentKeep: ResolvedKeepAlive | null = null
  let disposed = false

  // 离屏子树缓存：key -> 已渲染节点。条目都保留 watcher/cleanup，
  // 换入换出只是 detach/reinsert，不重跑 component、不丢状态。
  const cache = new Map<string, Node[]>()
  // 路由组件的 owner 释放函数。组件返回 null/空数组时没有可挂载的节点，
  // 必须按分支单独持有；有节点输出的分支也由这里统一释放，避免与
  // cleanupWatchers 抢同一个生命周期（keepAlive 缓存的节点不在 DOM 中）。
  const cacheOwners = new Map<string, () => void>()
  let currentOwnerDispose: (() => void) | null = null

  // 快照只依赖一次性绑定的 router + matched（path 信号驱动）：绑定为 null
  // 时读取 currentRouter（帧/ALS/信号）建立依赖，Router 挂载后补绑重算；
  // query/hash 变化不会让它重算，自然也不会触发渲染函数。
  const snapshot = computed<OutletSnapshot>(() => {
    const router = resolve()
    if (!router)
      return {
        router: null,
        component: null,
        error: false,
        index: 0,
        route: null,
        key: null,
        keep: null,
        frameDepth: depth + 1,
      }
    if (getRouterDataWait(router)?.get()) {
      return {
        router,
        component: null,
        error: false,
        index: 0,
        route: null,
        key: null,
        keep: null,
        frameDepth: depth + 1,
      }
    }
    const matched = router.matched.get()
    const found = findRenderable(matched, depth, router.errors.get())
    const entry = found?.entry
    const route = entry?.route
    const isError = found?.mode === "error"
    const component = isError ? (route?.errorComponent ?? null) : (route?.component ?? null)
    const keep = resolveKeepAlive(matched, depth, props.keepAlive)
    if (!found || !entry || !component || !route) {
      return {
        router,
        component: null,
        error: false,
        index: 0,
        route: null,
        key: null,
        keep,
        frameDepth: depth + 1,
      }
    }
    // 稳定键：默认只有路由身份（route.path）。params/query 都是“数据”，
    // query/hash/参数变化都不重建组件——页面通过 useParams/useQuery 等
    // hook 响应式消费；需要按参数区分实例时用 Outlet 的 keyBy。错误分支
    // 用独立后缀：错误出现/清除时与正常组件分支互换，错误更新本身走
    // 响应式 error 快照不重建错误组件。
    const baseKey = props.keyBy ? String(props.keyBy(entry, router)) : entry.route.path
    const key = isError ? `${baseKey}::error` : baseKey
    return {
      router,
      component,
      error: isError,
      index: found.index,
      route,
      key,
      keep,
      frameDepth: found.index + 1,
    }
  })

  const evict = (max: number): void => {
    while (cache.size > max) {
      const oldestKey = cache.keys().next().value
      if (oldestKey === undefined) break
      const nodes = cache.get(oldestKey)
      cache.delete(oldestKey)
      if (nodes && nodes !== currentNodes) {
        for (const n of nodes) if (n.parentNode === null) cleanupWatchers(n)
      }
      // 当前可见分支即便被挤出缓存也不释放（它不是离屏淘汰）；其余分支
      // 释放路由组件的 owner（effect / resource / onCleanup）。
      const owner = cacheOwners.get(oldestKey)
      if (owner && oldestKey !== currentKey) {
        cacheOwners.delete(oldestKey)
        owner()
      }
    }
  }

  // 渲染在 watcher 回调（微任务）里执行，而不是包在 effect 的 cleanup scope
  // 中——route component 内部创建的 effect 才能活过导航，由离屏缓存接管，
  // 与 kiko「组件函数只跑一次、状态挂在节点上」的核心模型一致。
  const render = (): void => {
    const snap = snapshot.get()

    // 路由身份变化：把当前分支换出去。保留模式只 detach、不清理；
    // 非保留模式完整清理（旧行为，状态随导航丢弃）。
    if (currentKey !== null && currentKey !== snap.key) {
      const oldKey = currentKey
      const oldNodes = currentNodes
      const oldKeep = currentKeep
      const oldOwner = currentOwnerDispose
      // 先清空“当前可见”标记再缓存/淘汰：否则 evict 会把刚切走的分支当成
      // 可见分支跳过，其 owner 与节点清理都不会执行（泄漏）。
      currentKey = null
      currentKeep = null
      currentOwnerDispose = null
      if (oldKeep && oldKey !== null) {
        cache.set(oldKey, oldNodes)
        if (oldOwner) cacheOwners.set(oldKey, oldOwner)
        currentNodes = swapBranch(marker, oldNodes, [], true)
        evict(oldKeep.max)
      } else {
        cacheOwners.delete(oldKey)
        oldOwner?.()
        currentNodes = swapNodes(marker, oldNodes, [])
      }
    }

    const router = snap.router
    if (!router || !snap.component || snap.key === null) return

    // 同 key 已在屏幕上：什么都不用做（query/hash 导航也走不到这里，
    // 但保留这一道防线避免无谓的 detach/reattach 丢焦点）。
    if (currentKey === snap.key) return

    const cached = cache.get(snap.key)
    if (cached) {
      cache.delete(snap.key)
      cache.set(snap.key, cached) // 移到 MRU
      const cachedOwnerDispose = cacheOwners.get(snap.key)
      cacheOwners.delete(snap.key)
      currentOwnerDispose = cachedOwnerDispose ?? null
      currentNodes = swapBranch(marker, currentNodes, cached, false)
      currentKey = snap.key
      currentKeep = snap.keep
      return
    }

    const next: Node[] = []
    let nextOwnerDispose: (() => void) | null = null
    const component = snap.component
    const isError = snap.error
    const errorRoute = snap.route
    try {
      // untrack：props 快照一次性读取，不让 Outlet 订阅 params/query/location
      const routeProps = isError
        ? getRouteErrorProps(router, snap.index, errorRoute as RouteRecord)
        : untrack(() => getRouteProps(router))
      pushFrame({ router, depth: snap.frameDepth })
      try {
        // 路由组件体（或错误组件）建立 owner：组件内 effect/createResource/
        // onCleanup 在路由切走（或 keepAlive 淘汰 / Outlet 卸载）时随分支一起释放。
        // toNodes 也在 owner 内执行：返回的嵌套组件（惰性占位）物化时能
        // 挂到同一 owner，组件返回 null/空的子组件也不会遗漏释放。
        const { value: nodes, dispose: disposeOwner } = runWithOwner(() => {
          const node = isError
            ? (component as RouteErrorComponent)(routeProps as RouteErrorContext)
            : (component as NonNullable<RouteRecord["component"]>)(
                routeProps as RouteComponentProps,
              )
          if (
            node !== null &&
            (typeof node === "object" || typeof node === "function") &&
            typeof (node as unknown as { then?: unknown }).then === "function"
          ) {
            throw new Error(
              `[kiko router] async route component for "${snap.key}" returned a Promise — ` +
                `wrap it in <Suspend> or make it synchronous`,
            )
          }
          // HMR 包装（`@kikojs/hmr` 的 `ref`）让组件返回 KikoLazy 占位，
          // 组件函数也可能产出数组/片段；直接 push 会把非 Node 交给 swapNodes，
          // 换出旧分支后插入失败 → 导航后整页空白。统一走 toNodes 解包。
          return toNodes(node)
        })
        nextOwnerDispose = disposeOwner
        next.push(...nodes)
      } finally {
        popFrame()
      }
    } catch (err) {
      nextOwnerDispose?.()
      nextOwnerDispose = null
      // 带上路由 path：裸 reportError 在多路由应用里无法定位是哪个组件挂的。
      // 原错误挂 cause 保留堆栈，页面仍以空文本占位避免整树崩坏。
      const wrapped = new Error(`[kiko router] component for route "${snap.key}" failed to render`)
      ;(wrapped as { cause?: unknown }).cause = err
      reportError(wrapped)
      next.push(document.createTextNode(""))
    }
    currentNodes = swapNodes(marker, currentNodes, next)
    currentKey = snap.key
    currentKeep = snap.keep
    currentOwnerDispose = nextOwnerDispose
    if (snap.keep) {
      cache.set(snap.key, next)
      if (nextOwnerDispose) cacheOwners.set(snap.key, nextOwnerDispose)
      evict(snap.keep.max)
    }
  }

  const watcher = createWatcher(() => {
    queueMicrotask(() => {
      // cleanup 后到期的微任务不能复活 watcher（见 trackCleanup 处 disposed）
      if (disposed) return
      try {
        render()
      } catch (err) {
        reportError(err)
      } finally {
        // `snapshot` is already the watcher's source; a no-arg watch resets
        // the notified state without appending a duplicate producer entry.
        if (!disposed) watcher.watch()
      }
    })
  })

  if (preset) {
    // 水合：初始分支已在 DOM。登记快照态，首个响应式周期靠
    // "同 key 已在屏幕上"防线跳过重渲染。
    const snap = snapshot.get()
    currentNodes = preset
    currentKey = snap.key
    currentKeep = snap.keep
    currentOwnerDispose = presetOwnerDispose
    if (snap.keep && snap.key) {
      cache.set(snap.key, preset)
      if (presetOwnerDispose) cacheOwners.set(snap.key, presetOwnerDispose)
      evict(snap.keep.max)
    }
  } else {
    render()
  }
  watcher.watch(snapshot)

  // 注意挂到 marker 而不是 parent：parent 是 DocumentFragment，被 Router /
  // render 追加后会变空并从 DOM 树消失，挂在它上面的 cleanup 会随树丢失
  // （旧实现泄漏）。marker 会随子树一起移动，cleanupWatchers 总能到达它。
  trackCleanup(marker, () => {
    disposed = true
    currentOwnerDispose?.()
    currentOwnerDispose = null
    for (const owner of cacheOwners.values()) owner()
    cacheOwners.clear()
    // 清理当前可见分支 + 离屏缓存分支；seen 防同一批节点重复清理
    const seen = new Set<Node>()
    const clean = (nodes: Node[]): void => {
      for (const n of nodes) {
        if (seen.has(n)) continue
        seen.add(n)
        cleanupWatchers(n)
      }
    }
    clean(currentNodes)
    for (const nodes of cache.values()) clean(nodes)
    watcher.unwatch(snapshot)
  })
}

interface NavigateProps {
  to: NavPath
  replace?: boolean
  state?: unknown
}

export function Navigate(props: NavigateProps): Node {
  if (getSSRRuntime()) {
    // SSR：导航是客户端副作用，服务端渲染时不输出、不导航（空串）。
    return null as unknown as Node
  }
  // 一次性绑定：Router 渲染帧内的 Navigate 创建即捕获；作为 JSX children
  // 早创建时为 null，effect 读帧/ALS/信号在 Router 挂载后补绑并导航一次。
  const slot = { router: currentRouter() }
  const resolve = (): Router | null => bindRouter(slot)
  if (isHydrating()) {
    // 水合：SSR 输出为空（无标记、无节点），游标不消费。没有 DOM 锚点
    // 可挂，effect 的清理挂水合根。
    let done = false
    const stop = effect(() => {
      if (done) return
      const router = resolve()
      if (!router) return
      done = true
      void router
        .navigate(props.to, { replace: props.replace ?? true, state: props.state })
        .catch(err => {
          reportError(err)
        })
    })
    onHydrateCleanup(stop)
    return hydratePendingGroup(() => [])
  }
  const marker = document.createComment("navigate")
  let done = false
  const dispose = effect(() => {
    if (done) return
    const router = resolve()
    if (!router) return
    done = true
    void router
      .navigate(props.to, { replace: props.replace ?? true, state: props.state })
      .catch(err => {
        reportError(err)
      })
  })

  trackCleanup(marker, dispose)

  return marker
}
