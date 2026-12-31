import {
  KikoLazy,
  adoptOrRejectPendingAnchors,
  createPendingAnchor,
  isLazy,
  isLazyPromise,
  propagatePendingAnchors,
  realizeLazy,
} from "./lazy-node"
import { assertRenderableChild, isIterableChild } from "./children"
import type { Renderable } from "./jsx-types"
import {
  hasInnerHTMLProp,
  innerHTMLContent,
  normalizeClassValue,
  resolveEventHandler,
} from "./props"
import { isSignal, watchSignal, watchSignals } from "./signal"
import type { WatchableSignal } from "./signal"
import { cleanupWatchers, trackCleanup, trackWatcher } from "./cleanup-registry"
import { attachOwnerCleanup, getCurrentOwner, runWithOwner } from "./owner"
import {
  createScopeAttr,
  createSheet,
  rewriteScopedCss,
  supportsConstructable,
  adoptSheet,
  unadoptSheet,
} from "./style"
import {
  attrNameFor,
  collectAsyncAnchor,
  datasetObjectEntries,
  extractCssText,
  isPromiseLike,
  normalizeAttrKey,
  styleObjectEntries,
  SVG_TAGS,
} from "./shared"
import { SCOPE_ANCHOR_PREFIX, STYLE_ANCHOR_TEXT } from "./markers"
import { getSSRRuntime } from "./ssr-mode"
import {
  adoptComponentRef,
  hydrateFragment,
  hydrateJsx,
  hydrateStyle,
  isHydrating,
} from "./hydrate"

export type Props = Record<string, unknown> & { children?: unknown }
export type Component<P = Props> = (props: P) => Renderable
export type AsyncComponent<P = Props> = (props?: P) => Promise<Renderable>

export type { JSX, Renderable } from "./jsx-types"

// Sheets owned by scoped-style anchors, so a re-inserted anchor (Show/For
// remount after cleanup) re-adopts its sheet instead of silently losing css.
const scopeSheets = new WeakMap<Node, CSSStyleSheet>()
// Accounting set so `isAdopted` is O(1) instead of an O(n) linear scan over
// `document.adoptedStyleSheets` (which would make many `<Style>` sheets O(n²)).
const adoptedSheets = new WeakSet<CSSStyleSheet>()

// ---------------------------------------------------------------------------
// Event delegation
//
// Bubbling events are dispatched through ONE listener per mount root
// (render/hydrate container, portal target) instead of one per element.
// Handlers live in `delegatedHandlers`; the shared dispatcher walks upward
// from `event.target`, so only kiko-managed elements under a registered root
// ever see events — foreign DOM captures nothing, and `detachDelegationRoot`
// (called on dispose) stops observation entirely. Nested roots dedupe through
// `invokedHandlers` so an element's handler fires once per event regardless
// of how many roots its propagation path crosses. Non-bubbling types (focus,
// blur, scroll, load, …) keep direct per-element listeners.

const DELEGATED_EVENTS: Record<string, true> = {
  beforeinput: true,
  change: true,
  click: true,
  contextmenu: true,
  dblclick: true,
  focusin: true,
  focusout: true,
  input: true,
  keydown: true,
  keypress: true,
  keyup: true,
  mousedown: true,
  mousemove: true,
  mouseout: true,
  mouseover: true,
  mouseup: true,
  pointercancel: true,
  pointerdown: true,
  pointermove: true,
  pointerout: true,
  pointerover: true,
  pointerup: true,
  submit: true,
  touchcancel: true,
  touchend: true,
  touchmove: true,
  touchstart: true,
  wheel: true,
}

const delegatedHandlers = new WeakMap<Element, Map<string, EventListener>>()
// Refcount, not a set: the same node can be registered by several owners
// (e.g. a render container that is also a portal target, or one target
// shared by two portals). Each owner detaches independently; listeners must
// survive until the LAST owner lets go.
const delegationRoots = new WeakMap<Node, number>()
const invokedHandlers = new WeakMap<Event, Set<Element>>()

function dispatchDelegated(event: Event): void {
  const type = event.type
  let invoked = invokedHandlers.get(event)
  if (!invoked) {
    invoked = new Set()
    invokedHandlers.set(event, invoked)
  }
  let node = event.target as Node | null
  while (node) {
    const fn = delegatedHandlers.get(node as Element)?.get(type)
    if (fn && !invoked.has(node as Element)) {
      invoked.add(node as Element)
      // Our own bubble walk runs *after* the root listener already fired, so
      // it must emulate stopImmediatePropagation itself. Browsers fold that
      // call into `cancelBubble`, but some DOM implementations (happy-dom)
      // keep a private flag that `cancelBubble` never exposes. Intercept the
      // call during this handler (own-property shadows the prototype) so
      // stopping works everywhere, then remove the override afterwards.
      let immediateStopped = false
      const originalStopImmediate = event.stopImmediatePropagation
      const patched = patchStopImmediatePropagation(event, () => {
        immediateStopped = true
        originalStopImmediate.call(event)
      })
      // Delegated handlers run after the event reached the mount root, so
      // `event.currentTarget` would otherwise be the root (or null) instead of
      // the element that owns this handler. Shadow it for the handler call and
      // restore afterwards (also when the handler throws).
      const restoreCurrentTarget = patchCurrentTarget(event, node as Element)
      try {
        fn.call(node, event)
      } finally {
        restoreCurrentTarget()
        if (patched) restoreStopImmediatePropagation(event)
      }
      // stopPropagation / stopImmediatePropagation end the walk, matching
      // native bubble semantics.
      if (immediateStopped || event.cancelBubble) return
    }
    node = node.parentNode
  }
}

