import { Signal } from "signal-polyfill"
import { adoptPendingPromiseOwners, isLazy, realizeLazy, takePendingAnchors } from "./lazy-node"
import {
  createOwner,
  getCurrentOwner,
  getOwnerErrorBoundary,
  runInOwner,
  runWithOwner,
  setOwnerErrorBoundary,
} from "./owner"
import type { AsyncErrorHandler, ComponentOwner } from "./owner"
import { isSignal, reportError, watchSignal } from "./signal"
import type { WatchableSignal } from "./signal"
import {
  applyScopeRoots,
  cleanupWatchers,
  syncSnapshots,
  toNodes,
  trackCleanup,
  trackWatcher,
} from "./jsx-runtime"
import { isPromiseLike, isTruthy, unwrap, withAsyncCollection } from "./shared"
import type { AsyncCollection, AsyncEntry } from "./shared"
import { assertReactiveSource, isReactiveNode } from "./reactive"
import type { MaybeSignal, ReactiveAccessor } from "./reactive"
import { getSSRRuntime } from "./ssr-mode"
import { createForCore } from "./for-engine"
import { createBranchManager } from "./branch-engine"
import {
  SHOW_MARKER,
  FOR_MARKER,
  ERROR_BOUNDARY_MARKER,
  SUSPEND_MARKER,
  NOSSR_MARKER,
} from "./markers"
import {
  hydrateErrorBoundary,
  hydrateFor,
  hydrateNoSSR,
  hydrateShow,
  hydrateSuspend,
  isHydrating,
} from "./hydrate"

/**
 * Structural-reactivity helpers: `Show` and `For` are optional control-flow
 * components. They build on the standard signal primitives — no extra
 * reactivity model — so the library stays 100% signal-polyfill compatible.
 *
 * Both return a `DocumentFragment` containing a comment marker followed by the
 * current content; the marker anchors reactive swaps when the bound signal
 * changes. Watchers and cleanups are tracked on the marker so `cleanupWatchers`
 * disposes them when the host subtree is torn down.
 */

/**
 * 纯函数才是渲染 thunk;带 reactive-node brand 的可调用值(accessor、store
 * 节点、router snapshot)是响应式值,不能当 thunk 调用。
 */
function isRenderThunk(value: unknown): value is () => unknown {
  return typeof value === "function" && !isReactiveNode(value)
}

// 读取 ErrorBoundary 内部信号时不把它登记为外层计算（如嵌套 ErrorBoundary
// 在外层 children thunk 里求值时）的依赖；否则内层 error.set 会让外层重跑
// thunk、重建内层边界，异步错误场景会形成无限重渲染。
const untrack: <U>(fn: () => U) => U = Signal.subtle["untrack"]

/**
 * Suspend 求值准备：把值树里（顶层 / 数组内 / 惰性组件）尚未 settle 的
 * promise 换成注释占位锚点并登记进当前异步收集窗口。元素内部嵌套的
 * promise 由 jsx-runtime / lazy-node 在同一窗口内登记并产出锚点。
 * 已 settle 的 promise 仍走 collect（同步命中缓存），由后续物化阶段替换。
 */
function prepareSuspendValue(value: unknown, collection: AsyncCollection): unknown {
  if (isLazy(value)) return prepareSuspendValue(realizeLazy(value), collection)
  if (isPromiseLike(value)) {
    const anchor = document.createComment("")
    collection.collect(value, anchor)
    return anchor
  }
  if (value instanceof Node) {
    // 急切 JSX 在 Suspend 求值前构建的嵌套元素里可能已有 lazy promise 占位
    // 锚点：迁入本代收集窗口，后面与收集到的 promise 一起原位替换。
    for (const { anchor, promise } of takePendingAnchors(value)) {
      adoptPendingPromiseOwners(promise, getCurrentOwner())
      collection.collect(promise, anchor)
    }
    return value
  }
  if (Array.isArray(value)) return value.map(item => prepareSuspendValue(item, collection))
  return value
}

/**
 * 原位替换占位锚点：把解析出的节点插到锚点位置，移除锚点，并补丁所有
 * 持有该锚点的宿主快照（signal 子节点 / 嵌套控制流分支），否则后续换出
 * 会漏掉新节点或对已移除锚点做 removeChild。
 */
