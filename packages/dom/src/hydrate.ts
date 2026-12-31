import { Signal } from "signal-polyfill"
import { KikoLazy, isLazy, realizeLazy, takePendingOwners } from "./lazy-node"
import { isSignal, reportError, watchSignal } from "./signal"
import type { WatchableSignal } from "./signal"
import {
  SIGNAL_STATE_SCRIPT_ID,
  freshSerializeState,
  restoreSignals,
  stopSignalRestore,
  withSerializeSlot,
} from "./signal-serialize"
import type { SerializeSlot, SerializedSignalState } from "./signal-serialize"
import {
  applyScopeRoots,
  attachDelegationRoot,
  cleanupWatchers,
  detachDelegationRoot,
  setRef,
  jsx,
  Fragment,
  setProp,
  Style,
  swapNodes,
  toNodes,
  trackCleanup,
  trackSnapshot,
  trackWatcher,
  untrackSnapshot,
} from "./jsx-runtime"
import {
  createOwner,
  getOwnerErrorBoundary,
  runInOwner,
  runWithOwner,
  setOwnerErrorBoundary,
} from "./owner"
import type { AsyncErrorHandler, ComponentOwner } from "./owner"
import {
  extractCssText,
  isPromiseLike,
  isTruthy,
  resolveSettledValue,
  unwrap,
  withAsyncCollection,
} from "./shared"
import type { AsyncCollection } from "./shared"
import { createForCore } from "./for-engine"
import { createBranchManager } from "./branch-engine"
import { ErrorBoundary, For, NoSSR, Show, Suspend } from "./flow"
import {
  assertReactiveSource,
  assertRenderableValue,
  isReactiveNode,
  resolveRootValue,
} from "./reactive"
import type { ReactiveAccessor } from "./reactive"
import {
  ERROR_BOUNDARY_MARKER,
  FOR_MARKER,
  NOSSR_MARKER,
  SHOW_MARKER,
  SUSPEND_APPLY_ATTR,
  SUSPEND_END_MARKER,
  SUSPEND_FALLBACK_END_MARKER,
  SUSPEND_MARKER,
  SUSPEND_TEMPLATE_ATTR,
  isSuspendFallbackStartMarker,
} from "./markers"
import { reserveDocumentScopeIds, reserveScopeIds } from "./style"
import { hasInnerHTMLProp } from "./props"
import type { AsyncComponent, Component, Props, Renderable, StyleProps } from "./jsx-runtime"

/**
 * 客户端水合：采纳 SSR 产出的现有 DOM，而不是重建。
 *
 * kiko 的 JSX 是急切求值（children 先于父组件），无法用线性游标按文档序对齐，
 * 因此采用「惰性 PendingNode」：水合模式下 `jsx` 返回一个待采纳节点，父级在
 * 处理 children 时按当前游标逐节点采纳——采纳顺序 == 求值顺序 == 文档序
 * （兄弟节点左右序一致）。信号 / Show / For / Suspend 按 SSR 输出的注释标记
 * （`<!---->`、`<!--show-->` 等）对齐，采纳现有内容后照常挂 watcher。
 *
 * 水合模式只在 `hydrate()` 同步执行期间开启；Suspend 的迟到内容（lazy 模块）
 * 在客户端模式构建后整体换入。
 */

let hydrateDepth = 0
// 客户端重建（失配恢复）期间临时把 isHydrating() 置为 false：重建走客户端
// 物化路径，避免 jsx()/Show/For 等又产出 PendingNode 造成递归 PendingNode。
let clientBuildDepth = 0

// ErrorBoundary 内部 error 信号读取不登记为外层计算依赖（嵌套边界异步错误
// 时避免外层 children thunk 被内层 error.set 反复失效重建）。
const untrack: <U>(fn: () => U) => U = Signal.subtle["untrack"]

export function isHydrating(): boolean {
  return hydrateDepth > 0 && clientBuildDepth === 0
}

/**
 * 控制流 children/fallback 的渲染 thunk：只有普通函数才是 thunk；带品牌标记的
 * 可调用 reactive accessor 仍然是值（信号绑定），不能被当作 thunk 调用。
 */
function isRenderThunk(value: unknown): value is (...args: unknown[]) => unknown {
  return typeof value === "function" && !isReactiveNode(value)
}

/** 在本调用的同步栈内强制客户端模式（失配恢复重建子树时用）。 */
function withClientBuild<T>(fn: () => T): T {
  clientBuildDepth++
  try {
    return fn()
  } finally {
    clientBuildDepth--
  }
}

/** 失配恢复策略：`"warn"` 只报告并保持既有对齐行为；`"client"` 用客户端
 * 重建/回填替换错位的 SSR 节点。默认在开发/测试环境为 `"warn"`，生产环境
 * 为 `"client"`（静默回退到客户端结果）。`strict: true` 始终优先抛错。 */
export type HydrateRecover = boolean | "warn" | "client"

export interface HydratePosition {
  /** 当前游标位置（1-based，取节点后指向下一个） */
  index: number
  /** 当前节点列表长度 */
  total: number
}

export interface HydrateMismatch {
  kind: "tag" | "node-type" | "text" | "marker" | "exhausted" | "extra" | "unsupported"
  /** 原始失配描述（不含 `[kiko hydrate]` 前缀与位置后缀） */
  message: string
  /** 采纳路径（外层在前），如 `main>ul`；根级失配为空串 */
  path: string
  position: HydratePosition | null
  /** 期望内容（如 `<b>` / 文本值）；因场景而异 */
  expected?: string
  /** 实际找到的内容（标签名 / 文本 / 节点名） */
  found?: string
  /** 涉及的实际节点（若有） */
  node?: Node
  /** 是否已由客户端重建/回填处理（DOM 以客户端为准）；false 表示仅报告 */
  recovered: boolean
  /** 是否处于 strict 模式（回调先于 throw 调用） */
  strict: boolean
}

/**
 * 单次水合根的全部可变状态。多根（Islands）顺序或嵌套水合时各自独立：
 * 游标在进入/离开根时保存恢复，cleanup、严格模式、恢复策略与回调都按
 * 根归属，disposer 只清理自己根的登记。水合仍在单个同步栈内完成；不同
 * 根之间不再共享游标或 rootCleanups。
 */
interface HydrateContext {
  cursor: Node[]
  cursorPos: number
  /** 当前采纳中的元素栈（根容器在最底）。空分支需要插入锚点时，游标已经
   * 耗尽或指向兄弟节点，只有这层栈能给出正确的父元素。 */
  cursorParents: Node[]
  /** 采纳中的元素 tag 栈（外层在前）：失配消息用于定位出错位置 */
  adoptPath: string[]
  strict: boolean
  recover: "warn" | "client"
  onMismatch?: (mismatch: HydrateMismatch) => void
  /** 根级清理：在 hydrate() 返回的 disposer 里执行（早于 cleanupWatchers）。 */
  rootCleanups: Array<() => void>
  /** 本根的信号恢复槽位：嵌套/顺序水合的根互不消费对方的恢复状态。 */
  serializeSlot: SerializeSlot
}

const contextStack: HydrateContext[] = []

function currentContext(): HydrateContext | null {
  return contextStack[contextStack.length - 1] ?? null
}

function requireContext(): HydrateContext {
  const ctx = currentContext()
  if (!ctx) {
    throw new Error("[kiko hydrate] hydrate internals called outside of hydrate()")
  }
  return ctx
}

function take(): Node | undefined {
  const ctx = requireContext()
  return ctx.cursor[ctx.cursorPos++]
}

function isProduction(): boolean {
  // 与 signal.ts / render.ts 相同的 bundler 可静态替换守卫：生产构建把整个
  // 表达式折叠为 true，dev / 测试（未设置 NODE_ENV）为 false。
  return process.env.NODE_ENV === "production"
}

