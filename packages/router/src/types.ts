import type { Signal } from "signal-polyfill"
import type { Renderable } from "@kikojs/dom"

/** URL 参数映射 */
export type RouteParams = Record<string, string>

/** 查询参数值可以是单个字符串或字符串数组 */
export type RouteQuery = Record<string, string | string[]>

/** 路由模式：path（history）、hash，或 memory（纯内存，不触碰 URL） */
export type RouteMode = "path" | "hash" | "memory"

/** 当前位置信息 */
export interface RouteLocation {
  /** 规范化后的路径（不包含查询字符串和 hash） */
  path: string
  /** hash 片段（不包含 #） */
  hash: string
  /** 解析后的查询参数 */
  query: RouteQuery
  /** 完整路径（包含查询字符串和 hash） */
  fullPath: string
  /** 通过 push/replace 传入的状态 */
  state: unknown
  /** 每次导航生成的唯一 key */
  key: string
}

/** 导航选项 */
export interface NavigateOptions {
  /** 是否替换当前历史记录 */
  replace?: boolean
  /** 随导航保存的状态 */
  state?: unknown
}

/** 导航/提交生命周期状态：初始加载与导航加载为 loading，表单提交为 submitting */
export type NavigationState = "idle" | "loading" | "submitting"

/** 提交选项：`formData` 可直接传 FormData，或传普通对象自动转成 FormData */
export interface SubmitOptions {
  /** HTTP 方法，默认 `POST`；`GET` / `HEAD` 不带请求体 */
  method?: string
  /** 表单数据：FormData 原样使用；普通对象按 key 逐项 append（数组值重复 append） */
  formData?: FormData | Record<string, unknown>
  /** 传给 action 所读 Request 的请求头 */
  headers?: HeadersInit
  /** 是否替换当前历史记录（同 URL 提交缺省不产生新历史条目） */
  replace?: boolean
  /** 随提交保存到 location.state 的状态 */
  state?: unknown
}

/** `router.submit()` 的落定结果 */
export interface SubmitResult {
  /** `committed` 已提交；`blocked` 被守卫中止；`stale` 被更新的导航/提交覆盖 */
  status: "committed" | "blocked" | "stale"
  /** 落定后的位置（重定向后为目标位置） */
  location: RouteLocation
  /** 本次 action 的返回值（无 action / 被重定向 / 被阻止时为 undefined） */
  actionData: unknown
  /** 本次 action 抛出的非控制流错误；无错为 null */
  actionError: unknown
}

/** 路由记录 */
/**
 * Extract `:param` names from a path pattern into a params object type.
 * `"*"` and parameter-less paths yield `{}`.
 */
type ParamName<S extends string> = S extends `${infer Name}(${string})`
  ? ParamName<Name>
  : S extends `${infer Name}?`
    ? ParamName<Name>
    : S

export type PathParams<T extends string> = T extends `${string}:${infer Head}/${infer Tail}`
  ? { [K in ParamName<Head>]: string } & PathParams<Tail>
  : T extends `${string}:${infer Head}`
    ? { [K in ParamName<Head>]: string }
    : {}

/** Params type for a record: literal paths get extracted params; plain `string` stays permissive. */
export type ParamsOf<T extends string> = string extends T ? RouteParams : PathParams<T>

/**
 * 路由记录。`path` 传字面量时（经 `defineRoutes`）组件 props 的 `params`
 * 会按 `:param` 段精确类型化；不标注则保持宽松的 `RouteParams`。
 */