function replaceAnchorNode(anchor: Node, replacement: Node[]): void {
  const parent = anchor.parentNode
  if (!parent) {
    syncSnapshots([anchor], replacement)
    cleanupWatchers(anchor)
    return
  }
  const ref = anchor.nextSibling
  for (const node of replacement) {
    applyScopeRoots(node, parent)
    parent.insertBefore(node, ref)
  }
  syncSnapshots([anchor], replacement)
  cleanupWatchers(anchor)
  parent.removeChild(anchor)
}

/**
 * 把一批异步条目解析出的节点应用到本代节点树：嵌套锚点原位替换，顶层
 * 根节点数组里的锚点按位置展开。返回新的根节点数组（没有根锚点时原数组）。
 */
function applyAnchorReplacements(
  nodes: Node[],
  entries: readonly AsyncEntry[],
  replacements: Map<AsyncEntry, Node[]>,
): Node[] {
  const rootSet = new Set(nodes)
  const rootAnchors = new Map<Node, Node[]>()
  const nestedAnchors: Array<[Node, Node[]]> = []
  for (const entry of entries) {
    const anchor = entry.anchor
    if (!(anchor instanceof Node)) continue
    const replacement = replacements.get(entry) ?? []
    if (rootSet.has(anchor) || anchor.parentNode === null) rootAnchors.set(anchor, replacement)
    else nestedAnchors.push([anchor, replacement])
  }
  for (const [anchor, replacement] of nestedAnchors) replaceAnchorNode(anchor, replacement)
  if (rootAnchors.size === 0) return nodes
  let changed = false
  const next: Node[] = []
  for (const node of nodes) {
    const replacement = rootAnchors.get(node)
    if (replacement === undefined) {
      next.push(node)
      continue
    }
    changed = true
    if (node.parentNode) node.parentNode.removeChild(node)
    syncSnapshots([node], replacement)
    cleanupWatchers(node)
    next.push(...replacement)
  }
  return changed ? next : nodes
}

/**
 * Conditionally render `children` when `when` is truthy, else `fallback`.
 *
 * `when` may be a plain value or any reactive source (`Signal.State` /
 * `Signal.Computed`, a store node, a control-flow accessor, a router
 * snapshot). A plain getter function is rejected with a `TypeError` — pass the
 * signal itself instead. When `when` is reactive, the rendered content swaps
 * reactively; truthy transitions mount `children`, falsy transitions mount
 * `fallback` and dispose the previously visible function branch.
 *
 * Lifecycle contract:
 * - **Static branches** (a non-function `children` / `fallback` value, e.g.
 *   JSX, a string, an array, a signal) are materialized once and cached. While
 *   hidden they are retained — their watchers/effects stay alive — so toggling
 *   back reuses the same nodes with bindings intact. Static branches also
 *   short-circuit when `when`'s truthiness is unchanged (no DOM churn).
 * - **Function branches** are render thunks, not cached:
 *   `children(value)` receives the truthy `when` value (narrowed to `T`) and
 *   re-runs on every `when` notification while the truthy branch is selected;
 *   `fallback(value)` receives the current falsy `when` value and re-runs on
 *   every `when` notification while the falsy branch is selected. Each run
 *   gets a fresh owner and the previous run's nodes/owner are disposed when the
 *   branch is swapped out (returning `null`/empty output still lives until the
 *   branch is swapped out). Function branches never short-circuit.
 *
 * Static (non-function) `children` / `fallback` are the same node batch:
 * `swapBranch` retains them on the way out, so internal signal bindings stay
 * alive across toggles — otherwise `cleanupWatchers` would retire the watcher
 * set and a remounted node would be "dead".
 */
