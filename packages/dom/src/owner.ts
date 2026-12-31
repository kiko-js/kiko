import { trackCleanup } from "./cleanup-registry"

/**
 * 组件生命周期归属（owner scope）。
 *
 * 路由切换 / 控制流换出时，DOM 节点上的 watcher 会随 `cleanupWatchers`
 * 拆除；但组件体里直接创建的 `effect` / `createResource` / 顶层
 * `onCleanup` 并不挂在节点上，会把订阅和闭包一直留在信号图里。这里在
 * 每次组件求值时压入一个 owner：`@kikojs/signal` 通过全局
 * `Symbol.for("kiko:owner")` 读取当前 owner，把 `effect` 等的 dispose
 * 注册进来；调用方再把这个 owner 的清理挂到组件产出的节点（或路由分支）
 * 上，节点回收时整组资源一并释放。
 *
 * owner 注册表与 HMR / SSR 的跨包单例约定一致（全局 symbol），因为
 * `@kikojs/dom` 不依赖 `@kikojs/signal`（DOM 自带一份 signal 包装）。
 */
export interface ComponentOwner {
  /** 注册 owner 结束时执行的清理（逆序执行）。 */
  add(cleanup: () => void): void
  /** 释放 owner 的全部清理；幂等。 */
  dispose(): void
}

/**
 * 异步错误边界句柄：Suspend 等异步边界在 promise reject 时沿 owner 链找到
 * 最近的 ErrorBoundary，并交给它处理（设置 errorSignal / onError / fallback）。
 */
export interface AsyncErrorHandler {
  /** 尝试接管异步错误；边界已卸载或已处于错误态时返回 false（调用方退回 reportError）。 */
  handle(error: unknown): boolean
}

interface OwnerRegistry {
  /** 当前嵌套组件创建链上的 owner 栈。 */
  stack: ComponentOwner[]
  /** 栈顶 owner；signal 侧只读这个字段。 */
  current: ComponentOwner | null
}

const KIKO_OWNER: unique symbol = Symbol.for("kiko:owner")
// owner 创建时的父 owner（用于沿嵌套链查找最近的异步错误边界）。
const ownerParents = new WeakMap<ComponentOwner, ComponentOwner | null>()
// 直接绑定到某个 owner 上的异步错误边界（ErrorBoundary 的 children 求值 owner）。
const ownerBoundaries = new WeakMap<ComponentOwner, AsyncErrorHandler>()

function ownerRegistry(): OwnerRegistry {
  const g = globalThis as Record<symbol, unknown>
  let registry = g[KIKO_OWNER] as OwnerRegistry | undefined
  if (!registry) {
    registry = { stack: [], current: null }
    g[KIKO_OWNER] = registry
  }
  return registry
}

export function createOwner(): ComponentOwner {
  const parent = getCurrentOwner()
  const cleanups: Array<() => void> = []
  let disposed = false
  const owner: ComponentOwner = {
    add(cleanup) {
      if (disposed) {
        // owner 已经结束（例如迟到微任务里才创建 effect）：立即释放，
        // 不把资源留到无人回收。
        try {
          cleanup()
        } catch {
          // 与 effect scope 一致：单个清理失败不中断其它清理
        }
        return
      }
      cleanups.push(cleanup)
    },
    dispose() {
      if (disposed) return
      disposed = true
      while (cleanups.length > 0) {
        const cleanup = cleanups.pop()!
        try {
          cleanup()
        } catch {
          // 单个清理抛错不得中断同组其它 cleanup
        }
      }
    },
  }
  ownerParents.set(owner, parent)
  return owner
}

/** 当前活跃 owner；没有组件求值在上层时为 null。 */
export function getCurrentOwner(): ComponentOwner | null {
  return ownerRegistry().current
}

/** 当前活跃 owner（或指定 owner）沿父链找到的最近异步错误边界。 */
export function getOwnerErrorBoundary(
  owner: ComponentOwner | null = getCurrentOwner(),
): AsyncErrorHandler | null {
  let current = owner
  while (current) {
    const boundary = ownerBoundaries.get(current)
    if (boundary) return boundary
    current = ownerParents.get(current) ?? null
  }
  return null
}