function resolveRecover(value: HydrateRecover | undefined): "warn" | "client" {
  if (value === true || value === "client") return "client"
  if (value === false || value === "warn") return "warn"
  return isProduction() ? "client" : "warn"
}

interface MismatchInput {
  kind: HydrateMismatch["kind"]
  message: string
  expected?: string
  found?: string
  node?: Node
  /** 已由客户端重建/回填修复（DOM 以客户端为准） */
  recovered?: boolean
}

/**
 * 报告一次水合失配：构造 `[kiko hydrate] ...` 消息（保留 ` inside <...>`
 * 与 `, at node pos/len` 后缀）、先调用 onMismatch，再按 strict 抛错或
 * console.error。`recover: "client"` 且失配已由客户端重建/回填修复时，
 * 生产环境保持静默（onMismatch 仍会收到诊断）；开发环境仍打印。
 *
 * strict 只在 `hydrate()` 的同步求值窗口内生效（`hydrateDepth > 0`）。
 * Suspend 迟到内容在微任务里对齐，此时抛错会变成未处理的 promise
 * rejection；旧实现同样在水合返回后恢复 strict，故迟到失配只报告。
 */
function reportMismatch(input: MismatchInput): HydrateMismatch {
  const ctx = requireContext()
  const strict = ctx.strict && hydrateDepth > 0
  const where = ctx.adoptPath.length > 0 ? ` inside <${ctx.adoptPath.join("><")}>` : ""
  const at = ctx.cursor.length > 0 ? `, at node ${ctx.cursorPos}/${ctx.cursor.length}` : ""
  const full = `[kiko hydrate] ${input.message}${where}${at}`
  const recovered = input.recovered === true
  const mismatch: HydrateMismatch = {
    kind: input.kind,
    message: input.message,
    path: ctx.adoptPath.join(">"),
    position: ctx.cursor.length > 0 ? { index: ctx.cursorPos, total: ctx.cursor.length } : null,
    expected: input.expected,
    found: input.found,
    node: input.node,
    recovered,
    strict,
  }
  ctx.onMismatch?.(mismatch)
  if (strict) throw new Error(full)
  if (recovered && ctx.recover === "client" && isProduction()) return mismatch
  console.error(full)
  return mismatch
}

/**
 * 待采纳节点：element 类型取游标 1 个节点后调用 resolve(el)；
 * group 类型（Fragment / 控制流）不取节点，resolve() 自行按标记采纳。
 * `rebuild` 在客户端模式（水合结束后）重建真实节点——控制流组件（如
 * Show）的 children/fallback 是水合期急切求值的 PendingNode，信号驱动
 * 切换分支时无法用游标采纳，必须重建。
 */
class PendingNode {
  /** 创建该节点时的水合上下文（异步 resolve 如 Suspend 迟到内容需要它）。 */
  readonly ctx: HydrateContext | null
  constructor(
    readonly kind: "element" | "group",
    readonly resolve: (el?: Node) => Node[],
    readonly rebuild?: () => Node,
    /** 期望的元素标签（hydration 对齐校验用；group 节点为空） */
    readonly tag?: string,
    /**
     * 元素/fragment 的 children 原值（hydrateSuspend 的异步探针遍历用；
     * 控制流 PendingNode 缺省，由各自的水合分支处理）。innerHTML 接管
     * 内容槽的元素不提供（children 被忽略）。
     */
    readonly probeChildren?: unknown,
  ) {
    this.ctx = currentContext()
  }
}

/** 在给定上下文下同步执行（异步回调重新进入创建该节点时的根上下文）。 */
function withContext<T>(ctx: HydrateContext | null, fn: () => T): T {
  if (ctx === null || ctx === currentContext()) return fn()
  contextStack.push(ctx)
  try {
    return fn()
  } finally {
    contextStack.pop()
  }
}

/**
 * 水合根级清理：在 hydrate() 返回的 disposer 里统一执行（早于
 * cleanupWatchers）。供无法预知自身 DOM 锚点的组件使用——例如 Router 的
 * 内容会被 Outlet 的分支交换移出初始位置，挂在子树节点上的 cleanup 会
 * 随交换丢失；水合模式下这类组件把清理挂到水合根上。
 * 非水合期调用则立即执行（防御性：调用方在水合分支外误用时保持语义）。
 */
export function onHydrateCleanup(fn: () => void): void {
  const ctx = currentContext()
  if (ctx && hydrateDepth > 0) {
    ctx.rootCleanups.push(fn)
  } else {
    fn()
  }
}

/**
 * 组级 PendingNode：resolve 返回的节点直接交给父级游标处理，不消耗游标。
 * 供控制类组件（Router / Navigate）在水合期惰性解析用。
 */
export function hydratePendingGroup(resolve: () => Node[]): Node {
  return new PendingNode("group", resolve) as unknown as Node
}

/**
 * 在当前水合位置插入一个注释锚点。用于「SSR 输出为空、但后续需要换入内容」
 * 的控制流（目前是首屏无匹配组件的 Outlet）：没有现有节点可挂 cleanup，
 * 也没有可复用的锚点，只能新建一个。
 *
 * 锚点插入在游标当前节点之前；游标本身是 `childNodes` 的快照，不包含新锚点，
 * 因此不会影响后续兄弟节点的采纳。
 */
export function createHydrateAnchor(text: string): Comment | null {
  const ctx = requireContext()
  const ref = ctx.cursor[ctx.cursorPos]
  const parent = ref?.parentNode ?? ctx.cursorParents[ctx.cursorParents.length - 1]
  if (!parent) return null
  const marker = document.createComment(text)
  parent.insertBefore(marker, ref ?? null)
  return marker
}

/**
 * 元素级 PendingNode + 采纳后钩子：先按标准协议采纳（重放 props、游标
 * 对齐子节点），再执行 `post`——挂 effect、trackCleanup 等需要真实节点
 * 的工作。rebuild 走标准重建路径（水合结束后的分支切换）。
 */
export function hydratePendingElement(tag: string, props: Props, post?: (el: Node) => void): Node {
  return new PendingNode(
    "element",
    el => {
      hydrateElement(el!, tag, props)
      post?.(el!)
      return [el!]
    },
    () => jsx(tag, props),
    tag,
    hasInnerHTMLProp(props) ? undefined : props.children,
  ) as unknown as Node
}
/**
 * 解析一个 PendingNode 并把组件 owner 清理挂到采纳出的首个真实节点。
 * 水合路径上的所有 PendingNode 解析（hydrateValue / 组件 ref 包装 /
 * Suspend 内容对齐）都必须经过这里，否则组件内 effect 在路由切换后泄漏。
 */
function resolvePending(node: PendingNode, el?: Node): Node[] {
  const resolve = (): Node[] => {
    const nodes = el === undefined ? node.resolve() : node.resolve(el)
    // 组件体 owner 在产出 PendingNode 时无法挂到节点；采纳出真实节点后
    // 补挂到首个节点，路由切换/分支换出清理节点时才能释放组件内 effect。
    for (const owner of takePendingOwners(node)) owner.resolve(nodes)
    return nodes
  }
  // 当前已有活跃上下文（同步水合栈，或 Suspend 迟到内容重新进入的根）时以
  // 它为准——同一 PendingNode 被另一个根采纳时，游标归属当前根；只有栈为空
  // 时才回退到节点创建时捕获的上下文。
  return currentContext() !== null ? resolve() : withContext(node.ctx, resolve)
}

