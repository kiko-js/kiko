import type { Signal } from "signal-polyfill"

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
  component?: (props: RouteComponentProps<ParamsOf<T>>) => Node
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
   * 初始导航（深链进来的首次守卫管线）落定后 resolve 的最终
   * `RouteLocation`。守卫重定向会在 resolve 前应用；守卫中止则按当前
   * 位置 resolve。服务端在 `renderToFragment` 前必须 await 它，否则
   * 重定向页会按重定向前的内容渲染。
   */
  readonly ready: Promise<RouteLocation>
  navigate(to: NavPath | number, options?: NavigateOptions): Promise<void>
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
}