function patchStopImmediatePropagation(event: Event, replacement: () => void): boolean {
  if (typeof event.stopImmediatePropagation !== "function") return false
  try {
    ;(event as unknown as { stopImmediatePropagation: () => void }).stopImmediatePropagation =
      replacement
    return (
      (event as unknown as { stopImmediatePropagation: () => void }).stopImmediatePropagation ===
      replacement
    )
  } catch {
    return false
  }
}

function restoreStopImmediatePropagation(event: Event): void {
  try {
    // Dropping the own property uncovers the prototype's original method.
    delete (event as unknown as { stopImmediatePropagation?: () => void }).stopImmediatePropagation
  } catch {
    // Non-configurable event: leave it as-is.
  }
}

/**
 * Temporarily shadow `event.currentTarget` with the element that owns the
 * delegated handler. Returns a restore callback; a non-configurable event (or
 * one with an own `currentTarget` we cannot replace) leaves the original in
 * place instead of throwing.
 */
function patchCurrentTarget(event: Event, currentTarget: Element): () => void {
  const own = Object.getOwnPropertyDescriptor(event, "currentTarget")
  try {
    Object.defineProperty(event, "currentTarget", {
      configurable: true,
      enumerable: own?.enumerable ?? false,
      get: () => currentTarget,
    })
  } catch {
    return () => {}
  }
  return () => {
    try {
      if (own) Object.defineProperty(event, "currentTarget", own)
      else delete (event as unknown as { currentTarget?: unknown }).currentTarget
    } catch {
      // Non-configurable event: leave it shadowed (best effort).
    }
  }
}

/** Register `container` as a delegation root (refcounted, idempotent per owner). */
export function attachDelegationRoot(container: Node): void {
  const count = delegationRoots.get(container) ?? 0
  if (count === 0) {
    for (const type of Object.keys(DELEGATED_EVENTS))
      container.addEventListener(type, dispatchDelegated)
  }
  delegationRoots.set(container, count + 1)
}

/** Release one owner's claim on `container`; listeners go when the last owner detaches. */
export function detachDelegationRoot(container: Node): void {
  const count = delegationRoots.get(container) ?? 0
  if (count <= 1) {
    if (count === 1) delegationRoots.delete(container)
    for (const type of Object.keys(DELEGATED_EVENTS))
      container.removeEventListener(type, dispatchDelegated)
    return
  }
  delegationRoots.set(container, count - 1)
}

function setDelegatedHandler(el: Element, type: string, fn: EventListener): void {
  let map = delegatedHandlers.get(el)
  if (!map) {
    map = new Map()
    delegatedHandlers.set(el, map)
  }
  map.set(type, fn)
}

function deleteDelegatedHandler(el: Element, type: string): void {
  const map = delegatedHandlers.get(el)
  if (!map) return
  map.delete(type)
  if (map.size === 0) delegatedHandlers.delete(el)
}

export { cleanupWatchers, trackCleanup, trackWatcher }
export { attachOwnerCleanup, getCurrentOwner, runWithOwner }

// Scoped-style anchors are comment nodes whose text carries the scope attr
// (`kiko-scope:data-kiko-v1`). The scope ROOT is the nearest ancestor element
// of the anchor, so the attribute is applied when the anchor is inserted.

function scopeAttrOf(node: Node): string | null {
  const text = node.textContent ?? ""
  return text.startsWith(SCOPE_ANCHOR_PREFIX) ? text.slice(SCOPE_ANCHOR_PREFIX.length) : null
}

/**
 * Apply the scope attribute to `parent` for every scoped-style anchor inside
 * `child` (the anchor itself, or anchors flattened out of a fragment). Must
 * run before the node is moved so fragment children are still inspectable.
 * Vue stamps every element via its compiler; kiko has no compiler, so the
 * scope attribute lands on the single containing element and the rewritten
 * css matches its descendants — reactive swaps are covered for free.
 */
export function applyScopeRoots(child: Node, parent: Node): void {
  if (child.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
    for (const c of Array.from(child.childNodes)) applyScopeRoots(c, parent)
    return
  }
  const attr = scopeAttrOf(child)
  if (attr === null || parent.nodeType !== Node.ELEMENT_NODE) {
    // A plain DocumentFragment is a temporary container (control-flow
    // branches, Style's fallback fragment) that is later inserted into an
    // element; the scope attribute is applied when that final insertion calls
    // applyScopeRoots again. Only warn for real roots with no ancestor element
    // (Document / ShadowRoot) so Show/For remounts don't emit false warnings.
    // A ShadowRoot is a DocumentFragment with a `host`, but it IS a final
    // scope root (has no ancestor element), so keep warning for it.
    const isTemporaryFragment =
      parent.nodeType === Node.DOCUMENT_FRAGMENT_NODE && !("host" in parent)
    if (attr !== null && parent.nodeType !== Node.ELEMENT_NODE && !isTemporaryFragment) {
      console.warn(
        `[kiko] <Style> at fragment root has no ancestor element to scope; ` +
          `scoped CSS won't apply. Wrap <Style> in an element or use <Style global>.`,
      )
    }
    return
  }
  const host = parent as Element
  if (!host.hasAttribute(attr)) host.setAttribute(attr, "")
  // Re-adopt the sheet when the anchor was inserted after its subtree was
  // cleaned up (e.g. a Show branch that unmounted and remounted).
  const sheet = scopeSheets.get(child)
  if (sheet !== undefined && !isAdopted(sheet)) {
    adoptSheet(sheet, document)
    adoptedSheets.add(sheet)
    trackCleanup(child, () => {
      adoptedSheets.delete(sheet)
      unadoptSheet(sheet, document)
    })
  }
}

function isAdopted(sheet: CSSStyleSheet): boolean {
  return adoptedSheets.has(sheet)
}