/**
 * 在游标当前位置的父元素上物化一批客户端重建节点：`replace` 存在时原位替换
 * 它，否则追加到父元素末尾（父元素取当前元素栈顶）。重建在 `withClientBuild`
 * 内执行，使 `jsx` / 控制流组件走客户端物化路径而非再次产出 PendingNode。
 */
function rebuildNodes(rebuild: () => unknown, replace?: Node): Node[] {
  const ctx = requireContext()
  const nodes = withClientBuild(() => toNodes(rebuild()))
  const parent = replace?.parentNode ?? ctx.cursorParents[ctx.cursorParents.length - 1]
  if (parent) {
    for (const n of nodes) {
      applyScopeRoots(n, parent)
      parent.insertBefore(n, replace ?? null)
    }
    if (replace && replace.parentNode === parent) parent.removeChild(replace)
  }
  return nodes
}

/** 用 PendingNode 的 rebuild 物化客户端节点，并兑现组件 owner 的生命周期。 */
function rebuildPending(node: PendingNode, replace?: Node): Node[] {
  if (!node.rebuild) return []
  const nodes = rebuildNodes(node.rebuild, replace)
  for (const owner of takePendingOwners(node)) owner.resolve(nodes)
  return nodes
}

/**
 * 标记失配的恢复路径：`recover: "client"` 时用控制流组件的客户端重建替换
 * 错位节点（或追加到末尾），返回重建出的节点（含新建的注释锚）；不可恢复时
 * 返回空数组。
 */
function recoverMarker(
  rebuild: (() => Node) | undefined,
  misplaced: Node | undefined,
  info: { message: string; expected?: string; found?: string },
): Node[] {
  const ctx = requireContext()
  const canRecover = ctx.recover === "client" && rebuild !== undefined
  reportMismatch({
    kind: "marker",
    message: info.message,
    expected: info.expected,
    found: info.found,
    node: misplaced,
    recovered: canRecover,
  })
  if (!canRecover) return []
  return rebuildNodes(rebuild!, misplaced)
}

/**
 * 采纳一个值对应的现有节点（按 SSR 标记与结构逐一对齐）。除了 hydrate()
 * 内部，`./hydrate` 子路径把它提供给需要自定义采纳流程的包（如
 * @kikojs/router 的 Outlet：在 PendingNode resolve 里采纳路由组件输出）。
 */
export function hydrateValue(value: unknown): Node[] {
  if (isLazy(value)) return hydrateValue(realizeLazy(value))
  if (value == null || value === false || value === true) return []
  if (isSignal(value)) return hydrateSignalChild(value as WatchableSignal<unknown>)
  // 普通函数不是可渲染值：控制流 thunk 只存在于 Show/For/ErrorBoundary/
  // NoSSR/Suspend 的插槽里。函数子值若走到这里（如水合分支里误传组件函数），
  // 必须 fail-fast，而不是落入 unsupported 报告后被静默丢弃。
  assertRenderableValue(value, "hydration children")
  if (value instanceof PendingNode) {
    if (value.kind === "element") {
      const ctx = requireContext()
      const el = take()
      if (!el) {
        const canRecover = ctx.recover === "client" && value.rebuild !== undefined
        reportMismatch({
          kind: "exhausted",
          message: "expected element, ran out of nodes",
          expected: value.tag === undefined ? undefined : `<${value.tag}>`,
          recovered: canRecover,
        })
        if (canRecover) return rebuildPending(value)
        return []
      }
      if (value.tag !== undefined) {
        const expected = value.tag.toLowerCase()
        const isElement = el.nodeType === Node.ELEMENT_NODE
        const actual = isElement ? (el as Element).tagName.toLowerCase() : el.nodeName.toLowerCase()
        if (!isElement || actual !== expected) {
          const canRecover = ctx.recover === "client" && value.rebuild !== undefined
          reportMismatch({
            kind: isElement ? "tag" : "node-type",
            message:
              `tag mismatch: expected <${value.tag}>, ` +
              `found ${(el as Element).tagName ?? el.nodeName}`,
            expected: `<${value.tag}>`,
            found: isElement ? (el as Element).tagName : el.nodeName,
            node: el,
            recovered: canRecover,
          })
          if (canRecover) return rebuildPending(value, el)
        }
      }
      return resolvePending(value, el)
    }
    return resolvePending(value)
  }
  if (isPromiseLike(value)) {
    throw new Error("Promise rendered outside <Suspend> — wrap async components in <Suspend>")
  }
  if (typeof value === "string" || typeof value === "number") {
    const expected = String(value)
    // SSR 对空字符串不产出文本节点（信号路径是 `<!---->` 后没有内容），
    // 直接返回 []，不消费游标——否则会误取相邻兄弟节点并误报。
    if (expected === "") return []
    const ctx = requireContext()
    const node = take()
    if (!node || node.nodeType !== Node.TEXT_NODE) {
      const canRecover = ctx.recover === "client"
      reportMismatch({
        kind: node ? "node-type" : "exhausted",
        message: "expected text node",
        expected,
        found: node ? node.nodeName : undefined,
        node,
        recovered: canRecover,
      })
      if (!canRecover) return []
      // 失配恢复：用客户端文本节点替换错位节点（或追加到父元素末尾），
      // 不再把游标停在错误节点后继续级联错位。
      const text = document.createTextNode(expected)
      const parent = node?.parentNode ?? ctx.cursorParents[ctx.cursorParents.length - 1]
      if (parent) {
        parent.insertBefore(text, node ?? null)
        if (node && node.parentNode === parent) parent.removeChild(node)
      }
      return [text]
    }
    const text = node as Text
    const content = text.textContent ?? ""
    if (content !== expected) {
      if (content.startsWith(expected)) {
        // HTML 解析器合并相邻文本节点：SSR 输出的信号快照（<!---->0）可能已与
        // 紧随其后的文本（"，doubled = "）合并成一个节点。按期望值前缀拆分，
        // 多余部分归还游标，保持"一个值 = 一个节点"的水合对齐协议。
        const rest = text.splitText(expected.length)
        ctx.cursor.splice(ctx.cursorPos, 0, rest)
      } else {
        // 失配：服务端快照与客户端初始值不一致。以客户端值为准回填（客户端
        // 是后续唯一的事实来源），并明确告警，避免静默保留过期内容。
        reportMismatch({
          kind: "text",
          message: `text mismatch: expected "${expected}", found "${content}"`,
          expected,
          found: content,
          node: text,
          recovered: true,
        })
        text.textContent = expected
      }
    }
    return [text]
  }
  if (Array.isArray(value)) {
    const out: Node[] = []
    for (const item of value) out.push(...hydrateValue(item))
    return out
  }
  if (value instanceof Node) {
    // 客户端构建的真实节点：SSR 无法序列化，按对应数量的现有节点对齐
    const ctx = requireContext()
    const node = take()
    if (!node) {
      const canRecover = ctx.recover === "client"
      reportMismatch({
        kind: "exhausted",
        message: "expected node, ran out of nodes",
        recovered: canRecover,
      })
      if (canRecover) {
        const nodes = withClientBuild(() => toNodes(value))
        const parent = ctx.cursorParents[ctx.cursorParents.length - 1]
        if (parent) {
          for (const n of nodes) {
            applyScopeRoots(n, parent)
            parent.appendChild(n)
          }
        }
        return nodes
      }
      return []
    }
    if (!sameNodeShape(value, node)) {
      const canRecover = ctx.recover === "client"
      reportMismatch({
        kind: "node-type",
        message: `node mismatch: expected ${describeNode(value)}, ` + `found ${describeNode(node)}`,
        expected: describeNode(value),
        found: describeNode(node),
        node,
        recovered: canRecover,
      })
      if (!canRecover) return [node]
      const nodes = withClientBuild(() => toNodes(value))
      const parent = node.parentNode ?? ctx.cursorParents[ctx.cursorParents.length - 1]
      if (parent) {
        for (const n of nodes) {
          applyScopeRoots(n, parent)
          parent.insertBefore(n, node)
        }
        if (node.parentNode === parent) parent.removeChild(node)
      }
      return nodes
    }
    return [node]
  }
  reportMismatch({
    kind: "unsupported",
    message: `unsupported value in children: ${String(value)}`,
  })
  return []
}

