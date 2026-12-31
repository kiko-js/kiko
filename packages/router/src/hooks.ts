import {
  currentFrame,
  currentRouter,
  setActiveRouter as setActiveRouterContext,
  useRouter as useRouterContext,
} from "./context"
import { isActivePath } from "./components"
import { createMatcher } from "./matcher"
import { toReactive, type ReactiveSnapshot } from "./reactive"
import { navigateFrom } from "./utils"
import { Signal } from "signal-polyfill"
import type {
  NavPath,
  NavigationState,
  RouteLocation,
  RouteParams,
  RouteQuery,
  Router,
  SubmitOptions,
  SubmitResult,
} from "./types"

export type { ReactiveSnapshot }

// useMatch 的 matcher 按 pattern 缓存：同一 pattern 的重复渲染/多组件共享
// 编译结果，避免每次 hook 调用都重新编译正则。
const matcherCache = new Map<string, ReturnType<typeof createMatcher>>()
function matcherFor(pattern: string): ReturnType<typeof createMatcher> {
  let matcher = matcherCache.get(pattern)
  if (!matcher) {
    matcher = createMatcher([{ path: pattern }])
    matcherCache.set(pattern, matcher)
  }
  return matcher
}

/** 获取当前活动的 router */
export function useRouter(): Router {
  return useRouterContext()
}

/**
 * 预置活动 router（客户端 Router 挂载与测试脚手架用；服务端用 withSSRRouter）。
 * 组件解析顺序：渲染帧 → SSR 请求作用域 → 本信号；一次性绑定语义见 context。
 */
export function setActiveRouter(router: Router | null): void {
  setActiveRouterContext(router)
}

/** 获取当前路由参数（需要在 Router 组件内调用） */
export function useParams(): ReactiveSnapshot<RouteParams> {
  return toReactive(useRouter().params)
}

/** 获取当前查询参数（需要在 Router 组件内调用） */
export function useQuery(): ReactiveSnapshot<RouteQuery> {
  return toReactive(useRouter().query)
}

/** 获取当前 location（需要在 Router 组件内调用） */
export function useLocation(): ReactiveSnapshot<RouteLocation> {
  return toReactive(useRouter().location)
}

/** 获取当前匹配的路由记录 */
export function useRoute(): ReactiveSnapshot<{
  route: ReturnType<Router["currentRoute"]["get"]>
  matched: ReturnType<Router["matched"]["get"]>
  params: RouteParams
  query: RouteQuery
  location: RouteLocation
}> {
  const router = useRouter()
  const routeSignal = new Signal.Computed(() => ({
    route: router.currentRoute.get(),
    matched: router.matched.get(),
    params: router.params.get(),
    query: router.query.get(),
    location: router.location.get(),
  }))
  return toReactive(routeSignal)
}

/** 安全获取 router，可能返回 null（Router 渲染范围外/无 SSR 请求作用域时） */
export function tryUseRouter(): Router | null {
  return currentRouter()
}

/**
 * 返回当前路径是否命中 `to` 的响应式访问器（与 `Link` 同款分段感知逻辑）。
 * 默认非精确：/users 也会匹配 /users/:id 前缀；`exact` 时仅全等算命中。
 */
export function useIsActive(to: string, opts?: { exact?: boolean }): ReactiveSnapshot<boolean> {
  const router = useRouter()
  const exact = opts?.exact ?? false
  const signal = new Signal.Computed(() => isActivePath(router.path.get(), to, exact))
  return toReactive(signal)
}

/**
 * 返回当前路径对 `pattern` 的匹配参数（响应式），未匹配时为 null。
 * 复用独立 matcher，不依赖已配置的路由表。
 */
export function useMatch(pattern: string): ReactiveSnapshot<RouteParams | null> {
  const router = useRouter()
  const matcher = matcherFor(pattern)
  const signal = new Signal.Computed(() => {
    const matches = matcher.matchAll(router.path.get())
    return matches.length > 0 ? matches[matches.length - 1]!.params : null
  })
  return toReactive(signal)
}

/**
 * 读取当前路由组件所属匹配项的 loader 数据（响应式快照）。组件函数只执行
 * 一次：参数/query 变化重新运行 loader 后，经快照读取的绑定会更新。路由
 * 没有 loader 时返回 undefined。可传 `index` 读取匹配链上指定深度的数据。
 */
export function useLoaderData<T = unknown>(index?: number): ReactiveSnapshot<T | undefined> {
  const router = useRouter()
  const depth = currentFrame()?.depth ?? 0
  const ownIndex = index ?? Math.max(depth - 1, 0)
  const signal = new Signal.Computed(() => router.loaderData.get()[ownIndex] as T | undefined)
  return toReactive(signal)
}

/** 真实 hook：读取活动 router 并返回其 navigate 绑定函数 */
export function useNavigate(): (
  to: NavPath | number,
  options?: { replace?: boolean; state?: unknown },
) => Promise<void> {
  const router = useRouter()
  return navigateFrom(router)
}

/** 当前导航/提交状态（`idle` | `loading` | `submitting`）的响应式快照。 */
export function useNavigation(): ReactiveSnapshot<NavigationState> {
  const router = useRouter()
  const signal = new Signal.Computed(() => router.navigation.get())
  return toReactive(signal)
}

/**
 * 读取当前路由组件所属匹配深度（或指定深度）的路由错误；无错时为 null。
 * 路由组件里也可在 `errorComponent` 内使用（帧深度即错误深度）。
 */
export function useRouteError<T = unknown>(index?: number): ReactiveSnapshot<T | null> {
  const router = useRouter()
  const depth = currentFrame()?.depth ?? 0
  const ownIndex = index ?? Math.max(depth - 1, 0)
  const signal = new Signal.Computed(
    () => (router.errors.get()[ownIndex] as T | null | undefined) ?? null,
  )
  return toReactive(signal)
}

/** 读取最近一次 action 提交的返回数据（无 action 数据时为 undefined）。 */
export function useActionData<T = unknown>(): ReactiveSnapshot<T | undefined> {
  const router = useRouter()
  const signal = new Signal.Computed(() => router.actionData.get() as T | undefined)
  return toReactive(signal)
}

/** 读取最近一次 action 提交抛出的错误（无错时为 null）。 */
export function useActionError<T = unknown>(): ReactiveSnapshot<T | null> {
  const router = useRouter()
  const signal = new Signal.Computed(() => (router.actionError.get() as T | null) ?? null)
  return toReactive(signal)
}

/** 表单提交函数：绑定当前 router 的 `submit(to, options?)` → `Promise<SubmitResult>`。 */
export function useSubmit(): (to: NavPath, options?: SubmitOptions) => Promise<SubmitResult> {
  const router = useRouter()
  return (to, options) => router.submit(to, options)
}