export function Show<T>(props: {
  when: MaybeSignal<T | false | null | undefined>
  fallback?: (value: T | false | null | undefined) => unknown
  children: (item: NoInfer<T>) => unknown
}): DocumentFragment
export function Show<T>(props: {
  when: MaybeSignal<T | false | null | undefined>
  fallback?: (value: T | false | null | undefined) => unknown
  children: unknown
}): DocumentFragment
export function Show<T>(props: {
  when: MaybeSignal<T | false | null | undefined>
  fallback?: unknown
  children: (item: NoInfer<T>) => unknown
}): DocumentFragment
export function Show<T>(props: {
  when: MaybeSignal<T | false | null | undefined>
  fallback?: unknown
  children: unknown
}): DocumentFragment
// Implementation signature is loose on the branch args; the four public
// overloads keep function branches out of `unknown` so call-site arrow params
// get contextual typing (`children` scaled to `T`, `fallback` to the falsy
// `when` value) and `T` infers from `when`.
export function Show<T>(props: {
  when: MaybeSignal<T | false | null | undefined>
  fallback?: unknown
  children: unknown
}): DocumentFragment {
  assertReactiveSource(props.when, "Show", "when")
  if (isHydrating()) {
    return hydrateShow(
      props as unknown as Parameters<typeof hydrateShow>[0],
    ) as unknown as DocumentFragment
  }
  const ssr = getSSRRuntime()
  if (ssr) return ssr.show(props as Record<string, unknown>) as unknown as DocumentFragment
  const frag = document.createDocumentFragment()
  const marker = document.createComment(SHOW_MARKER)
  frag.appendChild(marker)
  const branches = createBranchManager(marker)
  // 静态分支的节点数组(惰性求值一次);换出时保留,换回时复用
  let truthyNodes: Node[] | null = null
  let fallbackNodes: Node[] | null = null
  // 当前可见分支是否来自静态来源(决定换出时是否保留 watcher)
  let currentRetained = false
  let lastCond: boolean | null = null
  const render = (): void => {
    const cond = unwrap(props.when)
    const truthy = isTruthy(cond)
    // 真值不变且当前选中分支是静态(缓存)分支时,换入只是同批节点的重插,
    // 直接跳过。函数 children/fallback 的契约是每次 when 通知重跑,不在此列。
    const skippable = truthy ? !isRenderThunk(props.children) : !isRenderThunk(props.fallback)
    if (truthy === lastCond && skippable) return
    lastCond = truthy
    if (truthy) {
      if (isRenderThunk(props.children)) {
        // 函数 children 每次求值建立独立 owner：其中的组件可以返回
        // null/空数组而仍在可见期间存活，换出时由分支簿记释放。
        const { value: nodes, dispose } = runWithOwner(() =>
          toNodes((props.children as (item: T) => unknown)(cond as T)),
        )
        branches.swap(nodes, currentRetained, dispose)
        currentRetained = false
      } else {
        if (!truthyNodes) truthyNodes = toNodes(props.children)
        branches.swap(truthyNodes, currentRetained)
        currentRetained = true
      }
    } else if (isRenderThunk(props.fallback)) {
      // 函数 fallback 收到当前 falsy 的 when 值;每次 when 通知重建,
      // 换出(或下一次重跑)时释放本次 owner。
      const { value: nodes, dispose } = runWithOwner(() =>
        toNodes((props.fallback as (value: unknown) => unknown)(cond)),
      )
      branches.swap(nodes, currentRetained, dispose)
      currentRetained = false
    } else {
      if (!fallbackNodes) fallbackNodes = toNodes(props.fallback)
      branches.swap(fallbackNodes, currentRetained)
      currentRetained = true
    }
  }

  render()

  if (isSignal(props.when)) {
    const signal = props.when as WatchableSignal<unknown>
    const watcher = watchSignal(signal, render)
    trackWatcher(marker, watcher)
  }

  trackCleanup(marker, () => {
    branches.cleanup()
    truthyNodes = null
    fallbackNodes = null
  })

  return frag
}
/**
 * Render a list. `each` may be a plain array or a signal of an array.
 *
 * - Without `getKey`: entries are keyed by identity (SameValueZero) — moving
 *   an object reuses/moves its DOM nodes without re-running children; duplicate
 *   entries fall back to a full re-render. children receives the item VALUE.
 * - With `getKey`: the children function receives an item ACCESSOR `() => T`
 *   (reading it tracks the entry's state, so in-place updates to a surviving
 *   entry update its bindings WITHOUT re-running the function) plus an index
 *   accessor. Entries are reconciled by key: surviving keys keep their DOM
 *   nodes and children-fn state, removed keys are disposed, new keys are
 *   created and inserted in the right position — so the children function
 *   runs at most once per key over the list's lifetime.
 *
 * Accessor contract (both modes):
 * - keyed `item` is a branded `ReactiveAccessor<T>`: callable (`item()`),
 *   readable via `.get()`, and directly bindable as a child (`{item}`).
 * - `index` is always a branded `ReactiveAccessor<number>` (callable, `.get()`,
 *   directly bindable); it updates in place on reorder, in both keyed and
 *   identity modes, without re-running children.
 * - identity-mode `item` stays the plain item value `T`.
 *
 * `each` may be any reactive source (signal, store node, accessor, router
 * snapshot) or a plain array. A plain getter function is rejected with a
 * `TypeError` — pass the signal itself. Keyed duplicate keys throw a
 * `TypeError` (client, hydration and SSR alike); identity duplicates fall back
 * to a full rebuild.
 */
