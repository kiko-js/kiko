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
// Watcher → permanent dispose. A watcher callback that is already queued must
// not be able to re-arm after its node was cleaned up; the binding registers
// this disposer so cleanup can mark it dead before unwatching its sources.
const watcherDisposers = new WeakMap<Watcher, () => void>()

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

/**
 * Register the permanent-dispose callback for a watcher created by a binding
 * helper (`watchSignal` / `watchSignals`). `cleanupWatchers` prefers this
 * callback over introspecting sources, so an already-queued microtask cannot
 * re-arm a binding whose node has been disposed.
 */
export function registerWatcherDispose(watcher: Watcher, dispose: () => void): void {
  watcherDisposers.set(watcher, dispose)
}

function disposeWatcher(watcher: Watcher): void {
  const disposer = watcherDisposers.get(watcher)
  if (disposer !== undefined) {
    watcherDisposers.delete(watcher)
    disposer()
    return
  }
  // `watcher.unwatch()` with no args is a no-op in signal-polyfill — the
  // filter loop only removes signals passed in. Introspect the watched
  // sources and remove them explicitly so cleanup actually disconnects.
  const sources = Signal.subtle.introspectSources(watcher)
  if (sources.length > 0) watcher.unwatch(...sources)
}

export function cleanupWatchers(root: Node): void {
  const stack: Node[] = [root]
  const visited = new WeakSet<Node>()
  visited.add(root)
  // Push children present at entry, plus any children a cleanup callback
  // adds; `visited` prevents re-walking the same node twice.
  const pushChildren = (node: Node): void => {
    for (const child of node.childNodes) {
      if (visited.has(child)) continue
      visited.add(child)
      stack.push(child)
    }
  }
  while (stack.length > 0) {
    const node = stack.pop()!
    // Snapshot before running user cleanups: a cleanup callback may remove
    // child nodes, which would otherwise make the live childNodes walk skip
    // their watchers/cleanups and leak subscriptions.
    pushChildren(node)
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
      for (const w of watcherSet) disposeWatcher(w)
      nodeWatchers.delete(node)
    }
    pushChildren(node)
  }
}