/**
 * Hydration-era placeholder (hydrate.ts `PendingNode`): a node whose SSR
 * output was never rendered, swapped into the live tree after hydration
 * finished. It carries a `rebuild()` closure producing the real node —
 * falling through to the text fallback would stringify it as
 * "[object Object]". Duck-typed (not `instanceof`) to avoid a jsx-runtime
 * → hydrate import cycle, mirroring `isSignal`'s cross-copy tolerance.
 * Anything else reaching here with a `rebuild` function was already garbage
 * as text, so treating it as a node is strictly an improvement.
 */
function takeRebuild(value: unknown): (() => unknown) | null {
  if (value !== null && (typeof value === "object" || typeof value === "function")) {
    const rebuild = (value as { rebuild?: unknown }).rebuild
    if (typeof rebuild === "function") return rebuild as () => unknown
  }
  return null
}

export function toNodes(value: unknown): Node[] {
  // 节点/数组里可能还有由急切 JSX 构建出的、待 Suspend 接管的 lazy promise
  // 占位锚点：在收集窗口内迁入当前集合；在 Suspend 之外消费则保持原报错。
  adoptOrRejectPendingAnchors(value)
  if (isLazy(value)) return toNodes(realizeLazy(value))
  if (value == null || value === false || value === true) return []
  if (isPromiseLike(value)) {
    const anchor = collectAsyncAnchor(value)
    if (anchor !== null) return [anchor as Node]
    throw new Error("Promise rendered outside <Suspend> — wrap async components in <Suspend>")
  }
  if (isSignal(value)) return materializeSignal(value as WatchableSignal<unknown>)
  if (value instanceof Node) {
    // DocumentFragment 插入时会把子节点交给父节点、自身清空,不能作为"单个可
    // 追踪节点"进入分支/条目快照——否则该分支换出时 `removeChild(空 fragment)`
    // 会抛 NotFoundError(For 协调的 insertBefore 同理)。展平为子节点,与
    // createPortal(portal.ts)及下面的数组分支保持一致。
    if (value.nodeType === Node.DOCUMENT_FRAGMENT_NODE) return Array.from(value.childNodes)
    return [value]
  }
  if (Array.isArray(value)) {
    const out: Node[] = []
    // Flatten recursively without staging items in a temporary fragment:
    // appending an already-mounted Node to a fragment would move it out of
    // its parent, and the subsequent swap's removeChild(old) would throw (or
    // clean up a live binding). Each item resolves to its own nodes in place.
    for (const c of value) out.push(...toNodes(c))
    return out
  }
  if (isIterableChild(value)) {
    const out: Node[] = []
    for (const c of value) out.push(...toNodes(c))
    return out
  }
  const rebuildValue = takeRebuild(value)
  if (rebuildValue) return toNodes(rebuildValue())
  assertRenderableChild(value)
  return [document.createTextNode(String(value))]
}

/**
 * Materialize a signal value as a marker-anchored binding without a parent.
 * Used when a signal appears inside a value that is built with `toNodes`
 * (arrays, control-flow branches). The binding lives on the marker, so
 * `cleanupWatchers` on the surrounding snapshot disposes it; the watcher's
 * permanent dispose prevents queued microtasks from re-arming after cleanup.
 */
function materializeSignal(signal: WatchableSignal<unknown>): Node[] {
  const marker = document.createComment("")
  let current = toNodes(signal.get())
  // Snapshot registration happens before the nodes are inserted by the
  // caller; nested control-flow swaps need this array to be patchable.
  trackSnapshot(current)
  const watcher = watchSignal(signal, () => {
    current = swapNodes(marker, current, toNodes(signal.get()))
  })
  trackWatcher(marker, watcher)
  return [marker, ...current]
}

/**
 * 活快照注册表:节点 → 依赖该节点的快照数组(当前分支、静态缓存、For 条目
 * 节点、signal 子节点快照等)。
 *
 * 嵌套控制流换出会令外层数组过期:外层持有已随内层换出而移除的节点
 * (`removeChild` 抛 NotFoundError),又漏掉内层新换入的节点(换出后残留)。
 * 每次 swap 时按被移除的节点反查所有持有它们的数组,把旧节点段原地替换为
 * `next`——数组以原对象注册,所有别名(closure 缓存 / branch-manager)同步可见。
 *
 * 排除 `old`(本次被换出的数组本身,静态换出后还要还魂)与 `next`(目标数组)。
 * 返回被补丁的数组个数:0 表示没有任何宿主快照持有 `old`。
 */
const nodeSnapshots = new WeakMap<Node, Set<Node[]>>()

/** 把 arr 登记到每个节点的依赖集合(节点 → 持有它的数组) */
function linkSnapshot(arr: Node[], nodes: readonly Node[]): void {
  for (const n of nodes) {
    let set = nodeSnapshots.get(n)
    if (!set) {
      set = new Set()
      nodeSnapshots.set(n, set)
    }
    set.add(arr)
  }
}

export function trackSnapshot(nodes: Node[]): void {
  linkSnapshot(nodes, nodes)
}

export function untrackSnapshot(nodes: Node[]): void {
  for (const n of nodes) {
    const set = nodeSnapshots.get(n)
    if (!set) continue
    set.delete(nodes)
    if (set.size === 0) nodeSnapshots.delete(n)
  }
}