export function For<T>(props: {
  each: MaybeSignal<readonly T[]>
  getKey: (item: T, index: number) => unknown
  children: (item: ReactiveAccessor<NoInfer<T>>, index: ReactiveAccessor<number>) => unknown
}): DocumentFragment
export function For<T>(props: {
  each: MaybeSignal<readonly T[]>
  children: (item: NoInfer<T>, index: ReactiveAccessor<number>) => unknown
}): DocumentFragment
// Implementation signature is loose on the children arg type; the two public
// overloads above provide precise contextual typing (value for non-keyed,
// accessor for keyed) so call-site arrow params infer correctly.
export function For<T>(props: {
  each: MaybeSignal<readonly T[]>
  getKey?: (item: T, index: number) => unknown
  children: (item: T | ReactiveAccessor<T>, index: ReactiveAccessor<number>) => unknown
}): DocumentFragment {
  assertReactiveSource(props.each, "For", "each")
  if (isHydrating()) {
    return hydrateFor(
      props as unknown as Parameters<typeof hydrateFor>[0],
    ) as unknown as DocumentFragment
  }
  const ssr = getSSRRuntime()
  if (ssr) return ssr.for(props as Record<string, unknown>) as unknown as DocumentFragment
  const frag = document.createDocumentFragment()
  const marker = document.createComment(FOR_MARKER)
  frag.appendChild(marker)
  const core = createForCore<T>({ marker, children: props.children })

  const render = (): void => {
    const list = unwrap(props.each) as readonly T[]
    if (props.getKey) core.keyed(list, props.getKey)
    else core.identity(list)
  }

  render()

  if (isSignal(props.each)) {
    const signal = props.each as WatchableSignal<readonly T[]>
    const watcher = watchSignal(signal, render)
    trackWatcher(marker, watcher)
  }

  trackCleanup(marker, () => core.dispose())

  return frag
}

/**
 * Catch rendering errors in `children` and swap to `fallback`.
 *
 * `children` is a function (deferred so its evaluation can be wrapped in
 * try/catch); it is evaluated inside a `Signal.Computed` so both the initial
 * render and any signal-driven re-render flow through one tracked evaluation.
 * If that evaluation throws, the error is captured into `errorSignal` (when
 * provided), the optional `onError(err)` callback fires, and the subtree
 * swaps to `fallback`. `fallback` may be a function receiving the captured
 * error.
 *
 * Writing `resetSignal` (with a distinct value — `Signal.State` skips
 * notification when the value is unchanged, so use a counter or `Date.now()`)
 * after an error retries the children; a successful retry clears the error
 * and swaps back to the children subtree. Provide `resetSignal`/`errorSignal`
 * from the caller to drive retry and inspect the error; `ErrorBoundary`
 * returns the mounted `DocumentFragment` so it composes like `Show`/`For`.
 *
 * Scope: catches synchronous errors thrown while evaluating the children
 * (initial mount + signal-driven re-renders) AND async errors reported along
 * the owner chain — a `Suspend` promise rejection or a throw while
 * materializing resolved async content enters the nearest active boundary
 * (onError / errorSignal / fallback, retry via resetSignal). Errors thrown
 * inside event handlers or unrelated async callbacks are NOT caught — those
 * surface via the host `reportError` hook.
 *
 * `children` semantics (documented contract):
 * - A **function** passed as `children` is a render thunk, not a component
 *   that runs once. It is evaluated inside a `Signal.Computed`; signals read
 *   directly inside the function become dependencies, so a change re-runs the
 *   thunk and rebuilds its subtree (this is what makes signal-driven errors
 *   catchable). A component function passed directly (`children: Comp`) is
 *   indistinguishable at runtime and therefore also re-runs when its body
 *   reads a signal.
 * - A **JSX element** (a lazy component placeholder, `<Comp />`) is realized
 *   outside the computed and cached, so the component body still runs exactly
 *   once while signal bindings inside it update in place. To keep
 *   "component runs once" semantics, write `<ErrorBoundary><Comp /></ErrorBoundary>`
 *   rather than passing `Comp` as a thunk.
 *
 * A bare (non-function) `children` value is reused across retries; a thunk
 * produces fresh JSX on every retry, which re-creates the component.
 */