export interface RouteRecord<T extends string = string> {
  /** 路径模式，如 /users/:id */
  path: T
  /** 匹配成功后渲染的组件 */
  component?: (props: RouteComponentProps<ParamsOf<T>>) => Renderable
  /**
   * 路由数据加载器：在导航提交前执行并**阻塞本次导航**（并行加载当前匹配
   * 链上的所有 loader），结果通过 `useLoaderData()` 以响应式快照读取。
   * 同一路由身份下参数 / query 变化时组件不会重建，但 loader 会重新执行
   * 并更新数据。接收 `{ params, query, location, route, router, signal }`，
   * 可返回任意值或 Promise；`signal` 在新导航覆盖 / router dispose 时 abort。
   * 也可以抛出 `redirect(...)`（改为导航到目标）或 `notFound()`（404 +
   * 渲染 catch-all 路由）。
   */
  loader?: RouteLoader<unknown, ParamsOf<T>>
  /**
   * 路由 action：由 `router.submit()` / `useSubmit()` 触发的提交阶段执行。
   * 目标匹配链最深层（leaf）路由的 action 在守卫之后、loader 重跑之前运行；
   * 可 `await ctx.request.formData()`，返回 redirect()/notFound() 走控制流，
   * 其余返回值写入 `router.actionData` 并可经 `useActionData()` 读取。
   */
  action?: RouteAction<unknown, ParamsOf<T>>
  /**
   * 路由错误组件：当该匹配深度存在 loader / action 错误时，`<Outlet>` 用
   * 它替代路由组件渲染。上下文提供 `error` / `route` / `params` / `query` /
   * `location` / `router` 与 `reset()`（清除本层及更深错误并重跑 loader）。
   */
  errorComponent?: RouteErrorComponent<ParamsOf<T>>
  /**
   * 路由级 head 描述：title / meta / links。匹配链上的 head 按父→子合并
   * （子路由的 title 覆盖父路由，meta / links 追加）。函数形式在 loaders
   * 完成后执行，可读到本路由的 loader 数据；服务端用 `renderHead()` 输出，
   * 客户端由 `<Router>` 自动写入 `document.head`。
   */
  head?: RouteHead<ParamsOf<T>>
  /**
   * 该路由的 HTTP 状态码（如 404 / 403）；缺省 200，catch-all（`*`）缺省
   * 404。通过 `router.status` 读取，供 SSR 设置响应状态。
   */
  status?: number
  /**
   * 切走时离屏保留该路由子树（组件不重跑、状态不丢失），再次进入时原样恢复。
   * 子树内的后代路由标记了 keepAlive 时，祖先层级也会连带保留。
   */
  keepAlive?: KeepAlive
  /** 嵌套路由（相对路径，如父 "/users" 下的 "profile"） */
  children?: readonly RouteRecord[]
  /** 任意元数据——通过 `declare module "@kikojs/router"` 扩展 `RouteMeta` 获得类型 */
  meta?: RouteMeta
  /** 进入该路由前的守卫 */
  beforeEnter?: RouteGuard
  /** 离开该路由前的守卫 */
  beforeLeave?: RouteGuard
  /** 重定向目标 */
  redirect?:
    | NavPath
    | ((to: RouteLocation, from: RouteLocation | null) => NavPath | Promise<NavPath>)
}

/** loader 执行上下文 */
export interface LoaderContext<P extends RouteParams = RouteParams> {
  /** 当前匹配链合并后的路由参数 */
  params: P
  query: RouteQuery
  location: RouteLocation
  route: RouteRecord
  router: Router
  /** 被新导航覆盖 / router dispose / 重定向时 abort */
  signal: AbortSignal
}

/** 路由 loader：可在导航提交前阻塞（支持异步） */
export type RouteLoader<T = unknown, P extends RouteParams = RouteParams> = (
  context: LoaderContext<P>,
) => T | Promise<T>

/** action 执行上下文：在 loader 上下文基础上增加本次提交构造的 Request */
export interface ActionContext<P extends RouteParams = RouteParams> extends LoaderContext<P> {
  /** 客户端/服务端按目标 URL 构造的 Request，可 `await request.formData()` */
  request: Request
}

/** 路由 action：返回任意提交数据，或返回/抛出 redirect() / notFound() */
export type RouteAction<T = unknown, P extends RouteParams = RouteParams> = (
  context: ActionContext<P>,
) => T | Promise<T>