export function syncSnapshots(old: Node[], next: Node[], marker?: Node): number {
  if (old.length === 0) {
    if (next.length === 0 || !marker) return 0
    // 空区域变非空:外层快照(Show 静态分支 / For 条目 / signal 子节点等)里
    // 只登记了本控制流的 marker,新节点没有可反查的旧节点。按 marker 找回
    // 所有持有它的宿主快照,把 next 插到 marker 之后——否则这些快照停留在
    // 「只有 marker」的状态,外层换出/清理时会漏掉后续填入的节点。
    const set = nodeSnapshots.get(marker)
    if (!set) return 0
    let patched = 0
    for (const arr of set) {
      if (arr === old || arr === next) continue
      const idx = arr.indexOf(marker)
      if (idx === -1 || arr.lastIndexOf(marker) !== idx) continue
      arr.splice(idx + 1, 0, ...next)
      linkSnapshot(arr, next)
      patched++
    }
    return patched
  }
  // 收集期先做长度过滤:hits ≤ arr.length,装不下整批 old 的数组必然
  // 拒绝,提前跳过(For 协调时数千条目数组否则全部进 targets 再被全扫)。
  // oldSet 延迟到确有 target 再分配:顶层无嵌套翻转时 targets 恒空,
  // 省掉每次 swap 一个 O(|old|) 的 Set。
  const targets = new Set<Node[]>()
  const oldLen = old.length
  for (const n of old) {
    const set = nodeSnapshots.get(n)
    if (!set) continue
    for (const a of set) {
      if (a !== old && a !== next && a.length >= oldLen) targets.add(a)
    }
  }
  if (targets.size === 0) return 0
  const oldSet = new Set(old)
  let patched = 0
  for (const arr of targets) {
    if (oldLen === 1) {
      // 单节点快路径(嵌套翻转最常见的内层单文本/单节点形态):原生
      // indexOf/lastIndexOf 一趟完成定位与全包含验证,省掉两趟解释执行的
      // Set.has 扫描。lastIndexOf !== idx 即宿主内重复出现,与两趟版
      // hits(2) !== oldLen 同语义拒绝。
      const target = old[0] as Node
      const idx = arr.indexOf(target)
      if (idx !== -1 && arr.lastIndexOf(target) === idx) {
        arr.splice(idx, 1, ...next)
        linkSnapshot(arr, next)
        patched++
      }
      continue
    }
    // 只补丁「全包含」old 的数组:外层展平快照必然持有本批全部节点;
    // 只持有子集的数组(条目内 signal 快照等)有自己的 marker 边界,
    // 整批替换会把无关节点灌进去。先数命中再决定,避免误伤。
    let hits = 0
    for (const n of arr) {
      if (oldSet.has(n)) hits++
    }
    if (hits !== old.length) continue
    // 一个构造的节点在宿主数组里是连续段:首段换入 next,
    // 后续(不应出现的)残留段只删不插,避免同批节点出现两次。
    let i = 0
    let placed = false
    while (i < arr.length) {
      const head = arr[i] as Node
      if (!oldSet.has(head)) {
        i++
        continue
      }
      let j = i
      while (j < arr.length && oldSet.has(arr[j] as Node)) j++
      if (placed) {
        arr.splice(i, j - i)
      } else {
        arr.splice(i, j - i, ...next)
        i += next.length
        placed = true
      }
    }
    // 补丁把 next 段灌进了 arr:只需把 arr 链到 next 节点上(未改动的
    // 元素在整段初登记/上次补丁时已链接;被换下的旧节点残留条目无害,
    // 后续反查会因不全包含而拒绝)。不重登记则第二次内层换出按新节点
    // 反查漏掉本宿主,外层快照再度过期(内层连翻两次即复现)。
    linkSnapshot(arr, next)
    patched++
  }
  return patched
}

/**
 * Replace `old` nodes (siblings after `marker`) with `next`, cleaning up
 * watchers/cleanups on the removed nodes. Returns `next`. No-op if `marker`
 */
export function swapNodes(marker: Node, old: Node[], next: Node[]): Node[] {
  trackSnapshot(next)
  // 先补丁后动 DOM:宿主快照(swapBranch 的 old / For 条目)可能正持有本批
  // 被移除的节点,替换后它们的 removeChild 才不会踩到已脱离的节点。
  const patched = syncSnapshots(old, next, marker)
  const parent = marker.parentNode
  if (!parent) {
    // 区域被祖先保留(如外层 Show 静态分支换出):祖先快照已被补丁为 next,
    // 回插时会带回它——next 不能清理;signal 子节点无静态缓存,old 清掉。
    // old 非空却无任何宿主快照接管 → 构造已无人持有,按死亡处理丢弃 next;
    // old 为空(尚无内容)无法判定归属,保留给 branch-manager 的 cleanup 兜底。
    const nextSet = new Set(next)
    const oldSet = new Set(old)
    for (const n of old) {
      if (!nextSet.has(n)) cleanupWatchers(n)
    }
    untrackSnapshot(old)
    if (old.length > 0 && patched === 0) {
      for (const n of next) {
        if (!oldSet.has(n)) cleanupWatchers(n)
      }
      untrackSnapshot(next)
    }
    return next
  }
  const nextSet = new Set(next)
  for (const n of old) {
    // A node present in both snapshots is being reused: keep its DOM identity
    // and its watcher/cleanup registrations. This also covers a signal child
    // resolving to an already-mounted node.
    if (nextSet.has(n)) continue
    cleanupWatchers(n)
    if (n.parentNode === parent) parent.removeChild(n)
  }
  untrackSnapshot(old)
  placeNodesAfterMarker(marker, parent, old, next)
  return next
}

/**
 * Position `next` in the region immediately after `marker` while preserving
 * the relative order of reused nodes. `old` is the previous snapshot;
 * `end` is the first sibling after that region that does not belong to it.
 * Walking backwards with a moving ref both reorders and inserts in O(next).
 */