export function ErrorBoundary(props: {
  fallback?: (error: unknown) => unknown
  onError?: (error: unknown) => void
  resetSignal?: Signal.State<unknown>
  errorSignal?: Signal.State<unknown>
  children: unknown
}): DocumentFragment
export function ErrorBoundary(props: {
  fallback?: unknown
  onError?: (error: unknown) => void
  resetSignal?: Signal.State<unknown>
  errorSignal?: Signal.State<unknown>
  children: unknown
}): DocumentFragment
export function ErrorBoundary(props: {
  fallback?: unknown
  onError?: (error: unknown) => void
  resetSignal?: Signal.State<unknown>
  errorSignal?: Signal.State<unknown>
  children: unknown
}): DocumentFragment {
  // 裸 children（组件 JSX 即惰性占位）在 render 内的 try/catch 中 realize，
  // 初始挂载的 throw 同样能捕获。裸形态与 thunk 形态的唯一差异是重试语义：
  // 裸形态复用同一个惰性占位（组件体缓存，reset 后复挂同一批节点），thunk
  // 形态每次产生新 JSX（reset 后组件体重跑）。需要"重试即重执行"时用 thunk。
  const thunk = isRenderThunk(props.children) ? props.children : () => props.children
  const normalized = { ...props, children: thunk }
  if (isHydrating()) {
    return hydrateErrorBoundary(
      normalized as unknown as Parameters<typeof hydrateErrorBoundary>[0],
    ) as unknown as DocumentFragment
  }
  const ssr = getSSRRuntime()
  if (ssr)
    return ssr.errorBoundary(normalized as Record<string, unknown>) as unknown as DocumentFragment
  const frag = document.createDocumentFragment()
  const marker = document.createComment(ERROR_BOUNDARY_MARKER)
  frag.appendChild(marker)
  const branches = createBranchManager(marker)
  // fallback 为 eager 值时是同一批节点：换出保留 watcher，换回后绑定存活
  let fallbackNodes: Node[] | null = null
  let currentIsFallback = false
  // 节点被宿主清理后边界不再接管异步错误（Suspend 的 reject 回退 reportError）
  let active = true

  // Caller-owned signals, when given, are the source of truth so the caller
  // can drive retry/reset. Local fallbacks keep the boundary usable without them.
  const reset = props.resetSignal ?? new Signal.State<unknown>(undefined)
  const error = props.errorSignal ?? new Signal.State<unknown>(null)

  // The children are evaluated lazily inside a computed so signal-driven
  // re-renders re-enter through the same try/catch. Reading `reset` makes
  // `reset.set()` invalidate the computed even when nothing else changed.
  const childrenComputed = new Signal.Computed<unknown>(() => {
    reset.get()
    return thunk()
  })

  // 静态 fallback 缓存复用;函数 fallback 每次按错误重建,换出时完整清理
  const mountFallback = (errorValue: unknown): void => {
    if (isRenderThunk(props.fallback)) {
      const { value: nodes, dispose } = runWithOwner(() =>
        toNodes((props.fallback as (error: unknown) => unknown)(errorValue)),
      )
      branches.swap(nodes, currentIsFallback, dispose)
      currentIsFallback = false
    } else {
      if (!fallbackNodes) fallbackNodes = toNodes(props.fallback)
      branches.swap(fallbackNodes, currentIsFallback)
      currentIsFallback = true
    }
  }

  const fail = (e: unknown): void => {
    error.set(e)
    try {
      props.onError?.(e)
    } catch {
      // onError is user code; never let it break the boundary.
    }
    // Mount fallback synchronously so the DOM never briefly reflects a
    // half-rendered throwing subtree.
    mountFallback(e)
  }

  // 异步错误（Suspend reject / resolved 内容求值抛错）沿 owner 链找到本边界：
  // 仍挂载且未处于错误态时接管（onError + errorSignal + fallback）。
  const boundaryHandler: AsyncErrorHandler = {
    handle(e) {
      if (!active || untrack(() => error.get()) !== null) return false
      fail(e)
      return true
    },
  }

  const render = (): void => {
    const currentError = untrack(() => error.get())
    if (currentError !== null) {
      mountFallback(currentError)
      return
    }
    // 每次 children 求值建立独立 owner 并把本边界登记到 owner 链上，
    // Suspend / 晚到的异步物化沿父链即可找到最近的 ErrorBoundary。
    const owner = createOwner()
    setOwnerErrorBoundary(owner, boundaryHandler)
    try {
      const nodes = runInOwner(owner, () => toNodes(childrenComputed.get()))
      branches.swap(nodes, currentIsFallback, owner.dispose)
      currentIsFallback = false
    } catch (e) {
      owner.dispose()
      fail(e)
    }
  }

  render()

  // Re-render when the children's signals change. The computed re-evaluates
  // under the watcher; a throw is caught the same way as on initial render.
  // watchSignal re-arms in `finally`, so a render error cannot permanently
  // kill the binding, and dispose is permanent after node cleanup.
  const watcher = watchSignal(childrenComputed, () => {
    // While in error state, ignore children notifications so a still-throwing
    // children does not loop. `resetWatcher` handles retry.
    if (untrack(() => error.get()) === null) render()
  })
  trackWatcher(marker, watcher)

  // `reset.set()` clears the error and retries the children. Reading `reset`
  // here tracks it; clearing `error` invalidates `childrenComputed` (which
  // reads `reset`), so the children re-evaluate on the next flush — but we
  // also render synchronously so the fallback swaps out immediately.
  const resetWatcher = watchSignal(reset, () => {
    // Only react to an explicit `reset.set()` write, not unrelated invalidation.
    // Consume by re-reading; if the caller wrote reset, the watcher fired.
    if (untrack(() => error.get()) === null) return
    reset.get()
    error.set(null)
    render()
    // `watcher` is already watching `childrenComputed`; re-arm without
    // re-adding the source (passing it again duplicates producer entries).
    watcher.watch()
  })
  trackWatcher(marker, resetWatcher)

  trackCleanup(marker, () => {
    active = false
    branches.cleanup()
    fallbackNodes = null
  })

  return frag
}