/** 把异步错误边界绑定到某个 owner（其子孙 owner / 后续物化的组件沿链可见）。 */
export function setOwnerErrorBoundary(
  owner: ComponentOwner,
  boundary: AsyncErrorHandler | null,
): void {
  if (boundary) ownerBoundaries.set(owner, boundary)
  else ownerBoundaries.delete(owner)
}

/**
 * 在新建的 owner 中同步执行 `fn`。返回 `value` 与释放函数：调用方应把
 * `dispose` 挂到组件输出节点的 `trackCleanup` 上（或路由分支的生命周期
 * 上）。`fn` 抛错时 owner 立即释放，避免半渲染的 effect 泄漏。
 */
export function runWithOwner<T>(fn: () => T): { value: T; dispose: () => void } {
  const owner = createOwner()
  try {
    return { value: runInOwner(owner, fn), dispose: owner.dispose }
  } catch (err) {
    owner.dispose()
    throw err
  }
}

/**
 * 在已有 owner 中同步执行 `fn`（不新建、不释放）。用于延后的回调（如
 * Suspend 的 promise settle）重新进入其代际 owner，使后续物化的组件仍
 * 归入同一生命周期。
 */
export function runInOwner<T>(owner: ComponentOwner, fn: () => T): T {
  const registry = ownerRegistry()
  registry.stack.push(owner)
  registry.current = owner
  try {
    return fn()
  } finally {
    registry.stack.pop()
    registry.current = registry.stack.length > 0 ? registry.stack[registry.stack.length - 1]! : null
  }
}

/**
 * 捕获当前同步渲染的 owner，返回一个可在稍后（如 async 组件 await 之后）
 * 重新进入该 owner 的执行器。浏览器没有 async context：await 之后创建的
 * effect / onCleanup 不会自动归属任何 owner，显式写法：
 *
 * const AsyncCard = async () => {
 *   const inOwner = captureOwner()
 *   const data = await load()
 *   inOwner(() => effect(() => render(data)))
 *   return jsx('div', null)
 * }
 *
 * 没有活跃 owner（顶层模块代码）时返回的执行器直接调用 fn。owner 已释放时
 * 重新进入创建的资源会被立即回收（与 owner.add 的已释放语义一致）。
 */
export function captureOwner(): <T>(fn: () => T) => T {
  const owner = getCurrentOwner()
  if (!owner) return fn => fn()
  return fn => runInOwner(owner, fn)
}

function topLevelNodes(value: unknown): Node[] {
  if (typeof Node === "undefined") return []
  if (value instanceof Node) {
    if (value.nodeType === Node.DOCUMENT_FRAGMENT_NODE) return Array.from(value.childNodes)
    return [value]
  }
  if (Array.isArray(value)) {
    const out: Node[] = []
    for (const item of value) out.push(...topLevelNodes(item))
    return out
  }
  return []
}

/**
 * 把 owner 的释放函数挂到组件输出上：有顶层节点时挂到每个节点（随
 * `cleanupWatchers` 回收），无可挂载节点（null / 文本 / 空数组）时交给
 * 上层 owner 或调用方提供的 `fallback`。返回是否已挂载到节点。
 *
 * 只挂第一个顶层节点：输出可能含控制流（如直接返回 `<Show>` 的 fragment
 * 或数组），marker 紧随的分支节点会被控制流自身换出并清理；挂到那些节点
 * 上会在组件仍存活时提前释放 owner。第一个顶层节点（元素本体 / 控制流
 * marker / 静态兄弟首项）随组件子树整体回收，作为稳定的生命周期锚点。
 */
export function attachOwnerCleanup(
  value: unknown,
  dispose: () => void,
  fallback: ComponentOwner | null = getCurrentOwner(),
): boolean {
  const [first] = topLevelNodes(value)
  if (first) {
    trackCleanup(first, dispose)
    return true
  }
  if (fallback) {
    fallback.add(dispose)
    return false
  }
  return false
}