/** 客户端真实节点与 SSR 节点是否同类（元素按 tag 比较；文本/注释按类型）。 */
function sameNodeShape(client: Node, server: Node): boolean {
  if (client.nodeType !== server.nodeType) return false
  if (client.nodeType === Node.ELEMENT_NODE) {
    return (client as Element).tagName.toLowerCase() === (server as Element).tagName.toLowerCase()
  }
  return true
}

/** 流式 SSR 的迟到内容传输节点（`<template data-kiko-suspend>` 与其后的
 *  替换 `<script data-kiko-suspend-apply>`），以及信号状态脚本（`kiko-state`）。
 *  它们不是渲染内容：浏览器解析流时替换脚本会自行删掉，状态脚本会被
 *  `hydrate()` 读取；水合时直接丢弃且不计为多余节点。 */
function isHydrationMetadataNode(node: Node): boolean {
  if (node.nodeType !== Node.ELEMENT_NODE) return false
  const el = node as Element
  const tag = el.tagName.toLowerCase()
  if (tag === "template" && el.hasAttribute(SUSPEND_TEMPLATE_ATTR)) return true
  if (tag === "script" && el.hasAttribute(SUSPEND_APPLY_ATTR)) return true
  return tag === "script" && el.id === SIGNAL_STATE_SCRIPT_ID
}

function describeNode(node: Node): string {
  if (node.nodeType === Node.ELEMENT_NODE) return `<${(node as Element).tagName.toLowerCase()}>`
  return node.nodeName
}

function describeFound(node: Node | undefined): string | undefined {
  if (!node) return undefined
  if (node.nodeType === Node.COMMENT_NODE) return `<!--${(node as Comment).data}-->`
  return describeNode(node)
}

/** 游标节点是否正好是期望的注释标记。 */
function isMarker(node: Node | undefined, expected: string): node is Comment {
  return (
    node !== undefined && node.nodeType === Node.COMMENT_NODE && (node as Comment).data === expected
  )
}

/** 元素：采纳 el，重放 props（挂监听 / 信号 / 属性），递归采纳子节点 */
function hydrateElement(el: Node, tag: string, props: Props): void {
  const ctx = requireContext()
  // innerHTML 声明（即使 null/undefined）即接管内容槽：SSR 输出原始内容并
  // 忽略 children；水合时跳过 children 采纳与 extra 判定，避免把 innerHTML
  // 产生的子节点误报为多余节点。signal innerHTML 的绑定由 setProp 建立。
  const innerHTMLOwned = hasInnerHTMLProp(props)
  for (const key of Object.keys(props)) {
    if (key === "children") continue
    setProp(el as Parameters<typeof setProp>[0], key, props[key])
  }
  const savedCursor = ctx.cursor
  const savedPos = ctx.cursorPos
  ctx.cursor = Array.from(el.childNodes)
  ctx.cursorPos = 0
  ctx.cursorParents.push(el)
  ctx.adoptPath.push(tag)
  try {
    if (!innerHTMLOwned) hydrateValue(props.children)
    if (!innerHTMLOwned && ctx.cursorPos < ctx.cursor.length) {
      const leftover = ctx.cursor.slice(ctx.cursorPos)
      const extra: Node[] = []
      for (const n of leftover) {
        if (isHydrationMetadataNode(n)) {
          if (n.parentNode === el) el.removeChild(n)
        } else {
          extra.push(n)
        }
      }
      if (extra.length > 0) {
        const recovered = ctx.recover === "client"
        reportMismatch({
          kind: "extra",
          message: `unmatched children remain in <${tag}> (${extra.length})`,
          recovered,
        })
        if (recovered) {
          for (const n of extra) {
            if (n.parentNode === el) el.removeChild(n)
          }
        }
      }
    }
  } finally {
    ctx.adoptPath.pop()
    ctx.cursorParents.pop()
    ctx.cursor = savedCursor
    ctx.cursorPos = savedPos
  }
}
export function hydrateJsx(
  tag: string | Component<any> | AsyncComponent<any>,
  props: Props | null,
): unknown {
  const p = props ?? ({} as Props)

  if (typeof tag === "function") {
    // 组件：透传其返回值（PendingNode / 数组 / 文本），由父级游标对齐
    // 惰性原型：组件体推迟到游标采纳该 children 时执行，保持
    // 采纳顺序 == 求值顺序 == 文档序；ref 剥离后在元素采纳完成时触发
    const ref = p.ref
    if (ref == null) return new KikoLazy(() => tag(p), tag, p) as unknown as unknown
    const rest = { ...p } as Props
    delete rest.ref
    return new KikoLazy(() => adoptComponentRef(tag(rest), ref), tag, rest) as unknown as unknown
  }

  if (tag === "style") {
    // <style>：采纳现有元素（SSR 已输出；不做 constructable sheet 优化）
    return new PendingNode(
      "element",
      el => [el!],
      () => Style(p as StyleProps),
      "style",
    )
  }

  return new PendingNode(
    "element",
    el => {
      hydrateElement(el!, tag, p)
      return [el!]
    },
    () => jsx(tag, p),
    tag,
    hasInnerHTMLProp(p) ? undefined : p.children,
  )
}

export function hydrateFragment(children: unknown): PendingNode {
  return new PendingNode(
    "group",
    () => hydrateValue(children),
    // 水合结束后的分支换入(Show/For 切回一个 fragment 分支)走客户端重建:没有
    // rebuild 时 toNodes 会把 PendingNode 兜底成 "[object Object]" 文本——与
    // hydrateStyle 同理。重建产出 DocumentFragment,由 toNodes 展平为子节点。
    () => Fragment({ children }),
    undefined,
    children,
  )
}

export function hydrateStyle(props: StyleProps): PendingNode {
  // Match client/SSR `<Style>`: resolve/validate the css children so a plain
  // function is rejected instead of being silently ignored while adopting the
  // SSR `<style>` element.
  extractCssText(props.children)
  return new PendingNode(
    "element",
    el => [el!],
    // 水合后分支切换（如 Show 重建）走客户端 Style:没有 rebuild 时
    // PendingNode 会被 toNodes 兜底转成 "[object Object]" 文本
    () => Style(props),
    "style",
  )
}

/**
 * 组件根的 ref 在水合期的触发点：元素级 PendingNode 采纳（hydrateElement
 * 重放 props）完成后以真实元素触发；组级/非节点输出无法确定唯一元素，
 * 原型下告警跳过。
 */
export function adoptComponentRef(node: unknown, ref: unknown): unknown {
  if (node instanceof PendingNode && node.kind === "element") {
    return new PendingNode(
      "element",
      el => {
        const out = resolvePending(node, el!)
        if (el instanceof Node && el.nodeType === Node.ELEMENT_NODE)
          setRef(el as Parameters<typeof setRef>[0], ref)
        return out
      },
      node.rebuild,
      node.tag,
    )
  }
  if (node != null) {
    // 水合期走结构化诊断；若该惰性组件在水合结束后的分支切换中才被物化，
    // 没有根上下文可归属，退回普通告警（与客户端语义一致）。
    if (currentContext() === null) {
      console.warn("[kiko] ref on a component that does not return a single element is ignored")
    } else {
      reportMismatch({
        kind: "unsupported",
        message: "ref on a component that does not return a single element is ignored",
      })
    }
  }
  return node
}