/**
 * Suspend: render `fallback` while any promise in `children` is pending, then
 * swap to the resolved DOM once every promise has settled.
 *
 * `children` may be:
 * - A zero-argument render thunk `() => value` (a plain function, not a
 *   branded reactive accessor). It is called once per render, inside the
 *   generation's owner, so components/effects it creates belong to this
 *   suspended branch and are released with it or superseded by a newer one.
 * - A signal whose value is a promise / array-with-promises / plain node.
 *   When the signal changes, the pending promise is superseded — its late
 *   result is discarded (and its watchers cleaned) instead of overwriting
 *   the newer content.
 * - A promise (native or thenable), e.g. produced by `lazy(loader)()` or an
 *   async component called inside the Suspend.
 * - An array of promises and/or plain nodes, including promises nested inside
 *   elements/arrays (async component JSX inside an element is collected too;
 *   each nested promise gets an anchor placeholder replaced in place once all
 *   promises settle).
 * - A plain node value (renders immediately, no fallback shown).
 *
 * Multiple promises are treated as a single unit; the fallback stays on screen
 * until all promises settle. Settled results are cached per promise so a
 * resolved async component is not run again (and can be swapped in
 * synchronously on reuse); rejected lazy promises drop their cache so retry
 * re-executes the component. If any promise rejects, the error goes to the
 * nearest active `ErrorBoundary` (onError / errorSignal / fallback); without
 * one it is reported via `reportError` and `fallback` stays on screen.
 *
 * `fallback` may be:
 * - a **static** value, cached and retained across pendings (its watchers and
 *   bindings stay alive while resolved content is shown, and can be shown
 *   again unchanged); or
 * - a zero-argument **render thunk** `() => value`, re-created on each pending
 *   and disposed when the resolved content swaps in.
 */