/** 路由错误组件上下文（error / params / query / location 均为响应式快照） */
export interface RouteErrorContext<P extends RouteParams = RouteParams> {
  /** 当前深度的错误（响应式快照；无错时为 null） */
  error: ReactiveSnapshot<unknown>
  route: RouteRecord
  params: ReactiveSnapshot<P>
  query: ReactiveSnapshot<RouteQuery>
  location: ReactiveSnapshot<RouteLocation>
  router: Router
  /** 清除本层及更深错误并重跑 loader（可 await）；成功后恢复渲染路由组件 */
  reset: () => Promise<void>
}

/** 路由错误组件 */
export type RouteErrorComponent<P extends RouteParams = RouteParams> = (
  context: RouteErrorContext<P>,
) => Renderable

/** head 描述（title / meta / links） */
export interface HeadDescriptor {
  title?: string
  /** 例如 `{ name: "description", content: "..." }` */
  meta?: ReadonlyArray<Record<string, string>>
  /** 例如 `{ rel: "canonical", href: "/..." }` */
  links?: ReadonlyArray<Record<string, string>>
}

/** head 函数上下文：在 loader 完成后执行，可读取本路由的 loader 数据 */
export interface HeadContext<P extends RouteParams = RouteParams> extends LoaderContext<P> {
  /** 本路由 loader 的返回值（无 loader 时为 undefined） */
  data: unknown
}

/** 路由 head：静态描述或基于 loader 数据的函数（支持异步） */
export type RouteHead<P extends RouteParams = RouteParams> =
  | HeadDescriptor
  | string
  | ((context: HeadContext<P>) => HeadDescriptor | string | Promise<HeadDescriptor | string>)

/** `notFound()` 的返回值；loader 抛出它会让导航以 404 落定并渲染 catch-all */
export interface NotFoundDescriptor {
  readonly notFound: true
  data?: unknown
}

/**
 * 服务端 → 客户端传递的路由水合数据（loader 数据 / 状态 / head）。
 * 生产环境由 `serializeRouterData(router)` 生成，客户端 `createRouter`
 * 通过 `hydrationData` 或页面中的 `kiko-router-data` 脚本恢复。
 */
export interface RouterHydrationData {
  v: 1
  /** 落定后的完整路径（含 query / hash） */
  location: string
  /** 匹配链（按深度顺序），客户端据此校验并还原路由记录 */
  matched: Array<{ path: string; params: RouteParams }>
  /** 非 undefined 的 loader 结果；index 对应 matched 下标 */
  data: Array<{ index: number; value: unknown }>
  status: number
  head?: HeadDescriptor | null
  /** loader 抛出 notFound() 导致的兜底匹配 */
  notFound?: boolean
  /** 非 null 的路由错误（按匹配深度）；仅在存在错误时输出 */
  errors?: Array<{ index: number; error: unknown }>
  /** 最近一次 action 的错误（无错时不输出） */
  actionError?: unknown
  /** 最近一次 action 的返回数据（undefined 时不输出） */
  actionData?: unknown
}

/**
 * 路由元数据：默认空接口，用声明合并获得项目级类型——
 * `declare module "@kikojs/router" { interface RouteMeta { requiresAuth: boolean } }`
 */
export interface RouteMeta {}

/**
 * 导航目标注册表：默认空。用声明合并启用全库跳转目标的联合类型校验——
 * ```
 * export const routes = defineRoutes([...])
 * declare module "@kikojs/router" {
 *   interface RouterPaths { paths: RoutePaths<typeof routes> }
 * }
 * ```
 * 之后 `navigate` / `push` / `replace` / `<Link to>` / `<Navigate to>` /
 * 守卫返回值都只能取已配置的路径（拼写错误编译期报错，IDE 自动补全）。
 */
export interface RouterPaths {}

/**
 * 解析后的导航目标类型；未增强 `RouterPaths` 时退化为 `string`（行为不变）。
 * 增强后既接受路由模式（`"/users/:id"`），也接受其任意实例化路径
 * （`"/users/42"`）。
 */
export type NavPath = RouterPaths extends { paths: infer P }
  ? P extends string
    ? ResolveNavPath<P>
    : string
  : string

