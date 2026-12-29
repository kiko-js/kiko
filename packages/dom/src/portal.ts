import {
  attachDelegationRoot,
  cleanupWatchers,
  detachDelegationRoot,
  toNodes,
  trackCleanup,
  trackSnapshot,
  untrackSnapshot,
} from "./jsx-runtime"
import { PORTAL_MARKER } from "./markers"
import { getSSRRuntime } from "./ssr-mode"
import type { Renderable } from "./jsx-types"

/**
 * 将 `node` 渲染到 `container`（如 `document.body`），返回留在原位置的锚点注释。
 *
 * Modal / Tooltip / Dropdown 等需要脱离文档流渲染；锚点随宿主树一起 dispose，
 * 届时移入 `container` 的节点会被移除并清理内部 watcher。
 *
 * 信号子节点先经 `jsx` 创建再整体移入
 * （如 `createPortal(jsx("div", { children: sig }), document.body)`），
 * 更新与清理机制保持不变。
 */
export function createPortal(nodeArg: Renderable, container: Element): Comment {
  if (getSSRRuntime()) {
    throw new Error("createPortal is client-only and cannot be used during SSR")
  }
  const anchor = document.createComment(PORTAL_MARKER)
  // Accept the same renderable shapes as the rest of the runtime (lazy JSX,
  // fragments/arrays, strings, signal bindings, null). `toNodes` flattens
  // fragments and materialises signal bindings with their own cleanup hooks.
  const nodes = toNodes(nodeArg)
  // Dynamic roots (a signal binding, Show/For marker region) patch their node
  // list in place when they swap children. Register this portal's list so
  // syncSnapshots keeps it current; cleanup then removes the live nodes rather
  // than only the initial batch.
  trackSnapshot(nodes)
  for (const n of nodes) container.appendChild(n)
  // Portal 节点挂在宿主挂载容器之外：事件沿 container 的祖先链冒泡，
  // 不会经过任何 render/hydrate 委托根——portal 目标自身注册为委托根。
  attachDelegationRoot(container)
  trackCleanup(anchor, () => {
    detachDelegationRoot(container)
    for (const n of nodes) {
      cleanupWatchers(n)
      if (n.parentNode === container) container.removeChild(n)
    }
    untrackSnapshot(nodes)
  })
  return anchor
}