/** 信号子节点：采纳 `<!---->` 标记 + 快照内容，挂 watcher */
function hydrateSignalChild(signal: WatchableSignal<unknown>): Node[] {
  const ctx = requireContext()
  const marker = take()
  let anchor: Node
  let current: Node[]
  if (!marker || marker.nodeType !== Node.COMMENT_NODE) {
    const canRecover = ctx.recover === "client"
    reportMismatch({
      kind: "marker",
      message: "expected signal marker comment",
      expected: "comment",
      found: describeFound(marker),
      node: marker,
      recovered: canRecover,
    })
    if (!canRecover) return []
    // 失配恢复：客户端重建 `<!---->` 锚点与当前信号值，原位替换错位节点，
    // 避免后续兄弟继续错位。
    anchor = document.createComment("")
    current = withClientBuild(() => toNodes(signal.get()))
    const parent = marker?.parentNode ?? ctx.cursorParents[ctx.cursorParents.length - 1]
    if (parent) {
      parent.insertBefore(anchor, marker ?? null)
      const ref = anchor.nextSibling
      for (const n of current) {
        applyScopeRoots(n, parent)
        parent.insertBefore(n, ref)
      }
      if (marker && marker.parentNode === parent) parent.removeChild(marker)
    }
  } else {
    anchor = marker
    current = hydrateValue(signal.get())
  }
  // 初始快照登记:本数组持有 value 内嵌套控制流的节点,后续换出才能被补丁
  trackSnapshot(current)
  const render = (): void => {
    current = swapNodes(anchor, current, toNodes(signal.get()))
  }
  const watcher = watchSignal(signal, render)
  trackWatcher(anchor, watcher)
  trackCleanup(anchor, () => {
    for (const n of current) cleanupWatchers(n)
    untrackSnapshot(current)
    current = []
  })
  return [anchor, ...current]
}

/**
 * 分支值物化:惰性组件先 realize(水合模式下组件体产出 PendingNode),再走
 * rebuild(客户端模式重建,不消费游标);其余值走 toNodes。Show/Suspend/
 * ErrorBoundary 的分支切换共用。
 */
function toBranchNodes(value: unknown): Node[] {
  if (isLazy(value)) return toBranchNodes(realizeLazy(value))
  if (value instanceof PendingNode && value.rebuild) return toNodes(value.rebuild())
  return toNodes(value)
}

export function hydrateShow(props: {
  when: unknown
  fallback?: unknown
  children: unknown | ((value: unknown) => unknown)
}): PendingNode {
  assertReactiveSource(props.when, "Show", "when")
  const rebuild = (): Node => jsx(Show as unknown as Component<any>, props as Props)
  return new PendingNode(
    "group",
    () => {
      const marker = take()
      if (!isMarker(marker, SHOW_MARKER)) {
        return recoverMarker(rebuild, marker, {
          message: "expected show marker",
          expected: `<!--${SHOW_MARKER}-->`,
          found: describeFound(marker),
        })
      }
      // 分支求值（与客户端 Show 同语义）：
      // - 函数 children / fallback 是渲染 thunk：每次求值建立独立 owner（其中
      //   的组件可返回 null/空数组而仍在可见期间存活），换出时由分支簿记释放；
      // - 静态（非函数）分支按值身份缓存同一批节点：换出保留 watcher，换回复用。
      // 函数 fallback 接收当前 falsy 条件值（与函数 children 接收 truthy 值对称）。
      interface Branch {
        value: unknown
        dispose?: () => void
        /** 静态分支（非 thunk 来源）：节点缓存复用，换出时保留 watcher */
        retained: boolean
        truthy: boolean
      }
      const evaluateBranch = (cond: unknown): Branch => {
        const truthy = isTruthy(cond)
        if (truthy) {
          if (isRenderThunk(props.children)) {
            const { value, dispose } = runWithOwner(() =>
              (props.children as (value: unknown) => unknown)(cond),
            )
            return { value, dispose, retained: false, truthy: true }
          }
          return { value: props.children, retained: true, truthy: true }
        }
        if (isRenderThunk(props.fallback)) {
          const { value, dispose } = runWithOwner(() =>
            (props.fallback as (value: unknown) => unknown)(cond),
          )
          return { value, dispose, retained: false, truthy: false }
        }
        return { value: props.fallback, retained: true, truthy: false }
      }
      // 切换分支时无法用游标采纳（水合已结束）：PendingNode 走 rebuild 重建，
      // 其余值走 toNodes。初次采纳仍用 hydrateValue 对齐 SSR 现有节点。
      const staticCache = new Map<unknown, Node[]>()
      const toRetainedNodes = (value: unknown): Node[] => {
        const cached = staticCache.get(value)
        if (cached) return cached
        const nodes = toBranchNodes(value)
        staticCache.set(value, nodes)
        return nodes
      }
      const branches = createBranchManager(marker)
      // 初次采纳的节点若来自静态分支,同样进缓存并保留——首个 toggle 不得
      // 清理它们(否则换回时是另一批节点)
      const initial = evaluateBranch(unwrap(props.when))
      const initialNodes = hydrateValue(initial.value)
      branches.adopt(initialNodes, initial.dispose)
      if (initial.retained) staticCache.set(initial.value, initialNodes)
      let currentRetained = initial.retained
      let lastValue: unknown = initial.value
      let lastTruthy = initial.truthy
      const render = (): void => {
        const cond = unwrap(props.when)
        const truthy = isTruthy(cond)
        // 静态分支在真值不变时短路；函数分支（thunk）在每次 when 通知时都重跑
        // （truthy → truthy 也重跑），与客户端 Show 一致。
        const selectedIsStatic = truthy
          ? !isRenderThunk(props.children)
          : !isRenderThunk(props.fallback)
        if (truthy === lastTruthy && selectedIsStatic) return
        lastTruthy = truthy
        const next = evaluateBranch(cond)
        // 同值且命中缓存静态分支时跳过换入（同一批节点的重插是纯浪费）。
        if (next.retained && currentRetained && Object.is(next.value, lastValue)) return
        const nodes = next.retained ? toRetainedNodes(next.value) : toBranchNodes(next.value)
        branches.swap(nodes, currentRetained, next.dispose)
        currentRetained = next.retained
        lastValue = next.value
      }
      if (isSignal(props.when)) {
        const signal = props.when as WatchableSignal<unknown>
        const watcher = watchSignal(signal, render)
        trackWatcher(marker, watcher)
      }
      trackCleanup(marker, () => branches.cleanup())
      return [marker, ...branches.current]
    },
    rebuild,
  )
}

/**
 * NoSSR 水合：采纳 SSR 输出的骨架，真实内容推迟到水合同步栈之后填充——
 * children 的信号在恢复窗口关闭后创建，不与 SSR 捕获槽错位（SSR 从未执行 children）。
 * 填充失败（children 抛错）上报并保留骨架；宿主提前 dispose 时取消填充。
 */