function placeNodesAfterMarker(
  marker: Node,
  parent: Node,
  old: readonly Node[],
  next: readonly Node[],
): void {
  const oldSet = new Set(old)
  let end = marker.nextSibling
  while (end && oldSet.has(end)) end = end.nextSibling
  let ref: Node | null = end
  for (let i = next.length - 1; i >= 0; i--) {
    const node = next[i] as Node
    applyScopeRoots(node, parent)
    if (node.parentNode !== parent || node.nextSibling !== ref) parent.insertBefore(node, ref)
    ref = node
  }
}

/**
 * 分支换出/换入。`retainOld` 为 true 时旧分支只从 DOM 移除、保留
 * watcher/cleanup——用于 Show/Suspend/ErrorBoundary 的静态分支（同一批节点
 * 可能再次换入，cleanupWatchers 会删除其 watcher 集，导致重挂载后内部信号
 * 绑定"死亡"）。为 false 时与 `swapNodes` 相同（完整清理）。
 */
export function swapBranch(marker: Node, old: Node[], next: Node[], retainOld: boolean): Node[] {
  trackSnapshot(next)
  const patched = syncSnapshots(old, next, marker)
  const parent = marker.parentNode
  if (!parent) {
    // 同 swapNodes 的 detached 分支:祖先快照已补丁为 next。old 按保留语义
    // 处理(静态分支还魂依赖其节点存活);无宿主接管则视为死亡,丢弃 next。
    const nextSet = new Set(next)
    const oldSet = new Set(old)
    if (retainOld) {
      // 保留:old 可能仍是静态缓存/祖先保留数组引用的一部分,原样留在注册表
    } else {
      for (const n of old) {
        if (!nextSet.has(n)) cleanupWatchers(n)
      }
      untrackSnapshot(old)
    }
    if (!retainOld && old.length > 0 && patched === 0) {
      for (const n of next) {
        if (!oldSet.has(n)) cleanupWatchers(n)
      }
      untrackSnapshot(next)
    }
    return next
  }
  const nextSet = new Set(next)
  for (const n of old) {
    if (!retainOld && nextSet.has(n)) continue
    if (n.parentNode === parent) parent.removeChild(n)
    if (!retainOld) cleanupWatchers(n)
  }
  if (!retainOld) untrackSnapshot(old)
  placeNodesAfterMarker(marker, parent, old, next)
  return next
}
function appendChild(parent: Node, child: unknown): void {
  if (isLazy(child)) {
    // Top-level JSX (outside any component) realizes its children before
    // render() establishes a root owner. A component returning only text/null
    // has no node of its own to anchor its owner, so without a parent owner
    // its effects would be disposed the instant the component body returns.
    // Give such a child a transient owner and anchor it to the containing
    // element's cleanup instead.
    if (
      getCurrentOwner() === null &&
      child.owner == null &&
      parent.nodeType === Node.ELEMENT_NODE
    ) {
      const { value, dispose } = runWithOwner(() => realizeLazy(child))
      trackCleanup(parent, dispose)
      appendChild(parent, value)
      return
    }
    appendChild(parent, realizeLazy(child))
    return
  }
  if (child == null || child === false || child === true) return
  if (isPromiseLike(child)) {
    const anchor = collectAsyncAnchor(child)
    if (anchor !== null) {
      parent.appendChild(anchor as Node)
      return
    }
    // 嵌套的 async 组件 promise 由急切 JSX 在 Suspend 求值前构建：先挂占位
    // 锚点，等外层 Suspend 接管；原始 promise 仍保持立即报错。
    if (isLazyPromise(child)) {
      parent.appendChild(createPendingAnchor(parent, child))
      return
    }
    throw new Error("Promise rendered outside <Suspend> — wrap async components in <Suspend>")
  }

  if (isSignal(child)) {
    const signal = child as WatchableSignal<unknown>
    const marker = document.createComment("")
    parent.appendChild(marker)
    let current = toNodes(signal.get())
    // Snapshot the marker's current sibling once: insertBefore(n, ref) keeps
    // insertion order. Re-reading marker.nextSibling each iteration would
    // place each node before the previous one, reversing the array.
    const ref = marker.nextSibling
    for (const n of current) {
      applyScopeRoots(n, parent)
      parent.insertBefore(n, ref)
    }
    // 首次插入不走 swapNodes,快照在此登记,嵌套控制流换出时才能被补丁
    trackSnapshot(current)

    const render = (): void => {
      current = swapNodes(marker, current, toNodes(signal.get()))
    }

    // watchSignal 保证 re-arm:渲染抛错(如 Promise 渲染到 Suspend 外)后
    // 绑定不会永久失效
    const watcher = watchSignal(signal, render)
    trackWatcher(marker, watcher)
    return
  }

  if (typeof child === "string" || typeof child === "number") {
    parent.appendChild(document.createTextNode(String(child)))
    return
  }
  if (Array.isArray(child)) {
    for (const c of child) appendChild(parent, c)
    return
  }
  if (isIterableChild(child)) {
    for (const c of child) appendChild(parent, c)
    return
  }
  if (child instanceof Node) {
    applyScopeRoots(child, parent)
    parent.appendChild(child)
    propagatePendingAnchors(parent, child)
    return
  }
  const rebuildChild = takeRebuild(child)
  if (rebuildChild) {
    appendChild(parent, rebuildChild())
    return
  }
  assertRenderableChild(child)
  parent.appendChild(document.createTextNode(String(child)))
}

const SVG_NS = "http://www.w3.org/2000/svg"
const XLINK_NS = "http://www.w3.org/1999/xlink"
const XML_NS = "http://www.w3.org/XML/1998/namespace"

// Attributes rendered as presence/absence (empty string) rather than their value.
const BOOLEAN_ATTRS = new Set([
  "allowfullscreen",
  "async",
  "autofocus",
  "autoplay",
  "controls",
  "default",
  "defer",
  "disabled",
  "formnovalidate",
  "hidden",
  "inert",
  "ismap",
  "itemscope",
  "loop",
  "multiple",
  "muted",
  "nomodule",
  "novalidate",
  "open",
  "playsinline",
  "readonly",
  "required",
  "reversed",
  "truespeed",
])