/**
 * 由模式联合解析出的导航目标：模式本身 + 实例化路径模板。
 * 例如 `"/users/:id"` → `"/users/:id" | \`/users/${string}\``。
 * 供 `NavPath` 使用；也可单独用于类型测试（不依赖模块增强）。
 */
export type ResolveNavPath<Paths extends string> = Paths | ConcretePath<Paths>

/**
 * 把路径模式里的 `:param` / `:param?` / `*` 段实例化为 `${string}` 模板：
 * `"/users/:id"` → `\`/users/${string}\``；可选段可省略；通配段吞掉剩余
 * 路径。这样已实例化路径（`navigate("/users/42")`）也能通过类型检查。
 * 模板额外允许追加 `?query` / `#hash` 后缀。
 */
type WithQueryHash<P extends string> =
  | P
  | `${P}?${string}`
  | `${P}#${string}`
  | `${P}?${string}#${string}`

type ConcretePath<P extends string> = WithQueryHash<
  P extends "/" ? "/" : P extends `/${infer Rest}` ? ConcreteSegments<Rest> : P
>

type ConcreteSegments<Rest extends string> = Rest extends `${infer Head}/${infer Tail}`
  ? ConcreteSegment<Head, ConcreteSegments<Tail>>
  : ConcreteSegment<Rest, "">

type ConcreteSegment<Head extends string, Tail extends string> = Head extends "*"
  ? `/${string}`
  : Head extends `:${infer Name}`
    ? Name extends `${string}?`
      ? Tail | `/${string}${Tail}`
      : `/${string}${Tail}`
    : `/${Head}${Tail}`

/** 拼接父/子路径：根 "/" 不再产生 "//users"。 */
type JoinPaths<A extends string, B extends string> = A extends "/"
  ? B extends "/"
    ? "/"
    : B extends `/${infer R}`
      ? `/${R}`
      : `/${B}`
  : B extends "/"
    ? A
    : B extends `/${infer R}`
      ? `${A}/${R}`
      : `${A}/${B}`

type SubPaths<P extends string, C> = C extends readonly [infer H, ...infer T]
  ? H extends { path: infer CP extends string }
    ?
        | (H extends { children: infer CC }
            ? CC extends readonly unknown[]
              ? RoutePathsOf<JoinPaths<P, CP>, CC>
              : never
            : JoinPaths<P, CP>)
        | SubPaths<P, T>
    : SubPaths<P, T>
  : never

type RoutePathsOf<P extends string, C> = P | SubPaths<P, C>

/**
 * 展开路由表为全部可导航路径的联合（含嵌套子路由的前缀拼接）。
 * 配合 `defineRoutes` 使用：`RoutePaths<typeof routes>`。
 */
export type RoutePaths<R> = R extends readonly [infer H, ...infer T]
  ? H extends { path: infer P extends string }
    ?
        | (H extends { children: infer C }
            ? C extends readonly unknown[]
              ? RoutePathsOf<P, C>
              : P
            : P)
        | RoutePaths<T>
    : RoutePaths<T>
  : never

/** 路由组件 props */
export interface RouteComponentProps<P extends RouteParams = RouteParams> {
  /**
   * 响应式快照：可直接读字段（`props.params.id`）、调用 `()` 或 `.get()`；
   * 放进 `computed` / effect / 模板绑定即可随参数变化更新（组件实例不重建）。
   */
  params: ReactiveSnapshot<P>
  query: ReactiveSnapshot<RouteQuery>
  location: ReactiveSnapshot<RouteLocation>
  router: Router
}

/** A live snapshot: call it like an accessor, read `.get()`, or access fields directly. */
export type ReactiveSnapshot<T> = T & {
  (): T
  get(): T
}

/**
 * 守卫可以返回的结果。守卫目标允许任意 `string`（运行时拼出的跳回地址等），
 * 不随 `RouterPaths` 增强收窄；`RedirectDescriptor.path` 仍是强类型 `NavPath`。
 */
export type RouteGuardResult =
  | boolean
  | NavPath
  | string
  | RedirectDescriptor
  | undefined
  | Promise<boolean | NavPath | string | RedirectDescriptor | undefined>