export function hydrateNoSSR(props: { fallback?: unknown; children: unknown }): PendingNode {
  const rebuild = (): Node => jsx(NoSSR as unknown as Component<any>, props as Props)
  return new PendingNode(
    "group",
    () => {
      const marker = take()
      if (!isMarker(marker, NOSSR_MARKER)) {
        return recoverMarker(rebuild, marker, {
          message: "expected nossr marker",
          expected: `<!--${NOSSR_MARKER}-->`,
          found: describeFound(marker),
        })
      }
      const skeleton = hydrateValue(props.fallback)
      // skeleton 是 swapNodes 的 old:登记后,微任务填充前若有嵌套换出,补丁会
      // 让这次填充只清理仍然属于骨架的节点
      trackSnapshot(skeleton)
      let alive = true
      // 洞内组件体的生命周期归属：填充同步栈里创建的 effect 随空洞回收，
      // 不会因为微任务里没有活跃 owner 而被丢弃或永久滞留。
      const owner = createOwner()
      trackCleanup(marker, () => {
        alive = false
        owner.dispose()
        untrackSnapshot(skeleton)
      })
      queueMicrotask(() => {
        if (!alive) return
        try {
          runInOwner(owner, () => {
            swapNodes(
              marker,
              skeleton,
              toNodes(isRenderThunk(props.children) ? props.children() : props.children),
            )
          })
        } catch (err) {
          reportError(err)
        }
      })
      return [marker, ...skeleton]
    },
    rebuild,
  )
}
export function hydrateFor(props: {
  each: unknown
  getKey?: (item: unknown, index: number) => unknown
  children: (item: unknown, index: ReactiveAccessor<number>) => unknown
}): PendingNode {
  assertReactiveSource(props.each, "For", "each")
  const rebuild = (): Node => jsx(For as unknown as Component<any>, props as Props)
  return new PendingNode(
    "group",
    () => {
      const marker = take()
      if (!isMarker(marker, FOR_MARKER)) {
        return recoverMarker(rebuild, marker, {
          message: "expected for marker",
          expected: `<!--${FOR_MARKER}-->`,
          found: describeFound(marker),
        })
      }
      const getKey = props.getKey
      // 更新路径与 flow.ts 完全共用同一引擎(ForCore);水合特有的是初次采纳:
      // 逐游标消费现有节点,不能整表重建——通过 render 钩子注入 hydrateValue,
      // 条目模型与 keyed/identity 更新逻辑全部复用引擎实现。
      const core = createForCore({ marker, children: props.children, render: hydrateValue })

      const adopt = (): void => {
        const list = unwrap(props.each) as readonly unknown[]
        if (getKey) core.adoptKeyed(list, getKey)
        else core.adoptIdentity(list)
      }

      const render = (): void => {
        const list = unwrap(props.each) as readonly unknown[]
        if (getKey) core.keyed(list, getKey)
        else core.identity(list)
      }

      adopt()
      if (isSignal(props.each)) {
        const signal = props.each as WatchableSignal<readonly unknown[]>
        const watcher = watchSignal(signal, render)
        trackWatcher(marker, watcher)
      }
      trackCleanup(marker, () => core.dispose())
      return [marker, ...core.current]
    },
    rebuild,
  )
}

export function hydrateErrorBoundary(props: {
  fallback?: unknown | ((error: unknown) => unknown)
  onError?: (error: unknown) => void
  resetSignal?: Signal.State<unknown>
  errorSignal?: Signal.State<unknown>
  children: () => unknown
}): PendingNode {
  const rebuild = (): Node => jsx(ErrorBoundary as unknown as Component<any>, props as Props)
  return new PendingNode(
    "group",
    () => {
      const marker = take()
      if (!isMarker(marker, ERROR_BOUNDARY_MARKER)) {
        return recoverMarker(rebuild, marker, {
          message: "expected error-boundary marker",
          expected: `<!--${ERROR_BOUNDARY_MARKER}-->`,
          found: describeFound(marker),
        })
      }
      const branches = createBranchManager(marker)
      let fallbackNodes: Node[] | null = null
      let currentIsFallback = false
      let active = true
      // 与客户端 ErrorBoundary 相同的驱动信号：children 在 computed 内求值，
      // 信号变化 / reset 都能重渲染——修复水合后完全失去响应性的问题。
      const reset = props.resetSignal ?? new Signal.State<unknown>(undefined)
      const error = props.errorSignal ?? new Signal.State<unknown>(null)
      const childrenComputed = new Signal.Computed<unknown>(() => {
        reset.get()
        return props.children()
      })

      // 每次渲染（初次水合采纳 / 信号驱动 / reset）建立独立 owner：函数
      // children / fallback 里返回 null 的组件在可见期间存活，换出时释放。
      const renderFallback = (err: unknown): { nodes: Node[]; dispose?: () => void } => {
        // 函数 fallback 每次按错误重建;静态 fallback 缓存复用。PendingNode
        // 走 rebuild,不消费水合游标
        const fallback = props.fallback
        if (isRenderThunk(fallback)) {
          const { value: nodes, dispose } = runWithOwner(() =>
            toBranchNodes((fallback as (error: unknown) => unknown)(err)),
          )
          return { nodes, dispose }
        }
        if (!fallbackNodes) fallbackNodes = toBranchNodes(fallback)
        return { nodes: fallbackNodes }
      }

      const fail = (e: unknown): void => {
        error.set(e)
        try {
          props.onError?.(e)
        } catch {
          // onError 是用户代码，不能破坏错误边界
        }
        const { nodes, dispose } = renderFallback(e)
        branches.swap(nodes, currentIsFallback, dispose)
        currentIsFallback = !isRenderThunk(props.fallback)
      }

      // 异步错误（Suspend reject / 晚到解析抛错）沿 owner 链找到本边界
      const boundaryHandler: AsyncErrorHandler = {
        handle(e) {
          if (!active || untrack(() => error.get()) !== null) return false
          fail(e)
          return true
        },
      }

      // 初次水合：通过 childrenComputed 采纳（依赖在水合期就建立，
      // 信号变化才能驱动后续重渲染）；抛错采纳 fallback
      const initialOwner = createOwner()
      setOwnerErrorBoundary(initialOwner, boundaryHandler)
      try {
        const nodes = runInOwner(initialOwner, () => hydrateValue(childrenComputed.get()))
        branches.adopt(nodes, initialOwner.dispose)
        currentIsFallback = false
      } catch (e) {
        initialOwner.dispose()
        error.set(e)
        try {
          props.onError?.(e)
        } catch {
          // onError 是用户代码，不能破坏错误边界
        }
        const fallback = props.fallback
        const { value: nodes, dispose } = isRenderThunk(fallback)
          ? runWithOwner(() => hydrateValue((fallback as (error: unknown) => unknown)(e)))
          : { value: hydrateValue(fallback), dispose: undefined }
        branches.adopt(nodes, dispose)
        if (!isRenderThunk(props.fallback)) {
          fallbackNodes = nodes
          currentIsFallback = true
        } else {
          currentIsFallback = false
        }
      }

      const render = (): void => {
        const currentError = untrack(() => error.get())
        if (currentError !== null) {
          const { nodes, dispose } = renderFallback(currentError)
          branches.swap(nodes, currentIsFallback, dispose)
          currentIsFallback = !isRenderThunk(props.fallback)
          return
        }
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

      const watcher = watchSignal(childrenComputed, () => {
        if (untrack(() => error.get()) === null) render()
      })
      trackWatcher(marker, watcher)

      const resetWatcher = watchSignal(reset, () => {
        if (untrack(() => error.get()) === null) return
        reset.get()
        error.set(null)
        render()
        // Already watching `childrenComputed`; re-arm without re-adding it.
        watcher.watch()
      })
      trackWatcher(marker, resetWatcher)

      trackCleanup(marker, () => {
        active = false
        branches.cleanup()
        fallbackNodes = null
      })
      return [marker, ...branches.current]
    },
    rebuild,
  )
}

/** 把 Suspend 的解析值对齐到 SSR 采纳的节点：水合期构建的 PendingNode 逐节点
 *  对齐（挂上绑定），客户端构建的真实节点直接使用 */
function hydrateResolvedContent(value: unknown, adopted: Node[]): Node[] {
  if (!isHydrating()) {
    // 真实节点(水合结束后客户端构建)统一走 toNodes:与分支/条目路径共用同一条
    // 物化规则,DocumentFragment 会被展平——单节点形态([v])会让 fragment 变空
    // 后仍留在快照里,下一次换出 removeChild 抛 NotFoundError。
    return toNodes(value)
  }
  const ctx = requireContext()
  const savedCursor = ctx.cursor
  const savedPos = ctx.cursorPos
  // 同步水合期间解析 Suspend 内容:共用 adopted 游标,让 PendingNode / 数组 /
  // 信号绑定 / 文本按文档序逐节点对齐(信号先消费 marker 再采纳其值,避免
  // 把 PendingNode 当成客户端节点去 toNodes(rebuild) 导致递归)。
  ctx.cursor = adopted
  ctx.cursorPos = 0
  try {
    return hydrateValue(value)
  } finally {
    ctx.cursor = savedCursor
    ctx.cursorPos = savedPos
  }
}

/**
 * 水合期异步探针：遍历 children 值树，执行惰性组件体（与 SSR 文档序一致，
 * 同时预热 Lazy 缓存），把遇到的 promise 收集进 probe 集合。只下钻元素 /
 * fragment 的 children（控制流 PendingNode 由各自的水合分支处理），不消费
 * 水合游标、不创建 DOM。探针发现 pending 时 Suspend 延迟整段 children 的
 * 采纳，待 promise 落地后再用已解析的缓存值水合。
 */
function probeSuspendValue(value: unknown, collection: AsyncCollection, seen: Set<object>): void {
  if (value == null || typeof value === "boolean") return
  if (typeof value === "string" || typeof value === "number") return
  if (isPromiseLike(value)) {
    collection.collect(value)
    return
  }
  if (isLazy(value)) {
    if (seen.has(value as object)) return
    seen.add(value as object)
    probeSuspendValue(realizeLazy(value), collection, seen)
    return
  }
  if (isSignal(value)) {
    if (seen.has(value as object)) return
    seen.add(value as object)
    probeSuspendValue((value as WatchableSignal<unknown>).get(), collection, seen)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) probeSuspendValue(item, collection, seen)
    return
  }
  if (value instanceof PendingNode) {
    if (seen.has(value as object)) return
    seen.add(value as object)
    if (value.probeChildren !== undefined) {
      probeSuspendValue(value.probeChildren, collection, seen)
    }
  }
}

