/**
 * SSR 运行时注入桥（客户端与 SSR 唯一的公共点）。
 *
 * `jsx-runtime` / `flow` 通过 `getSSRRuntime()` 判断是否处于 SSR 模式：服务端
 * bundle 导入 `ssr.ts` 时自注册字符串运行时（永久生效，无开关翻转，天然并发
 * 安全）；客户端 bundle 从不导入 `ssr.ts`，桥保持 null，走 DOM 路径。
 *
 * 由此两个入口各自只携带自己的渲染侧：客户端不含任何 SSR 代码（可 tree-shake），
 * 服务端也无需 DOM 运行时分支；组件代码两端共用同一类型世界（`jsx` 恒为
 * `Node` 类型，SSR 的字符串是运行时事实，在边界处转换）。
 */

export interface SSRRuntime {
  /** SSR 模式的 jsx：组件返回惰性占位（与客户端一致），元素返回序列化标记 */
  jsx(tag: unknown, props: Record<string, unknown> | null): unknown
  fragment(children: unknown): unknown
  style(props: Record<string, unknown>): unknown
  show(props: Record<string, unknown>): unknown
  for(props: Record<string, unknown>): unknown
  errorBoundary(props: Record<string, unknown>): unknown
  suspend(props: Record<string, unknown>): unknown
  nossr(props: Record<string, unknown>): unknown
}

/**
 * 运行时槽位:模块级兜底;服务端请求作用域(@kikojs/dom/server 的
 * AsyncLocalStorage 装置)按请求注入,并发渲染互不污染。
 */
interface RuntimeSlot {
  runtime: SSRRuntime | null
  /**
   * 当前 SSR 渲染批次的惰性组件物化缓存。客户端用全局 WeakMap 缓存
   * `KikoLazy` 的物化结果（组件体只执行一次）；SSR 必须按「渲染批次」
   * 隔离：同一次渲染内复用占位只执行一次组件体，但模块级 JSX 占位不能
   * 跨请求复用上一次渲染的结果（否则信号捕获会串到别的请求/漏掉新请求）。
   * null 表示当前不在 SSR 渲染批次内。
   */
  realizeCache: WeakMap<object, unknown> | null
}

type RuntimeScope = () => RuntimeSlot | undefined

/**
 * 已被 Render 批次释放的物化缓存。并发/重叠渲染（未包 withSSRScope 的
 * 直接调用）会交错 begin/restore：先结束的批次不能清掉后开始批次的缓存，
 * 后结束的批次也不能把先结束批次的缓存还原成当前缓存。标记为 inactive
 * 后 getSSRRealizeCache() 忽略它，模块级 JSX 占位在下一批次重新执行。
 */
const inactiveRealizeCaches = new WeakSet<object>()

/**
 * 槽位注册表以 `globalThis[Symbol.for("kiko:ssr")]` 单例存在——与 HMR
 * 注册表(contract.ts)同一约定。SSR 桥是客户端/服务端两份 bundle 唯一的
 * 公共点,必须按「双包加载共享一份状态」设计:当 `@kikojs/dom` 同时以源码
 * (monorepo `paths` 别名)与 dist(消费方 package exports)两份副本进入同一
 * 进程/bundle 时(如 `@kikojs/router` 的 dist 从消费方解析到源码别名),
 * 组件代码读到的 `getSSRRuntime()` 必须与服务端 `server.ts` 注册的运行时
 * 是同一槽位,否则 Router/Link 会误走客户端分支(`document is not defined`)。
 * Symbol.for 跨副本稳定,`scope`/`fallback` 因此每个进程恰好一份。
 */
const KIKO_SSR_MODE: unique symbol = Symbol.for("kiko:ssr")

interface SSRModeRegistry {
  fallback: RuntimeSlot
  scope: RuntimeScope | null
}

function registry(): SSRModeRegistry {
  const g = globalThis as Record<symbol, unknown>
  let reg = g[KIKO_SSR_MODE] as SSRModeRegistry | undefined
  if (reg === undefined) {
    reg = { fallback: { runtime: null, realizeCache: null }, scope: null }
    g[KIKO_SSR_MODE] = reg
  }
  return reg
}

/** 注册请求作用域读取器(由 server 侧装置调用;客户端 bundle 不触发) */
export function setSSRRuntimeScope(read: RuntimeScope | null): void {
  registry().scope = read
}

function slot(): RuntimeSlot {
  const reg = registry()
  return reg.scope?.() ?? reg.fallback
}

/** 注册 SSR 运行时(由 server.ts 模块加载时自调用;写入当前作用域槽位) */
export function setSSRRuntime(r: SSRRuntime | null): void {
  slot().runtime = r
}

/** 当前 SSR 运行时;null 表示客户端模式 */
export function getSSRRuntime(): SSRRuntime | null {
  return slot().runtime
}

/**
 * 临时换入运行时,返回恢复函数。请求作用域内换入只影响本请求;
 * 无作用域时行为同旧的全局换入换出(串行使用)。
 */
export function useSSRRuntime(r: SSRRuntime): () => void {
  const s = slot()
  const prev = s.runtime
  s.runtime = r
  return () => {
    s.runtime = prev
  }
}

/**
 * 开始一次 SSR 渲染批次的惰性组件物化缓存。返回恢复函数；这是唯一的
 * 「组件体只执行一次」作用域——渲染结束后恢复外层槽位，模块级 JSX 占位
 * 在下一次渲染/下一个并发请求里重新执行组件体。
 */
export function beginSSRRealizeCache(): () => void {
  const s = slot()
  const prev = s.realizeCache
  const cache = new WeakMap<object, unknown>()
  s.realizeCache = cache
  let restored = false
  return () => {
    if (restored) return
    restored = true
    if (s.realizeCache === cache) s.realizeCache = prev
    else inactiveRealizeCaches.add(cache)
  }
}

/** 当前 SSR 渲染批次的惰性组件物化缓存；不在渲染批次内返回 null。 */
export function getSSRRealizeCache(): WeakMap<object, unknown> | null {
  const cache = slot().realizeCache
  return cache !== null && !inactiveRealizeCaches.has(cache) ? cache : null
}
