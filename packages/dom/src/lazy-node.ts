import { attachOwnerCleanup, getCurrentOwner, runWithOwner } from "./owner"
import { trackCleanup } from "./cleanup-registry"
import type { ComponentOwner } from "./owner"
import { getSSRRuntime, getSSRRealizeCache } from "./ssr-mode"

/**
 * 惰性 JSX:组件体不再在 JSX 构造点执行,而是返回 `KikoLazy` 占位,在消费点
 * (appendChild / toNodes / hydrateValue / render / createPortal)解包执行。
 *
 * 组件体的求值时机从「JSX 构造点」推迟到「父组件作用域内」,children 不再
 * 先于父组件求值;未展示的分支(Show fallback 等)组件体不执行。
 *
 * 识别用 `Symbol.for` 注册的品牌标记而不是 instanceof:同一页面可能加载两份
 * 库(如测试里 src 导入与包名导入并存),instanceof 跨实例失效会把另一份
 * 实例的 Lazy 当普通值字符串化。
 *
 * 公开出口:`realize`(同步物化并保持节点身份)与组件级 `ref`。
 * 内部实现细节,不属于公共 API。
 */
export const LAZY_BRAND = Symbol.for("kiko.lazy-node")

export class KikoLazy {
  readonly build: () => unknown
  /**
   * 构造点已知的组件 tag 与 props（检查用，不触发执行）。
   * 父组件可据此筛选 children（如 Tabs 按类型/props 选子），无需 realize。
   * 非组件来源（HMR defer 等）为 undefined；跨实例品牌识别不受影响。
   */
  readonly tag: unknown
  readonly props: unknown
  /**
   * 构造点捕获的 owner：组件作为 JSX children 在父组件体内创建时，父 owner
   * 就是它的生命周期容器。组件返回 null/文本等无节点输出时，清理回退到
   * 这里而不是要求物化时恰好有 owner 活跃（控制流微任务重渲染时没有）。
   */
  readonly owner: ComponentOwner | null
  constructor(build: () => unknown, tag?: unknown, props?: unknown) {
    this.build = build
    this.tag = tag
    this.props = props
    this.owner = getCurrentOwner()
    ;(this as unknown as Record<symbol, unknown>)[LAZY_BRAND] = true
  }
}

export function isLazy(value: unknown): value is KikoLazy {
  return (
    value instanceof KikoLazy ||
    (typeof value === "object" &&
      value !== null &&
      (value as Record<symbol, unknown>)[LAZY_BRAND] === true)
  )
}

const realized = new WeakMap<KikoLazy, unknown>()

/**
 * 水合期组件产出 PendingNode（尚无真实节点）：owner 释放函数先登记在
 * PendingNode 上，由 hydrate 在采纳出真实节点后改挂到节点。否则水合后的
 * 路由切换只清理节点，够不到组件体里的 effect/resource。
 *
 * 同一组件的多个顶层 PendingNode 共享一个 record：首个采纳出的真实节点
 * 锚定生命周期；若全部区块都为空（组件返回 null/空数组），回退到外层
 * owner（无外层时立即释放），避免无人回收。
 */
interface PendingOwner {
  /** 一个顶层 PendingNode 已采纳为 nodes。 */
  resolve(nodes: Node[]): void
}

const pendingOwners = new WeakMap<object, PendingOwner[]>()

function isPendingNodeLike(value: unknown): value is object {
  if (typeof value !== "object" || value === null) return false
  const v = value as { kind?: unknown; resolve?: unknown }
  return (v.kind === "element" || v.kind === "group") && typeof v.resolve === "function"
}

function createPendingOwner(
  dispose: () => void,
  fallback: ComponentOwner | null,
): { owner: PendingOwner; register(): void } {
  let attached = false
  let pending = 0
  return {
    owner: {
      resolve(nodes) {
        pending--
        if (nodes[0] && !attached) {
          attached = true
          trackCleanup(nodes[0], dispose)
        }
        if (pending === 0 && !attached) {
          if (fallback) fallback.add(dispose)
          else dispose()
        }
      },
    },
    register() {
      pending++
    },
  }
}

