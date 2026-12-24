import { Signal } from "signal-polyfill"
import type { Watcher } from "./signal"

/**
 * 节点级 watcher / cleanup 注册表（最底层，不依赖 jsx-runtime）。
 *
 * jsx-runtime 与 lazy-node 都需要注册节点清理；单独成模块避免
 * `lazy-node → jsx-runtime → lazy-node` 的循环依赖。`cleanupWatchers`
 * 沿 DOM 子树遍历，拆除挂在其上的 watcher 与 cleanup。
 */

// Track watchers per node for cleanup
const nodeWatchers = new WeakMap<Node, Set<Watcher>>()
// Track arbitrary cleanup callbacks per node (e.g. component owners, React root unmount)
const nodeCleanups = new WeakMap<Node, Set<() => void>>()

export function trackWatcher(node: Node, watcher: Watcher): void {
  let set = nodeWatchers.get(node)
  if (!set) {
    set = new Set()
    nodeWatchers.set(node, set)
  }
  set.add(watcher)
}

/** Register a cleanup callback invoked when `cleanupWatchers` reaches this node. */
export function trackCleanup(node: Node, fn: () => void): void {
  let set = nodeCleanups.get(node)
  if (!set) {
    set = new Set()
    nodeCleanups.set(node, set)
  }
  set.add(fn)
}

export function cleanupWatchers(root: Node): void {
  const stack: Node[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()!
    const cleanupSet = nodeCleanups.get(node)
    if (cleanupSet) {
      for (const fn of cleanupSet) {
        try {
          fn()
        } catch {
          // cleanup errors must not abort sibling cleanup
        }
      }
      nodeCleanups.delete(node)
    }
    const watcherSet = nodeWatchers.get(node)
    if (watcherSet) {
      for (const w of watcherSet) {
        // `watcher.unwatch()` with no args is a no-op in signal-polyfill — the
        // filter loop only removes signals passed in. Introspect the watched
        // sources and remove them explicitly so cleanup actually disconnects.
        const sources = Signal.subtle.introspectSources(w)
        if (sources.length > 0) w.unwatch(...sources)
      }
      nodeWatchers.delete(node)
    }
    for (const child of node.childNodes) stack.push(child)
  }
}