export function Suspend(props: { fallback?: unknown; children: unknown }): DocumentFragment {
  if (isHydrating()) {
    return hydrateSuspend(
      props as unknown as Parameters<typeof hydrateSuspend>[0],
    ) as unknown as DocumentFragment
  }
  const ssr = getSSRRuntime()
  if (ssr) return ssr.suspend(props as Record<string, unknown>) as unknown as DocumentFragment
  const frag = document.createDocumentFragment()
  const marker = document.createComment(SUSPEND_MARKER)
  frag.appendChild(marker)
  const branches = createBranchManager(marker)
  // 静态 fallback 是 eager 值：同一批节点反复换入换出，保留 watcher（否则
  // 挂起 → 解析 → 再挂起后 fallback 内部绑定死亡）；函数 fallback 每次
  // 挂起重建,换出/下一次挂起时由分支簿记释放其 owner。
  let fallbackNodes: Node[] | null = null
  let currentIsFallback = false
  // 代际计数器：每次重渲染 +1，令在途 promise 的迟到结果失效（supersede）
  let seq = 0
  // 每一代异步 children 的 owner：resolve 后的节点可能由晚到的组件体产出，
  // 代际 owner 让这些 effect 随挂起边界释放，而不是永久留在信号图里。
  let activeOwner: ComponentOwner | null = null
  // 本代已物化但尚未换入 DOM 的节点（挂起中或待解析）：换出/清理时回收
  let pendingNodes: Node[] | null = null

  const render = (nodes: Node[], dispose?: () => void): void => {
    branches.swap(nodes, currentIsFallback, dispose)
    currentIsFallback = false
  }

  const renderFallback = (): void => {
    const fallback = props.fallback
    if (isRenderThunk(fallback)) {
      const { value: nodes, dispose } = runWithOwner(() => toNodes(fallback()))
      branches.swap(nodes, currentIsFallback, dispose)
      currentIsFallback = false
    } else {
      if (!fallbackNodes) fallbackNodes = toNodes(fallback)
      branches.swap(fallbackNodes, currentIsFallback)
      currentIsFallback = true
    }
  }

  const discardNodes = (nodes: Node[] | null): void => {
    if (!nodes) return
    for (const n of nodes) cleanupWatchers(n)
  }

  /**
   * 求值一代 children：顶层/数组里的 promise、元素/数组内嵌套的 promise
   * （jsx-runtime / lazy-node 在收集窗口内登记并返回占位锚点）都进入同一
   * 收集窗口。挂起时渲染 fallback；全部 settle 后把每个锚点原位替换为解析
   * 内容（解析内容中的嵌套 promise 递归处理），再整批换入。代际 seq 令迟到
   * 结果失效并回收已物化节点；reject 沿 owner 链交给最近的 ErrorBoundary，
   * 没有边界时才 reportError 并保持 fallback。
   */
  const renderValue = (): void => {
    const mySeq = ++seq
    activeOwner?.dispose()
    activeOwner = null
    discardNodes(pendingNodes)
    pendingNodes = null
    const owner = createOwner()
    const boundary = getOwnerErrorBoundary(owner)
    const readChildren = (): unknown => {
      const source = props.children
      return isRenderThunk(source) ? source() : unwrap(source as MaybeSignal<unknown>)
    }
    let built: { value: Node[]; collection: AsyncCollection }
    try {
      // thunk / 组件体在 owner 内调用:它创建的组件/effect 归本代挂起分支所有
      built = runInOwner(owner, () =>
        withAsyncCollection(
          collection => toNodes(prepareSuspendValue(readChildren(), collection)),
          { createAnchor: () => document.createComment("") },
        ),
      )
    } catch (err) {
      owner.dispose()
      throw err
    }
    activeOwner = owner
    let nodes = built.value
    let collection = built.collection
    pendingNodes = nodes
    let fallbackShown = false

    const isStale = (): boolean => mySeq !== seq
    const cleanupCurrentGeneration = (): void => {
      if (pendingNodes === nodes) pendingNodes = null
      activeOwner = null
      owner.dispose()
      discardNodes(nodes)
    }
    const rejectGeneration = (err: unknown): void => {
      if (isStale()) return
      cleanupCurrentGeneration()
      if (boundary?.handle(err)) return
      reportError(err)
    }

    // 全程回调驱动（不引入额外 await 微任务）：单 promise 在其 then 反应里
    // 直接继续解析/换入；已缓存/同步值同步换入；真正 pending 时先渲染 fallback。
    const resolve = (): void => {
      try {
        while (true) {
          if (isStale()) return
          if (collection.pendingCount > 0) {
            if (!fallbackShown) {
              fallbackShown = true
              runInOwner(owner, renderFallback)
            }
            // 回调在 promise 落地反应里同步触发；reject 立即走 rejectGeneration
            collection.onSettled(
              () => resolve(),
              err => rejectGeneration(err),
            )
            return
          }
          if (isStale()) return
          const rejection = collection.firstRejection()
          if (rejection) {
            if (!fallbackShown) {
              fallbackShown = true
              runInOwner(owner, renderFallback)
            }
            rejectGeneration(rejection.error)
            return
          }
          if (collection.entries.length === 0) break
          // 解析出的内容归本代 owner；其中的组件体 effect 随挂起边界释放。
          // 解析值里可能再含 promise：用新的收集窗口递归处理下一轮。
          const nested = withAsyncCollection(
            nextCollection => {
              const replacements = new Map<AsyncEntry, Node[]>()
              for (const entry of collection.entries) {
                const replacement = runInOwner(owner, () =>
                  toNodes(prepareSuspendValue(entry.value, nextCollection)),
                )
                replacements.set(entry, replacement)
              }
              nodes = applyAnchorReplacements(nodes, collection.entries, replacements)
              pendingNodes = nodes
              return replacements
            },
            { createAnchor: () => document.createComment("") },
          )
          collection = nested.collection
        }
        if (isStale()) return
        pendingNodes = null
        runInOwner(owner, () => render(nodes, owner.dispose))
      } catch (err) {
        rejectGeneration(err)
      }
    }
    resolve()
  }

  renderValue()

  if (isSignal(props.children)) {
    const signal = props.children as WatchableSignal<unknown>
    // 信号驱动的重渲染:挂起时先换回 fallback,代际 seq 丢弃迟到结果
    const watcher = watchSignal(signal, renderValue)
    trackWatcher(marker, watcher)
  }

  trackCleanup(marker, () => {
    seq++ // 使在途 promise 的结果失效
    activeOwner?.dispose()
    activeOwner = null
    discardNodes(pendingNodes)
    pendingNodes = null
    branches.cleanup()
    fallbackNodes = null
  })

  return frag
}