type StyledElement = HTMLElement | SVGElement

function applyStyle(el: StyledElement, value: unknown): void {
  if (typeof value === "string") {
    el.setAttribute("style", value)
    return
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [prop, cssValue] of styleObjectEntries(value as Record<string, unknown>)) {
      el.style.setProperty(prop, cssValue)
    }
  }
}

function applyDataset(el: StyledElement, value: unknown): void {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [name, attrValue] of datasetObjectEntries(value as Record<string, unknown>)) {
      el.setAttribute(name, attrValue)
    }
  }
}

/**
 * `checked` / `selected` are IDL boolean properties. Assign the property (so
 * form state / option selection actually changes) and keep the attribute in
 * sync so `outerHTML` and SSR-equivalent markup agree with the live state.
 */
function applyBooleanIDL(el: StyledElement, key: "checked" | "selected", value: unknown): void {
  const on = Boolean(value)
  if (on) el.setAttribute(key, "")
  else el.removeAttribute(key)
  try {
    if (key in el) (el as unknown as Record<string, unknown>)[key] = on
  } catch {
    // Readonly IDL on an unusual element: the attribute is already synced.
  }
}

// Apply a concrete (non-signal) value for one prop key.
function applyProp(el: StyledElement, key: string, value: unknown): void {
  key = normalizeAttrKey(key)
  // class/className normalize strings, nested arrays and truthy-key objects
  // to one space-separated string — identical to SSR serializeAttr.
  if (key === "class") {
    const cls = normalizeClassValue(value)
    if (cls === "") el.removeAttribute("class")
    else el.setAttribute("class", cls)
    return
  }
  // raw HTML slot: client assigns the IDL innerHTML property (never an
  // attribute); jsx() skips children when the prop is declared.
  if (key === "innerHTML") {
    el.innerHTML = innerHTMLContent(value)
    return
  }
  if (key === "style") {
    applyStyle(el, value)
    return
  }
  if (key === "dataset") {
    applyDataset(el, value)
    return
  }
  if (key === "checked" || key === "selected") {
    applyBooleanIDL(el, key, value)
    return
  }

  if (BOOLEAN_ATTRS.has(key)) {
    if (value === false || value == null) el.removeAttribute(key)
    else el.setAttribute(key, "")
    return
  }

  // Event-handler props are `on*`: a function is installed, anything else
  // (notably `null`/`undefined` used to clear a handler) must not fall through
  // to the attribute path and emit a bogus `on-click` attribute.
  if (key.startsWith("on")) {
    if (typeof value !== "function") return
    const info = resolveEventHandler(key)
    if (!info) return
    // `onClickCapture` → type "click", capture phase. Capture handlers stay
    // direct native listeners: they are rare, and delegation cannot reproduce
    // exact capture semantics (top-down order + stopPropagation cutting the
    // walk before target) without a second listener set per root.
    // Custom events keep their casing (`onMyEvent` → "MyEvent") and never
    // enter the delegation table; only known built-in events delegate.
    const { type, capture } = info
    if (!capture && DELEGATED_EVENTS[type]) {
      setDelegatedHandler(el, type, value as EventListener)
    } else {
      const fn = value as EventListener
      el.addEventListener(type, fn, capture)
      // Direct (capture / non-bubbling) listeners are not tracked in the
      // delegation WeakMap, so node cleanup must remove them explicitly.
      trackCleanup(el, () => el.removeEventListener(type, fn, capture))
    }
    return
  }

  // `key in el` is true for IDL properties (id, value, className, ...);
  // assigning via the property keeps form state and reflection in sync. Some
  // IDL props are readonly (notably SVG animated lengths like `width`/`cx`/
  // `r`); fall back to the attribute when assignment throws, preserving the
  // original (spec-correct) casing. Unknown keys use the attribute directly;
  // camelCase → kebab-case so SVG presentation attrs (`strokeWidth` →
  // `stroke-width`) land on the right DOM attribute name.
  if (key in el) {
    const host = el as unknown as Record<string, unknown>
    if (value == null) {
      // IDL 属性赋 null/undefined 会被 WebIDL 转成 "null"/"undefined" 字符串
      // （如 <input value={undefined}> 会显示 "undefined"）；移除属性回退默认值
      el.removeAttribute(key)
      return
    }
    try {
      host[key] = value
    } catch {
      el.setAttribute(key, String(value))
    }
  } else {
    // 与 SSR 共用同一份映射（className / aria* / IDL 小写 / SVG 大小写）。
    const name = attrNameFor(key, el.namespaceURI === SVG_NS ? "svg" : "html")
    const text = value == null ? "" : String(value)
    if (name.startsWith("xlink:")) el.setAttributeNS(XLINK_NS, name, text)
    else if (name.startsWith("xml:")) el.setAttributeNS(XML_NS, name, text)
    else el.setAttribute(name, text)
  }
}

export function setRef(el: StyledElement, value: unknown): void {
  if (typeof value === "function") {
    const refFn = value as (el: StyledElement) => void | (() => void)
    const cleanup = refFn(el)
    if (typeof cleanup === "function") {
      trackCleanup(el, cleanup)
    }
    return
  }
  if (value && typeof value === "object" && "current" in value) {
    const refObj = value as { current: StyledElement | null }
    refObj.current = el
    // Clear on node cleanup only if the ref still points at this element (a
    // later ref assignment must not be wiped by an older node's cleanup).
    trackCleanup(el, () => {
      if (refObj.current === el) refObj.current = null
    })
  }
}