export function hydrateSuspend(props: { fallback?: unknown; children: unknown }): PendingNode {
  const rebuild = (): Node => jsx(Suspend as unknown as Component<any>, props as Props)
  return new PendingNode(
    "group",
    () => {
      // 迟到内容的解析在微任务里运行：捕获当前根上下文，onResolved 时重新进入。
      const suspendCtx = requireContext()
      const marker = take()
      if (!isMarker(marker, SUSPEND_MARKER)) {
        return recoverMarker(rebuild, marker, {
          message: "expected suspend marker",
          expected: `<!--${SUSPEND_MARKER}-->`,
          found: describeFound(marker),
        })
      }
      // 采纳 SSR 内容直到 <!--/suspend-->；流式 SSR 的 pending 边界在 fallback
      // 区段 `<!--suspend-fallback[:id]-->…<!--/suspend-fallback-->` 之间输出
      // fallback。采纳时去掉这对外层区段标记（保留其内容），与客户端
      // Suspense（无 fallback 区段）的输出对齐；迟到内容由流内联脚本/水合后的
      // 客户端加载各自换入。
      const adopted: Node[] = []
      let fallbackDepth = 0
      while (suspendCtx.cursorPos < suspendCtx.cursor.length) {
        const node = take()
        if (
          node &&
          node.nodeType === Node.COMMENT_NODE &&
          (node as Comment).data === SUSPEND_END_MARKER
        ) {
          break
        }
        if (node && node.nodeType === Node.COMMENT_NODE) {
          const data = (node as Comment).data
          if (isSuspendFallbackStartMarker(data)) {
            fallbackDepth++
            continue
          }
          if (data === SUSPEND_FALLBACK_END_MARKER && fallbackDepth > 0) {
            fallbackDepth--
            continue
          }
        }
        if (node) adopted.push(node)
      }
      const branches = createBranchManager(marker)
      branches.adopt(adopted)
      let seq = 0
      // fallback 与客户端 Suspend 一致:静态 fallback 是同一批节点,反复换入
      // 换出保留 watcher(否则挂起 → 解析 → 再挂起后 fallback 内部绑定死亡);
      // 函数 fallback 每次挂起重新求值、换出时释放 owner。
      // PendingNode 走 rebuild,不消费水合游标。
      let fallbackNodes: Node[] | null = null
      let currentIsFallback = false
      // 每一代异步 children 的 owner（同客户端 Suspend）
      let activeOwner: ComponentOwner | null = null

      const renderFallback = (): void => {
        const fallback = props.fallback
        if (isRenderThunk(fallback)) {
          const { value: nodes, dispose } = runWithOwner(() => toBranchNodes(fallback()))
          branches.swap(nodes, currentIsFallback, dispose)
          currentIsFallback = false
          return
        }
        if (!fallbackNodes) fallbackNodes = toBranchNodes(fallback)
        branches.swap(fallbackNodes, currentIsFallback)
        currentIsFallback = true
      }

      // children 读取（与客户端 Suspend 的 readChildren 一致）：纯函数是渲染
      // thunk（每代在 owner 内调用一次），其他 reactive source 解包当前值；
      // 品牌 accessor 仍是响应式源，不能被当 thunk 调用。
      const readChildren = (): unknown => {
        const source = props.children
        return isRenderThunk(source) ? source() : unwrap(source as WatchableSignal<unknown>)
      }

      const start = (showFallback: boolean): void => {
        const mySeq = ++seq
        activeOwner?.dispose()
        activeOwner = null
        const owner = createOwner()
        const boundary = getOwnerErrorBoundary(owner)
        let realized: unknown
        let probe: AsyncCollection
        try {
          const result = runInOwner(owner, () =>
            withAsyncCollection(collection => {
              const value = realizeLazy(readChildren())
              probeSuspendValue(value, collection, new Set())
              return value
            }),
          )
          realized = result.value
          probe = result.collection
        } catch (err) {
          owner.dispose()
          throw err
        }
        activeOwner = owner
        let fallbackShown = false
        const isStale = (): boolean => mySeq !== seq
        const showFallbackNow = (): void => {
          if (showFallback && !fallbackShown) {
            fallbackShown = true
            runInOwner(owner, renderFallback)
          }
        }
        const rejectGeneration = (err: unknown): void => {
          if (isStale()) return
          activeOwner = null
          owner.dispose()
          if (boundary?.handle(err)) return
          reportError(err)
        }
        const resolve = (): void => {
          try {
            while (true) {
              if (isStale()) return
              if (probe.pendingCount > 0) {
                showFallbackNow()
                probe.onSettled(
                  () => resolve(),
                  err => rejectGeneration(err),
                )
                return
              }
              if (isStale()) return
              const rejection = probe.firstRejection()
              if (rejection) {
                showFallbackNow()
                rejectGeneration(rejection.error)
                return
              }
              break
            }
            const resolved = resolveSettledValue(realized)
            runInOwner(owner, () =>
              withContext(suspendCtx, () =>
                branches.swap(
                  hydrateResolvedContent(resolved, adopted),
                  currentIsFallback,
                  owner.dispose,
                ),
              ),
            )
            currentIsFallback = false
            activeOwner = owner
          } catch (err) {
            rejectGeneration(err)
          }
        }
        resolve()
      }

      start(false)
      if (isSignal(props.children)) {
        const signal = props.children as WatchableSignal<unknown>
        const watcher = watchSignal(signal, () => {
          // 信号驱动的重渲染:挂起先 fallback,代际超车丢弃迟到结果
          start(true)
        })
        trackWatcher(marker, watcher)
      }
      trackCleanup(marker, () => {
        seq++ // 使在途 promise 的结果失效
        activeOwner?.dispose()
        activeOwner = null
        branches.cleanup()
        fallbackNodes = null
      })
      return [marker, ...branches.current]
    },
    rebuild,
  )
}