function registerPendingOwner(value: unknown, owner: PendingOwner, register: () => void): boolean {
  if (isPendingNodeLike(value)) {
    let owners = pendingOwners.get(value)
    if (!owners) {
      owners = []
      pendingOwners.set(value, owners)
    }
    owners.push(owner)
    register()
    return true
  }
  let registered = false
  if (Array.isArray(value)) {
    for (const item of value) {
      if (registerPendingOwner(item, owner, register)) registered = true
    }
  }
  return registered
}

/**
 * 取出挂在 PendingNode 上的 owner 记录（hydrate 采纳后调用）。可能有多层
 * 组件（父组件包装子组件，各自建立 owner）挂到同一个 PendingNode 上。
 */
export function takePendingOwners(value: unknown): PendingOwner[] {
  if (typeof value !== "object" || value === null) return []
  const owners = pendingOwners.get(value)
  if (!owners) return []
  pendingOwners.delete(value)
  return owners
}

function realizeOne(value: KikoLazy): unknown {
  if (getSSRRuntime()) {
    // SSR 只延迟物化时机（保持与客户端一致的消费/文档序，信号创建顺序
    // 才能对齐），不引入组件生命周期 owner：SSR 没有可挂载的 DOM 节点，
    // 组件体里的 effect/onCleanup 在服务端保持既有的无主语义。
    // 缓存按渲染批次隔离（见 ssr-mode 的 beginSSRRealizeCache）：同一次
    // 渲染内复用的占位只执行一次组件体；模块级 JSX 占位在每次请求里
    // 重新执行，才能捕获本次请求的信号快照与请求作用域状态。
    const cache = getSSRRealizeCache()
    if (cache?.has(value)) return cache.get(value)
    let result = value.build()
    while (isLazy(result)) result = realizeLazy(result)
    cache?.set(value, result)
    return result
  }
  const cached = realized.get(value)
  if (cached !== undefined) return cached
  // 构造点捕获的 owner 优先：同一条 Lazy 可能被控制流反复换入（静态分支
  // 缓存、ErrorBoundary 重试等），它的生命周期应当跟随创建它的父组件，而
  // 不是某一次渲染建立的临时分支 owner（否则换入复用节点时会被误释放）。
  // 未捕获到（模块级 JSX / watcher 微任务里新建）时回退到当前活跃 owner。
  const parentOwner = value.owner ?? getCurrentOwner()
  const { value: built, dispose } = runWithOwner(() => {
    // 组件可能返回另一个 Lazy（HMR 包装、组件直接返回子组件 JSX 等）：
    // 在父 owner 作用域内继续物化，子组件 owner 自然嵌套在父 owner 之下。
    let result = value.build()
    while (isLazy(result)) {
      const nested = realized.get(result)
      if (nested !== undefined) {
        result = nested
        continue
      }
      result = realizeLazy(result)
    }
    return result
  })
  realized.set(value, built)
  // 组件返回 null/文本等没有可挂载节点的情况：把清理交给上层 owner。
  // 最外层没有 owner 时（直接 realize 且无渲染根），由调用方负责——
  // render/hydrate/Outlet 都会建立自己的根 owner 兜底。
  // 有顶层真实节点：owner 挂到首个节点，随节点回收。没有真实节点：
  // 水合期是 PendingNode，交给 hydrate 在采纳出节点后补挂（只有全空才
  // 回退到父 owner）；纯 null/文本输出直接回退到父 owner。
  if (!attachOwnerCleanup(built, dispose, null)) {
    const { owner, register } = createPendingOwner(dispose, parentOwner)
    if (!registerPendingOwner(built, owner, register)) {
      // 没有节点、没有 PendingNode、也没有上层 owner（如 For 函数 children
      // 在微任务里创建且组件返回 null）：没有任何生命周期锚点，立即释放，
      // 不能把 effect 永久留在信号图里。
      if (parentOwner) parentOwner.add(dispose)
      else dispose()
    }
  }
  return built
}

/**
 * 解包到非 Lazy 为止(组件体内部可能再产出 Lazy)。
 *
 * 结果按 Lazy 对象缓存:组件函数必须恰好执行一次,重复 realize(如 HMR 重渲染
 * 复用 props.children 时)返回同一批节点,而不是把组件体跑第二遍产出重复 DOM。
 */
export function realizeLazy(value: unknown): unknown {
  while (isLazy(value)) value = realizeOne(value)
  return value
}
