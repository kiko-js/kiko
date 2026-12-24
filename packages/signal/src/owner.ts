/**
 * 组件生命周期归属（owner）的 signal 侧视图。
 *
 * owner 栈由渲染层（@kikojs/dom）创建并通过全局
 * `Symbol.for("kiko:owner")` 暴露；@kikojs/signal 不依赖 dom，只读取当前
 * owner，把 effect / onCleanup / createResource 的释放登记进去。这样组件
 * 体里直接创建的副作用在路由切换或子树卸载时能随节点一起回收。
 */
export interface SignalOwner {
  /** 注册 owner 结束时执行的清理。 */
  add(cleanup: () => void): void
}

interface OwnerRegistry {
  stack: SignalOwner[]
  current: SignalOwner | null
}

const KIKO_OWNER: unique symbol = Symbol.for("kiko:owner")

/** 当前活跃的组件 owner；没有渲染层接入（如纯 signal 使用）时为 null。 */
export function getCurrentOwner(): SignalOwner | null {
  const registry = (globalThis as Record<symbol, unknown>)[KIKO_OWNER] as OwnerRegistry | undefined
  return registry?.current ?? null
}