/**
 * NoSSR — 静态页抠洞：SSR 只渲染 `fallback`（骨架屏），`children` 在服务端
 * 永不执行（无 fetch、无浏览器 API、不占信号槽位）；水合采纳骨架后微任务填充
 * 真实内容；纯客户端渲染直接渲染 children。时间线、登录后数据等动态洞适用。
 * children 可直接传组件（惰性占位，服务端天然跳过、客户端 realize）；函数形态
 * `() => node` 同样支持（每次填充调用一次，兼容旧写法）。
 * 洞内异步内容请自行包 `<Suspend>`（走标准客户端挂起路径）。
 */
export function NoSSR(props: { fallback?: unknown; children: unknown }): DocumentFragment {
  if (isHydrating()) {
    return hydrateNoSSR(
      props as unknown as Parameters<typeof hydrateNoSSR>[0],
    ) as unknown as DocumentFragment
  }
  const ssr = getSSRRuntime()
  if (ssr) return ssr.nossr(props as Record<string, unknown>) as unknown as DocumentFragment
  const frag = document.createDocumentFragment()
  const marker = document.createComment(NOSSR_MARKER)
  frag.appendChild(marker)
  const branches = createBranchManager(marker)
  let dispose: (() => void) | undefined
  let nodes: Node[]
  if (isRenderThunk(props.children)) {
    const result = runWithOwner(() => toNodes((props.children as () => unknown)()))
    nodes = result.value
    dispose = result.dispose
  } else {
    nodes = toNodes(props.children)
  }
  branches.swap(nodes, false, dispose)
  trackCleanup(marker, () => branches.cleanup())
  return frag
}