export function setProp(el: StyledElement, key: string, value: unknown): void {
  if (key === "children" || key === "key") return

  if (key === "ref") {
    setRef(el, value)
    return
  }

  // Normalize `className` to the DOM `class` attribute/property.
  if (key === "className") {
    setProp(el, "class", value)
    return
  }

  if (isSignal(value)) {
    const signal = value as WatchableSignal<unknown>

    // State carried across updates so event listeners and style/dataset
    // properties replace rather than accumulate. Without this, each signal
    // change would addEventListener again (leak + double-fire), leave stale CSS
    // properties on the element, or keep removed data-* attributes around.
    let prevHandler: { type: string; fn: EventListener; capture: boolean } | null = null
    let handlerCleanupTracked = false
    let prevStyleKeys: string[] | null = null
    let prevDatasetKeys: string[] | null = null

    const removeCurrentHandler = (): void => {
      if (!prevHandler) return
      el.removeEventListener(prevHandler.type, prevHandler.fn, prevHandler.capture)
      prevHandler = null
    }

    // One cleanup per signal-bound handler prop: direct listeners are not in
    // the delegation WeakMap, so node cleanup must remove whichever listener is
    // installed at that time (replacements reuse the same cleanup).
    const ensureHandlerCleanup = (): void => {
      if (handlerCleanupTracked) return
      handlerCleanupTracked = true
      trackCleanup(el, removeCurrentHandler)
    }

    const apply = (): void => {
      const v = signal.get()
      if (key === "style") {
        if (typeof v === "string") {
          el.setAttribute("style", v)
          prevStyleKeys = null
        } else if (v && typeof v === "object" && !Array.isArray(v)) {
          const entries = styleObjectEntries(v as Record<string, unknown>)
          const newKeys = entries.map(([name]) => name)
          if (prevStyleKeys) {
            const newSet = new Set(newKeys)
            for (const k of prevStyleKeys) if (!newSet.has(k)) el.style.removeProperty(k)
          }
          for (const [name, cssValue] of entries) el.style.setProperty(name, cssValue)
          prevStyleKeys = newKeys
        } else {
          el.removeAttribute("style")
          prevStyleKeys = null
        }
        return
      }
      if (key === "dataset") {
        if (v && typeof v === "object" && !Array.isArray(v)) {
          const entries = datasetObjectEntries(v as Record<string, unknown>)
          const newKeys = entries.map(([name]) => name)
          if (prevDatasetKeys) {
            const newSet = new Set(newKeys)
            for (const k of prevDatasetKeys) if (!newSet.has(k)) el.removeAttribute(k)
          }
          for (const [name, attrValue] of entries) el.setAttribute(name, attrValue)
          prevDatasetKeys = newKeys
        } else {
          if (prevDatasetKeys) for (const k of prevDatasetKeys) el.removeAttribute(k)
          prevDatasetKeys = null
        }
        return
      }
      if (key.startsWith("on")) {
        const info = resolveEventHandler(key)
        if (typeof v !== "function" || !info) {
          // Clearing a handler: remove both delegated and direct registrations
          // so the old listener does not stay active after `set(null)`.
          if (info && !info.capture && DELEGATED_EVENTS[info.type]) {
            deleteDelegatedHandler(el, info.type)
          }
          removeCurrentHandler()
          return
        }
        const { type, capture } = info
        if (!capture && DELEGATED_EVENTS[type]) {
          removeCurrentHandler()
          // Delegated handlers replace by WeakMap entry — no listener churn.
          setDelegatedHandler(el, type, v as EventListener)
          return
        }
        removeCurrentHandler()
        const fn = v as EventListener
        prevHandler = { type, fn, capture }
        el.addEventListener(type, fn, capture)
        ensureHandlerCleanup()
        return
      }
      applyProp(el, key, v)
    }

    apply()

    // watchSignal 保证 re-arm:apply 抛错后绑定不会永久失效
    const watcher = watchSignal(signal, apply)
    trackWatcher(el, watcher)
    return
  }

  applyProp(el, key, value)
}

export function jsx(tag: string | Component<any>, props: Props | null): Node
export function jsx(tag: AsyncComponent<any>, props: Props | null): Promise<Node>
export function jsx(
  tag: string | Component<any> | AsyncComponent<any>,
  props: Props | null,
): Node | Promise<Node> {
  const p = props ?? ({} as Props)

  if (isHydrating()) {
    // 水合模式下返回 PendingNode（惰性采纳），类型签名保持客户端语义
    return hydrateJsx(tag, p) as unknown as Node | Promise<Node>
  }

  const ssr = getSSRRuntime()
  if (ssr) {
    // SSR 模式下实际返回 string | Promise<string>，类型签名保持客户端语义
    return ssr.jsx(tag, p) as unknown as Node | Promise<Node>
  }

  if (typeof tag === "function") {
    // 惰性物化：组件体推迟到消费点执行（appendChild/toNodes/render/水合采纳）
    // `ref` 是 jsx 层的属性，不进入组件 props：realize 出根元素后触发
    // （与 intrinsic setRef 同一语义；转发型组件的根就是目标元素，行为等价）
    const ref = p.ref
    if (ref == null) return new KikoLazy(() => tag(p), tag, p) as unknown as Node
    const rest = { ...p } as Props
    delete rest.ref
    return new KikoLazy(() => fireComponentRef(tag(rest), ref), tag, rest) as unknown as Node
  }

  // `<style>` is the intrinsic spelling of the Style component: scoped by
  // default, `<style global>` opts into global (unscoped) css.
  if (tag === "style") {
    return Style(p as StyleProps)
  }

  const el = SVG_TAGS.has(tag) ? document.createElementNS(SVG_NS, tag) : document.createElement(tag)
  const skipChildren = hasInnerHTMLProp(p)
  for (const key of Object.keys(p)) {
    // `ref` runs after the children are appended (below) so it observes the
    // completed subtree; still synchronous during construction, before the
    // element is connected. Post-connect work belongs in `onMount`.
    if (key === "ref") continue
    setProp(el, key, p[key])
  }
  // innerHTML owns the content slot: declared → ignore children (SSR does the
  // same). This keeps client and SSR output aligned instead of appending
  // children after the raw HTML.
  if (!skipChildren) appendChild(el, p.children)
  if ("ref" in p) setRef(el, p.ref)
  return el
}

