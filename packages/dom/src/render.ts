import { isLazy, realizeLazy } from "./lazy-node"
import {
  applyScopeRoots,
  attachDelegationRoot,
  cleanupWatchers,
  detachDelegationRoot,
  toNodes,
  trackCleanup,
} from "./jsx-runtime"
import { runWithOwner } from "./owner"
import { resolveRootValue } from "./reactive"
import type { Renderable } from "./jsx-types"

/**
 * The currently active render per container. A later render() into the same
 * container supersedes the earlier one: the old tree is torn down first and
 * its returned disposer becomes a no-op, so it can never wipe the newer tree.
 */
const activeRenders = new WeakMap<Element, { dispose: () => void }>()

export function render(root: Renderable | (() => Renderable), container: Element): () => void {
  // HMR：物化前声明渲染容器，让实例认领只作用于同一容器内的旧实例
  // （入口模块重求值重跑 render 时复用组件状态；全新 render 不抢别的树的实例）。
  //
  // 用 bundler 可静态替换的 `process.env.NODE_ENV` 守卫：生产构建下整个
  // 分支连同 HMR 注册表访问一起被 DCE，生产包不含 HMR 代码（详见
  // signal.ts 的同款守卫）。注册表由 `@kikojs/dom/hmr` 安装到全局 symbol，
  // dom 核心不静态 import `@kikojs/hmr`；注册表可缺省（未安装 HMR 时
  // begin/end 是 no-op），成员本身也是可选的以兼容旧版注册表。
  if (process.env.NODE_ENV !== "production") {
    const registry = (globalThis as Record<symbol, unknown>)[Symbol.for("kiko:hmr")] as
      | { beginRenderScope?(container: Element): void }
      | undefined
    registry?.beginRenderScope?.(container)
  }
  // 根 owner：根组件返回 null/文本等无可挂载节点时，其内部 effect 仍能随
  // render 的 disposer 释放；节点输出的组件 owner 挂到节点上，由
  // cleanupWatchers 回收。
  const { value: realized, dispose: disposeRootOwner } = runWithOwner(() => {
    try {
      // `root` may be a node/fragment/array/signal/control-flow fragment or a
      // thunk (`() => <App />`). Resolve thunks inside the root owner + HMR
      // render scope so components they create keep their owner and HMR
      // instance-claiming window.
      const rootValue = resolveRootValue(root)
      return isLazy(rootValue) ? realizeLazy(rootValue) : rootValue
    } finally {
      if (process.env.NODE_ENV !== "production") {
        const registry = (globalThis as Record<symbol, unknown>)[Symbol.for("kiko:hmr")] as
          | { endRenderScope?(): void }
          | undefined
        registry?.endRenderScope?.()
      }
    }
  })
  // If the container already hosts a kiko tree, tear down its watchers and
  // cleanups before overwriting the DOM — otherwise `innerHTML = ""` would
  // orphan watchers that still reference the old (now-detached) nodes.
  //
  // This must run *after* realizing the new tree: HMR's entry re-evaluation
  // claims still-connected instances during realization, so tearing down the
  // previous render first would leave them detached and lose their state. The
  // previous render's record is retired here (releasing its delegation-root
  // claim and making its returned disposer stale) rather than at entry.
  const previous = activeRenders.get(container)
  activeRenders.delete(container)
  previous?.dispose()
  cleanupWatchers(container)
  container.innerHTML = ""
  // A root can be a single node, a fragment, an array, a signal binding, or
  // null/text from a component that renders nothing. Materialize through
  // toNodes so every one of those shapes mounts; applyScopeRoots alone
  // assumes a real Node and crashed on null/text/array/signal roots.
  for (const node of toNodes(realized)) {
    applyScopeRoots(node, container)
    container.appendChild(node)
  }
  attachDelegationRoot(container)
  // 根 owner 挂在容器上：重复 render 到同一容器时 dels 旧树的 cleanupWatchers
  // 也能释放上一棵树的根 owner（否则旧树的空输出组件 effect 泄漏）。
  trackCleanup(container, disposeRootOwner)

  const record = {
    dispose: (): void => {
      detachDelegationRoot(container)
      cleanupWatchers(container)
      container.innerHTML = ""
    },
  }
  activeRenders.set(container, record)

  return () => {
    // A disposer from a superseded render must not tear down the newer tree.
    if (activeRenders.get(container) !== record) return
    activeRenders.delete(container)
    record.dispose()
  }
}