/** 路由守卫签名 */
export type RouteGuard = (
  to: RouteLocation,
  from: RouteLocation | null,
  router: Router,
) => RouteGuardResult

/** 重定向描述 */
export interface RedirectDescriptor {
  path: NavPath
  replace?: boolean
  state?: unknown
}

/** history 层的原始位置快照（path 含 query，hash 不含 #） */
export interface HistoryLocation {
  path: string
  hash: string
  state: unknown
}

/** 离屏保留策略：true 使用默认上限；对象可配置最大保留条数（LRU 淘汰） */
export interface KeepAliveOptions {
  /** 最多同时保留多少个子树（默认 10），超出后按最近最少使用淘汰 */
  max?: number
}

/** 离屏保留开关：boolean 或带上限的配置对象 */
export type KeepAlive = boolean | KeepAliveOptions

/**
 * 滚动目标：坐标、元素（CSS 选择器或引用）或两者；`behavior` 透传给
 * 原生 `scrollTo` / `scrollIntoView`。
 */
export interface ScrollPosition {
  top?: number
  left?: number
  el?: string | Element
  behavior?: ScrollBehavior
}

/**
 * 滚动行为钩子：导航完成后调用。`savedPosition` 是目标历史条目离开时
 * 存储的滚动位置（仅前进/后退有值）。返回 `false` 或 `undefined` 跳过滚动；
 * 返回 Promise 可等待布局稳定后再滚。
 */
export type ScrollBehaviorHandler = (
  to: RouteLocation,
  from: RouteLocation | null,
  savedPosition: ScrollPosition | null,
) => ScrollPosition | false | void | Promise<ScrollPosition | false | void>

/** 条目级滚动位置（存入包装后的 history.state） */
export interface EntryScroll {
  top: number
  left: number
}

/**
 * 响应式 history 适配器：path / hash / memory 三种实现同构。
 * `location` 是唯一事实源——push/replace/go 与浏览器事件都会同步它；
 * router 用 effect 订阅以处理外部变化。同一实例可被多个 router 共享
 * （每个 router 独立观察并用自己的路由表处理变化）。
 */
export interface HistoryAdapter {
  readonly kind: "path" | "hash" | "memory"
  readonly location: Signal.State<HistoryLocation>
  push(path: string, state?: unknown): void
  replace(path: string, state?: unknown): void
  go(delta: number): void
  back(): void
  forward(): void
  /** 读/写当前历史条目存储的滚动位置（供 scrollBehavior 使用） */
  getEntryScroll(): EntryScroll | undefined
  setEntryScroll(scroll: EntryScroll | undefined): void
  dispose(): void
}

/** 匹配到的路由项 */
export interface RouteMatch {
  route: RouteRecord
  params: RouteParams
  remaining: string
}