/** `hydrate()` 的选项。 */
export interface HydrateOptions {
  /**
   * 错位(游标耗尽/tag 不匹配/残留节点)从 console.error 升级为 throw——
   * 测试与 CI 用，正常路径零成本。
   */
  strict?: boolean
  /**
   * 失配恢复策略：`"warn"` 只报告并保持既有对齐行为；`"client"` 用客户端
   * 重建/回填替换错位的 SSR 节点（DOM 以客户端结果为准）；`true` 等价于
   * `"client"`，`false` 等价于 `"warn"`。默认开发/测试环境为 `"warn"`，
   * 生产环境为 `"client"`（静默回退到客户端重建）。`strict: true` 始终
   * 优先抛错。
   */
  recover?: HydrateRecover
  /**
   * 失配诊断回调：每次失配先调用它（先于 strict 抛错与 console.error），
   * 收到结构化描述（kind/message/path/position/expected/found/recovered）。
   * 生产静默回退时仍会调用，用于埋点/上报。
   */
  onMismatch?: (mismatch: HydrateMismatch) => void
  /**
   * 服务端序列化的信号状态（JSON 字符串 / envelope 对象）。
   * 不传时自动查找容器内（或文档中）的 `<script id="kiko-state">` 并恢复；
   * 找不到则按客户端初始值水合。
   */
  state?: string | SerializedSignalState
}

/**
 * 水合：把根节点/根 thunk 渲染的组件树对齐到 `container` 内由 SSR 产出的
 * 现有 DOM，挂上事件监听与信号绑定。返回 `dispose()` 用于卸载与清理。
 *
 * `root` 与 `render()` 接受同一组形态：真实 `Node` / 片段 / 数组 / 信号 /
 * 品牌 reactive accessor，或返回这些值的 thunk（`() => <App />`）。普通函数
 * 会被当作根 thunk 调用；品牌 reactive 节点是值，不会被当 thunk 调用。
 * 因此 `hydrate(<App />, container)` 与 `hydrate(() => <App />, container)`
 * 等价。
 *
 * 假设：客户端初始状态与 SSR 一致（信号快照、分支选择、列表内容）。
 * 服务端嵌入了信号状态（`renderToPage` 默认嵌入）时自动恢复，无需额外调用。
 */
export function hydrate(
  root: Renderable | (() => Renderable),
  container: Element,
  options?: HydrateOptions,
): () => void {
  // 状态来源：显式传入优先，否则查找容器内 / 文档中的 kiko-state 脚本。
  let statePayload: string | SerializedSignalState | undefined
  if (options?.state) {
    statePayload = options.state
  } else {
    const script =
      container.querySelector(`script[id="${SIGNAL_STATE_SCRIPT_ID}"]`) ??
      (typeof document !== "undefined"
        ? document.querySelector(`script[id="${SIGNAL_STATE_SCRIPT_ID}"]`)
        : null)
    if (script?.textContent) statePayload = script.textContent
  }

  // 嵌套 hydrate（root 内再次调用）复用外层根的恢复槽位与策略；顶层根各自
  // 独立，顺序水合多个根互不消费对方的状态槽、游标与 rootCleanups。
  // 显式传了 state 的嵌套根仍需独立窗口（它有自己的状态载荷）。
  const outer = currentContext()
  const ownedSlot = outer === null
  const ownsWindow = ownedSlot || options?.state !== undefined
  // 嵌套根若沿用外层根且带 state，则显式 state 仍覆盖本根（独立槽位）；否则
  // 复用外层槽位，使嵌套根继续消费外层正在进行的恢复窗口。
  const reuseOuterSlot = !ownedSlot && options?.state === undefined
  const ctx: HydrateContext = {
    cursor: [],
    cursorPos: 0,
    cursorParents: [],
    adoptPath: [],
    strict: options?.strict ?? outer?.strict ?? false,
    recover:
      options?.recover !== undefined
        ? resolveRecover(options.recover)
        : (outer?.recover ?? resolveRecover(undefined)),
    onMismatch: options?.onMismatch ?? outer?.onMismatch,
    rootCleanups: [],
    serializeSlot: reuseOuterSlot ? outer.serializeSlot : freshSerializeState(),
  }

  // 先推进 scope 计数器到 SSR 已占用的最大 data-kiko-vN：客户端随后新建的
  // <Style> 不会复用服务端 id（否则 scoped CSS 选择器会撞到旧作用域）。
  reserveScopeIds(container)
  // 同页多根（Islands）：首个水合根也不能复用尚未水合的兄弟根里的 id。
  if (container.ownerDocument) reserveDocumentScopeIds(container.ownerDocument)

  const evaluate = (): (() => void) =>
    runWithOwner(() => {
      contextStack.push(ctx)
      hydrateDepth++
      ctx.cursor = Array.from(container.childNodes)
      ctx.cursorPos = 0
      ctx.cursorParents.push(container)
      try {
        hydrateValue(resolveRootValue(root))
        if (ctx.cursorPos < ctx.cursor.length) {
          const leftover = ctx.cursor.slice(ctx.cursorPos)
          // 流式 Suspense 传输节点（模板/替换脚本）不是未匹配内容：先移除，
          // 只对其余真正多余的节点报告/恢复。
          const extra: Node[] = []
          for (const n of leftover) {
            if (isHydrationMetadataNode(n)) {
              if (n.parentNode === container) container.removeChild(n)
            } else {
              extra.push(n)
            }
          }
          if (extra.length > 0) {
            const recovered = ctx.recover === "client"
            reportMismatch({
              kind: "extra",
              message: `unmatched nodes remain in container (${extra.length})`,
              recovered,
            })
            // 客户端重建模式下多余的服务端节点会被移除，DOM 以客户端为准。
            if (recovered) {
              for (const n of extra) {
                if (n.parentNode === container) container.removeChild(n)
              }
            }
          }
        }
      } finally {
        ctx.cursorParents.pop()
        hydrateDepth--
        contextStack.pop()
      }
    }).dispose

  // 根 owner：组件返回 null/文本等无节点输出时，其内部 effect 仍能在
  // hydrate 的 disposer 里释放（节点路径由 cleanupWatchers 负责）。
  // 顶层根在独立恢复槽位内开启/关闭信号恢复窗口：restoreSignals 必须在组件
  // 求值之前、stopSignalRestore 必须在求值之后（含抛错路径）；嵌套根复用外层
  // 窗口，不重新开始/提前关闭。
  const disposeOwner = ownsWindow
    ? withSerializeSlot(ctx.serializeSlot, () => {
        if (statePayload !== undefined) restoreSignals(statePayload)
        try {
          return evaluate()
        } finally {
          stopSignalRestore()
        }
      })
    : evaluate()

  attachDelegationRoot(container)
  // 根 owner 挂在容器上：重复 hydrate 到同一容器时旧树的 cleanupWatchers
  // 也能释放其根 owner（disposer 内的 disposeOwner 幂等兜底）。
  trackCleanup(container, disposeOwner)
  return () => {
    detachDelegationRoot(container)
    // 水合根级清理先于 watcher 拆除（Router dispose 等与节点无关，但保证
    // cleanup 先拿到完整状态）
    for (const fn of ctx.rootCleanups.splice(0)) {
      try {
        fn()
      } catch (err) {
        reportError(err)
      }
    }
    cleanupWatchers(container)
    disposeOwner()
  }
}