export function Fragment(props: Props): DocumentFragment {
  if (isHydrating()) return hydrateFragment(props.children) as unknown as DocumentFragment
  const ssr = getSSRRuntime()
  if (ssr) return ssr.fragment(props.children) as unknown as DocumentFragment
  const frag = document.createDocumentFragment()
  appendChild(frag, props.children)
  return frag
}

/** 组件根的 ref 触发：客户端根元素直接触发；水合期推迟到该元素采纳后。 */
function fireComponentRef(node: unknown, ref: unknown): unknown {
  if (isHydrating()) return adoptComponentRef(node, ref)
  if (node instanceof Node && node.nodeType === Node.ELEMENT_NODE) {
    setRef(node as StyledElement, ref)
    return node
  }
  if (node != null) {
    console.warn(`[kiko] ref on a component that does not return a single element is ignored`)
  }
  return node
}

export interface StyleProps {
  /** CSS text: a string, a signal of CSS text, or nested arrays of those. */
  children?: unknown
  /**
   * Opt out of scoping: adopt the css globally, without selector rewriting.
   * By default (no `global`), selectors are rewritten and scoped to the
   * nearest ancestor element — Vue-style scoped CSS.
   */
  global?: boolean
  /** CSP nonce for the fallback `<style>` element (ignored with constructable sheets). */
  nonce?: string
}

function collectCssSignals(children: unknown): WatchableSignal<unknown>[] {
  const out: WatchableSignal<unknown>[] = []
  const visit = (value: unknown): void => {
    if (value == null || value === false || value === true) return
    if (isSignal(value)) {
      out.push(value as WatchableSignal<unknown>)
      const inner = (value as WatchableSignal<unknown>).get()
      if (Array.isArray(inner)) for (const c of inner) visit(c)
      return
    }
    if (Array.isArray(value)) for (const c of value) visit(c)
  }
  visit(children)
  return out
}

/**
 * `<Style>` — a css-in-JS style element built on constructable stylesheets.
 *
 * `children` is the css text (string, signal, or arrays of those). By default
 * selectors are rewritten to match the nearest ancestor element of the style
 * anchor (the element that contains the `<Style>` in the DOM) and that element
 * gets a unique scope attribute — Vue-style scoped css without a template
 * compiler, and reactive subtrees are covered automatically because scoping
 * matches by descendant. Pass `global` to adopt the css unscoped.
 *
 * Rendering uses `new CSSStyleSheet()` + `document.adoptedStyleSheets` when
 * available (Chrome 73+, Firefox 101+, Safari 16.4+); otherwise it falls back
 * to a real `<style>` element carrying the (rewritten) css text. The returned
 * node is a comment anchor (adopted mode) or a fragment of anchor + `<style>`
 * element (fallback mode); the sheet is un-adopted when the anchor's subtree
 * is disposed via `cleanupWatchers`.
 */
export function Style(props: StyleProps): Node {
  if (isHydrating()) return hydrateStyle(props) as unknown as Node
  const ssr = getSSRRuntime()
  if (ssr) return ssr.style(props as unknown as Record<string, unknown>) as unknown as Node
  const scoped = !props.global
  const attr = scoped ? createScopeAttr() : null
  const constructable = supportsConstructable()
  // 追踪锚点始终是那个注释节点(两种模式都有),fragment 只当容器:
  // toNodes 会把 fragment 展平为子节点,watcher/cleanup 若挂在 fragment 上,
  // 换出时 cleanupWatchers(子节点) 再也够不到它(订阅泄漏)。fallback 模式下
  // 插入会搬走子节点令 fragment 变空,故 <style> 元素引用单独留存。
  const anchor: Node = document.createComment(
    scoped ? SCOPE_ANCHOR_PREFIX + attr : STYLE_ANCHOR_TEXT,
  )
  let styleEl: HTMLStyleElement | null = null
  const root: Node = constructable
    ? anchor
    : (() => {
        const frag = document.createDocumentFragment()
        frag.appendChild(anchor)
        styleEl = document.createElement("style")
        if (props.nonce) styleEl.setAttribute("nonce", props.nonce)
        frag.appendChild(styleEl)
        return frag
      })()

  const sheet = constructable ? createSheet() : null

  const render = (): void => {
    const css = extractCssText(props.children)
    const rewritten = attr === null ? css : rewriteScopedCss(css, attr)
    if (sheet !== null) {
      sheet.replaceSync(rewritten)
    } else if (styleEl !== null) {
      styleEl.textContent = rewritten
    }
  }

  render()

  if (sheet !== null) {
    scopeSheets.set(anchor, sheet)
    adoptSheet(sheet, document)
    adoptedSheets.add(sheet)
    const adopted = sheet
    trackCleanup(anchor, () => {
      adoptedSheets.delete(adopted)
      unadoptSheet(adopted, document)
    })
  }

  const signals = collectCssSignals(props.children)
  if (signals.length > 0) {
    const watcher = watchSignals(signals, render)
    trackWatcher(anchor, watcher)
  }

  return root
}

export const jsxDEV = jsx
export const jsxs = jsx