/** 路由器实例（在 router.ts 中实现，此处只声明类型） */
export interface Router {
  readonly mode: RouteMode
  readonly base: string
  readonly location: Signal.State<RouteLocation>
  /** 仅路径部分（不含 query/hash）的信号——query/hash 变化不会触发依赖它的订阅 */
  readonly path: Signal.State<string>
  readonly params: Signal.Computed<RouteParams>
  readonly query: Signal.Computed<RouteQuery>
  readonly matched: Signal.Computed<RouteMatch[]>
  readonly currentRoute: Signal.Computed<RouteRecord | null>
  /**
   * 当前匹配链各路由的 loader 数据（按匹配深度下标；无 loader 的位置为
   * undefined）。loader 在导航提交前并行执行并阻塞提交，结果写入这里，
   * 组件通过 `useLoaderData()` 响应式读取。
   */
  readonly loaderData: Signal.State<readonly unknown[]>
  /** 最近一次提交的 action 返回数据（无 action / 导航后为 undefined） */
  readonly actionData: Signal.State<unknown>
  /** 最近一次提交的 action 错误（无错为 null；invalidate 保留，下次导航清除） */
  readonly actionError: Signal.State<unknown>
  /**
   * 按匹配深度的路由错误数组：loader / action 抛非控制流错误时记录到对应
   * 下标（无错为 null）。`<Outlet>` 在对应深度存在 error 且路由定义了
   * `errorComponent` 时渲染错误组件。
   */
  readonly errors: Signal.State<readonly (unknown | null)[]>
  /** 导航/提交状态：`idle` / `loading`（初始与导航）/ `submitting`（表单提交） */
  readonly navigation: Signal.Computed<NavigationState>
  /** 当前匹配链合并后的 head 描述（无 head 时为 null） */
  readonly head: Signal.State<HeadDescriptor | null>
  /** 当前路由的 HTTP 状态码（默认 200；未匹配 / catch-all / notFound 为 404） */
  readonly status: Signal.Computed<number>
  /** 当前是否 404（未匹配、catch-all 或 loader 抛出 notFound()） */
  readonly notFound: Signal.Computed<boolean>
  /**
   * 初始导航（深链进来的首次守卫 + loader 管线）落定后 resolve 的最终
   * 位置与状态。守卫重定向会在 resolve 前应用；守卫中止则按当前位置
   * resolve。服务端在 `renderToFragment` 前必须 await 它，否则重定向页
   * 会按重定向前的内容渲染，loader 数据也尚未就绪。
   */
  readonly ready: Promise<RouterReadyResult>
  navigate(to: NavPath | number, options?: NavigateOptions): Promise<void>
  /** 提交表单到目标路由链：守卫 → leaf action → 重跑 loader → 提交位置/afterEach */
  submit(to: NavPath, options?: SubmitOptions): Promise<SubmitResult>
  /** 重跑当前 URL 匹配链 loader 并提交新数据（保留 location/state；awaitable） */
  invalidate(): Promise<void>
  /** 预取目标匹配链 loader；结果缓存供下一次导航复用，失败不抛出 */
  prefetch(to: NavPath): Promise<void>
  push(to: NavPath, state?: unknown): void
  replace(to: NavPath, state?: unknown): void
  back(): void
  forward(): void
  go(delta: number): void
  dispose(): void
  beforeEach(guard: RouteGuard): () => void
  afterEach(hook: (to: RouteLocation, from: RouteLocation | null) => void): () => void
}

/** 路由配置 */
export interface RouterOptions {
  /** 路由模式，默认 path。`memory` 纯内存导航不触碰 URL；传入 `history` 时忽略，模式取自 `history.kind` */
  mode?: RouteMode
  /**
   * 注入 history 实例（可跨 router 共享）。缺省时按 `mode` 自建并拥有其生命周期。
   * 测试 / SSR / 无 DOM 环境用 `mode: "memory"` 或 `createMemoryHistory()`。
   */
  history?: HistoryAdapter
  /** 滚动行为钩子（配置后 router 接管 scrollRestoration） */
  scrollBehavior?: ScrollBehaviorHandler
  /** 路由表 */
  routes?: RouteRecord[]
  /** 全局前置守卫 */
  beforeEach?: RouteGuard | RouteGuard[]
  /** 全局后置钩子 */
  afterEach?:
    | ((to: RouteLocation, from: RouteLocation | null) => void)
    | ((to: RouteLocation, from: RouteLocation | null) => void)[]
  /** 基础路径（path 模式下生效） */
  base?: string
  /** action Request 的 origin（SSR 无 window.location 时使用；默认 http://localhost） */
  origin?: string
  /**
   * 服务端 → 客户端的水合数据（`serializeRouterData(router)` 或页面
   * `kiko-router-data` 脚本）。提供时初始导航匹配且路径一致则不重复执行
   * loader，直接采用其中的数据 / 状态 / head；不一致时按普通导航重新加载。
   */
  hydrationData?: RouterHydrationData | string | null
}

/** `router.ready` 的落定结果：最终位置 + 状态码 + head */
export interface RouterReadyResult extends RouteLocation {
  /** 当前路由的 HTTP 状态码（404 等；服务端据此设置响应状态） */
  status: number
  /** 当前匹配链合并后的 head 描述 */
  head: HeadDescriptor | null
  /** 是否 404 */
  notFound: boolean
}
