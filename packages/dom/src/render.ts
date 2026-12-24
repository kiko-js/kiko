import { isLazy, realizeLazy } from "./lazy-node"
import {
  applyScopeRoots,
  attachDelegationRoot,
  cleanupWatchers,
  detachDelegationRoot,
  trackCleanup,
} from "./jsx-runtime"
import { beginRenderScope, endRenderScope } from "@kikojs/hmr"
import { runWithOwner } from "./owner"

export function render(rootNode: Node, container: Element): () => void {
  // HMR：物化前声明渲染容器，让实例认领只作用于同一容器内的旧实例
  // （入口模块重求值重跑 render 时复用组件状态；全新 render 不抢别的树的实例）。
  //
  // 用 bundler 可静态替换的 `process.env.NODE_ENV` 守卫：生产构建下
  // begin/endRenderScope 连同 `@kikojs/hmr` 的 import 一并被 DCE，
  // 生产包不含 HMR 代码（详见 signal.ts 的同款守卫）。
  const dev = process.env.NODE_ENV !== "production"
  if (dev) beginRenderScope(container)
  // 根 owner：根组件返回 null/文本等无可挂载节点时，其内部 effect 仍能随
  // render 的 disposer 释放；节点输出的组件 owner 挂到节点上，由
  // cleanupWatchers 回收。
  const { value: root, dispose: disposeRootOwner } = runWithOwner(() => {
    try {
      return isLazy(rootNode) ? (realizeLazy(rootNode) as Node) : rootNode
    } finally {
      if (dev) endRenderScope()
    }
  })
  // If the container already hosts a kiko tree, tear down its watchers and
  // cleanups before overwriting the DOM — otherwise `innerHTML = ""` would
  // orphan watchers that still reference the old (now-detached) nodes.
  cleanupWatchers(container)
  container.innerHTML = ""
  applyScopeRoots(root, container)
  container.appendChild(root)
  attachDelegationRoot(container)
  // 根 owner 挂在容器上：重复 render 到同一容器时 dels 旧树的 cleanupWatchers
  // 也能释放上一棵树的根 owner（否则旧树的空输出组件 effect 泄漏）。
  trackCleanup(container, disposeRootOwner)

  return () => {
    detachDelegationRoot(container)
    cleanupWatchers(container)
    container.innerHTML = ""
  }
}
