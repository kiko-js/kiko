/**
 * SSR 共享引擎：块树 IR + 叶序列化 + 控制流语义单源。
 *
 * 字符串模式（`ssr.ts` → `renderToFragment`）与流式模式（`ssr-stream.ts` →
 * `renderToStream`）是同一棵块树上的两个 walker：
 * - 字符串模式把整棵树 join 成一个字符串（`chunksToSSRValue`，全同步时保持同步）；
 * - 流式模式按文档序遍历，同步叶立即 flush，异步叶 await 后继续（`flushChunks`）。
 *
 * Show / For / ErrorBoundary / Suspend 的 SSR 语义（标记位置、truthy 判定、
 * children 函数调用约定、fallback 渲染、reject 上报）只在这里实现一次——
 * 两个模式的控制流组件都是对本模块 `control*` 的直接或薄包装引用。
 *
 * 元素序列化（`ssrJsx` / `streamJsx`）不在此单源化：scoped `<Style>` 需要把
 * scope 标记回溯到祖先 opening tag，字符串模式序列化完 children 后重写自身
 * opening tag 即可；流式模式 opening tag 已 flush、无法回溯（见 ssr-stream
 * 文件头的已知限制）。这是两个模式真实存在的结构性差异，不是重复实现。
 */

import {
  ERROR_BOUNDARY_MARKER,
  FOR_MARKER,
  SHOW_MARKER,
  NOSSR_MARKER,
  SIGNAL_MARKER_HTML,
  SUSPEND_END_MARKER,
  SUSPEND_MARKER,
  markerHtml,
} from "./markers"
import { isSignal, reportError } from "./signal"
import type { WatchableSignal } from "./signal"
import { isPromiseLike, isTruthy, unwrap } from "./shared"
import { isLazy, realizeLazy } from "./lazy-node"
import {
  assertReactiveSource,
  assertUniqueForKeys,
  createStaticReactiveAccessor,
  isReactiveNode,
} from "./reactive"
import type { ReactiveAccessor } from "./reactive"
import { assertRenderableChild, isIterableChild } from "./children"

/**
 * 控制流 children/fallback 的渲染 thunk：只有普通函数才是 thunk；带品牌标记的
 * 可调用 reactive accessor 仍然是值（信号绑定），不能被当作 thunk 调用。
 */
function isRenderThunk(value: unknown): value is (...args: unknown[]) => unknown {
  return typeof value === "function" && !isReactiveNode(value)
}

// ---------------------------------------------------------------------------
// 基础序列化原语（字符串模式与流式模式共用）
/**
 * 已序列化的 HTML 标记（区别于需要转义的纯文本字符串）。
 *
 * `scopeAttrs` 承载 scoped `<Style>` 需要挂到最近包含元素上的作用域属性。
 * 它随块树结构化传递、不进入 HTML 文本：如果把作用域标记写成 HTML 注释，
 * `<script>` / `<style>` 等 raw-text 内容里伪造的同名注释会被提取，进而
 * 注入到父元素的 opening tag 里（XSS）。
 */
export class SSRElement {
  constructor(
    readonly html: string,
    readonly scopeAttrs: readonly string[] = [],
  ) {}
}

export function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

export function escapeAttr(value: string): string {
  return escapeText(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;")
}

export function camelToKebab(key: string): string {
  return /[A-Z]/.test(key) ? key.replace(/[A-Z]/g, m => "-" + m.toLowerCase()) : key
}

export function escapeStyleText(css: string): string {
  // Prevent `</style>` in CSS from closing the element early and enabling
  // markup injection. The backslash keeps the HTML parser from seeing a tag
  // while remaining valid CSS text for the common breaking sequence.
  return css.replace(/<\/style/gi, "<\\/style")
}

// ---------------------------------------------------------------------------
// 块树：SSR 渲染的中间表示
// ---------------------------------------------------------------------------

/** 同步 HTML 片段（可立即输出） */
export type SyncChunk = { kind: "sync"; html: string }
/** 异步块：promise resolve 后产出子块树 */
export type AsyncChunk = { kind: "async"; promise: Promise<StreamChunk[]> }
/** 子块序列（保持文档序） */
export type SequenceChunk = { kind: "sequence"; chunks: StreamChunk[] }
/** 空块（null/false/void 等） */
export type EmptyChunk = { kind: "empty" }
/**
 * 作用域标记块：不输出任何 HTML，只把 scoped `<Style>` 的 scope 属性沿块树
 * 传递到最近的包含元素。与 `SSRElement.scopeAttrs` 同一条结构化通道。
 */
export type ScopeChunk = { kind: "scope"; attr: string }
/**
 * 流式悬浮区段（仅流式 walker 使用）：fallback 块立即输出，`content` 在
 * 边界外异步替换（流内联脚本把 fallback 区段替换为迟到内容）。字符串模式
 * 的 walker 不会看到该块——`controlSuspend` 在字符串模式直接等 promise。
 */
export type SuspenseChunk = {
  kind: "suspense"
  /** 流式输出中包住 fallback 的注释标记文本 */
  fallback: StreamChunk
  /** 迟到内容：resolve 后原位替换 fallback 区段 */
  content: Promise<StreamChunk[]>
}

export type StreamChunk =
  | SyncChunk
  | AsyncChunk
  | SequenceChunk
  | EmptyChunk
  | ScopeChunk
  | SuspenseChunk

/** 同步块工厂 @internal */
export function sync(html: string): SyncChunk {
  return { kind: "sync", html }
}

/** 作用域标记块工厂 @internal */
export function scopeChunk(attr: string): ScopeChunk {
  return { kind: "scope", attr }
}

/** 空块单例 */
const EMPTY: EmptyChunk = { kind: "empty" }

/** 类型守卫：值是否已是块树节点 */
function isStreamChunk(value: unknown): value is StreamChunk {
  return typeof value === "object" && value !== null && "kind" in value
}

// ---------------------------------------------------------------------------
// 核心：值 → 块树
// ---------------------------------------------------------------------------

/** 把任意 SSR 值转换为块树（已 chunk 化的值直接透传） */
export function streamValue(value: unknown): StreamChunk {
  if (value == null || value === false || value === true) return EMPTY
  if (isLazy(value)) return streamValue(realizeLazy(value))
  if (isStreamChunk(value)) return value
  if (value instanceof SSRElement) {
    if (value.scopeAttrs.length === 0) return sync(value.html)
    return {
      kind: "sequence",
      chunks: [...value.scopeAttrs.map(scopeChunk), sync(value.html)],
    }
  }
  if (isSignal(value)) {
    return {
      kind: "sequence",
      chunks: [sync(SIGNAL_MARKER_HTML), streamValue((value as WatchableSignal<unknown>).get())],
    }
  }
  if (isPromiseLike(value)) {
    return { kind: "async", promise: Promise.resolve(value).then(resolved => chunkify(resolved)) }
  }
  if (typeof value === "string" || typeof value === "number") return sync(escapeText(String(value)))
  if (Array.isArray(value)) {
    const chunks: StreamChunk[] = []
    for (const item of value) chunks.push(streamValue(item))
    return { kind: "sequence", chunks }
  }
  // Iterable children (Set / generator / custom iterable, strings excluded)
  // expand in order, mirroring the client's appendChild/toNodes.
  if (isIterableChild(value)) {
    const chunks: StreamChunk[] = []
    for (const item of value) chunks.push(streamValue(item))
    return { kind: "sequence", chunks }
  }
  // 普通函数不是可渲染值：控制流 thunk 只存在于 Show/For/ErrorBoundary/
  // NoSSR/Suspend 的插槽里；普通对象也不能渲染成 "[object Object]"。
  // 这里 fail-fast，避免把函数源码/无意义文本 String() 进 HTML。
  assertRenderableChild(value, "SSR children")
  return sync(escapeText(String(value)))
}

/** 把已解析的异步值转为块数组（用于 async chunk 的 promise） */
function chunkify(value: unknown): StreamChunk[] {
  if (value == null || value === false || value === true) return []
  if (Array.isArray(value)) {
    const chunks: StreamChunk[] = []
    for (const item of value) chunks.push(streamValue(item))
    return chunks
  }
  if (isIterableChild(value)) {
    const chunks: StreamChunk[] = []
    for (const item of value) chunks.push(streamValue(item))
    return chunks
  }
  return [streamValue(value)]
}

// ---------------------------------------------------------------------------
// 控制流语义（唯一实现；两个模式的运行时都引用这里）
// ---------------------------------------------------------------------------

/** 流式模式在异步叶 resolve 时临时换回块树运行时的钩子；字符串模式整树
 * await 都发生在运行时窗口内，无需换入。 */
export interface ControlFlowHooks {
  reenterRuntime?: () => () => void
  /**
   * 流式模式：pending 的 Suspend 输出 `SuspenseChunk`（fallback 立即可见，
   * 迟到内容在流末尾原位替换）；字符串模式不设该标记，保持整树 await。
   */
  streamSuspense?: boolean
}

// 字符串模式异步 ErrorBoundary 的捕获上下文栈。controlErrorBoundary 在求值
// children 期间压栈；controlSuspend 在字符串模式下看到最近边界时把 reject
// 继续向上抛（而不是自己 reportError + 渲染 Suspend fallback），由边界统一
// 渲染 boundary fallback / 调 onError。流式模式不入栈（无法安全回滚已刷出内容）。
const asyncBoundaryStack: Array<{ stringMode: boolean }> = []

function hasStringAsyncBoundary(): boolean {
  for (let i = asyncBoundaryStack.length - 1; i >= 0; i--) {
    if (asyncBoundaryStack[i]?.stringMode) return true
  }
  return false
}

function hasAsyncChunk(chunk: StreamChunk): boolean {
  switch (chunk.kind) {
    case "async":
    case "suspense":
      return true
    case "sequence":
      return chunk.chunks.some(hasAsyncChunk)
    default:
      return false
  }
}

/**
 * 流式模式：块树里是否存在需要外层 Suspense 等待的 async 叶。嵌套
 * Suspense 自带自己的 fallback/迟到协议，外层不需要再包一层 fallback，
 * 因此这里不把 SuspenseChunk 当成阻塞项。
 */
function hasBlockingAsyncChunk(chunk: StreamChunk): boolean {
  switch (chunk.kind) {
    case "async":
      return true
    case "suspense":
      return false
    case "sequence":
      return chunk.chunks.some(hasBlockingAsyncChunk)
    default:
      return false
  }
}

/**
 * 展开块树中的全部异步 promise，返回等价的（已 resolve 的）块树；仅用于
 * 字符串模式的 ErrorBoundary 捕获包装（保留 scope 属性等结构化通道）。
 * 任一 promise reject 时整体拒绝，由 ErrorBoundary 的 catch 渲染 fallback。
 */
async function resolveChunkTree(
  chunk: StreamChunk,
  hooks?: ControlFlowHooks,
): Promise<StreamChunk> {
  switch (chunk.kind) {
    case "async": {
      const restored = await chunk.promise
      const restore = hooks?.reenterRuntime?.()
      try {
        const chunks = await Promise.all(restored.map(child => resolveChunkTree(child, hooks)))
        return { kind: "sequence", chunks }
      } finally {
        restore?.()
      }
    }
    case "suspense": {
      const restored = await chunk.content
      const chunks = await Promise.all(restored.map(child => resolveChunkTree(child, hooks)))
      return { kind: "sequence", chunks }
    }
    case "sequence": {
      const chunks = await Promise.all(chunk.chunks.map(child => resolveChunkTree(child, hooks)))
      return { kind: "sequence", chunks }
    }
    default:
      return chunk
  }
}

export function controlShow(props: {
  when: unknown
  fallback?: unknown
  children: unknown | ((value: unknown) => unknown)
}): StreamChunk {
  assertReactiveSource(props.when, "Show", "when")
  const cond = unwrap(props.when)
  if (isTruthy(cond)) {
    const value = isRenderThunk(props.children)
      ? (props.children as (value: unknown) => unknown)(cond)
      : props.children
    return { kind: "sequence", chunks: [sync(markerHtml(SHOW_MARKER)), streamValue(value)] }
  }
  // 函数 fallback 是渲染 thunk，接收当前 falsy 条件值（与客户端 Show 一致）。
  const fallback = isRenderThunk(props.fallback)
    ? (props.fallback as (value: unknown) => unknown)(cond)
    : props.fallback
  return { kind: "sequence", chunks: [sync(markerHtml(SHOW_MARKER)), streamValue(fallback)] }
}

export function controlFor(props: {
  each: unknown
  getKey?: (item: unknown, index: number) => unknown
  children: (item: unknown, index: ReactiveAccessor<number>) => unknown
}): StreamChunk {
  assertReactiveSource(props.each, "For", "each")
  const list = unwrap(props.each) as readonly unknown[]
  const chunks: StreamChunk[] = [sync(markerHtml(FOR_MARKER))]
  if (props.getKey) assertUniqueForKeys(list, props.getKey)
  for (let i = 0; i < list.length; i++) {
    // 与客户端 For 同形：keyed item 与两种模式的 index 都是可调用 reactive
    // accessor（直接绑定 {item}/{index} 时输出信号标记，水合端才能对齐）。
    // 用 createStaticReactiveAccessor（私有 Signal.State）而不是 createSignal，
    // 避免污染 SSR 信号捕获顺序。非 keyed item 保持原始值。
    const index = createStaticReactiveAccessor(i)
    const arg = props.getKey ? createStaticReactiveAccessor(list[i]) : list[i]
    chunks.push(streamValue(props.children(arg, index)))
  }
  return { kind: "sequence", chunks }
}

export function controlErrorBoundary(
  props: {
    fallback?: unknown | ((error: unknown) => unknown)
    onError?: (error: unknown) => void
    /** 可选：异步/同步错误发生时写入（SSR 侧与客户端 ErrorBoundary 的 errorSignal 对齐） */
    errorSignal?: { set(value: unknown): void }
    children: () => unknown
  },
  hooks?: ControlFlowHooks,
): StreamChunk {
  const streamMode = hooks?.streamSuspense === true
  const marker = sync(markerHtml(ERROR_BOUNDARY_MARKER))
  const fail = (e: unknown): StreamChunk[] => {
    try {
      props.onError?.(e)
    } catch {
      // onError 是用户代码，不能破坏错误边界
    }
    try {
      props.errorSignal?.set(e)
    } catch {
      // 信号写入失败不能破坏 fallback 渲染
    }
    const fb = isRenderThunk(props.fallback)
      ? (props.fallback as (error: unknown) => unknown)(e)
      : props.fallback
    return [streamValue(fb)]
  }
  asyncBoundaryStack.push({ stringMode: !streamMode })
  let content: StreamChunk | undefined
  let syncError: unknown
  let hasSyncError = false
  try {
    content = streamValue(props.children())
  } catch (e) {
    syncError = e
    hasSyncError = true
  } finally {
    asyncBoundaryStack.pop()
  }
  if (hasSyncError || content === undefined) {
    return {
      kind: "sequence",
      chunks: [marker, ...fail(syncError)],
    }
  }
  if (!streamMode && hasAsyncChunk(content)) {
    // 字符串模式：把整个子树收进一个 async chunk，任一异步 promise reject
    // 都在边界位置换成 boundary fallback（marker 仍只有一份）；流式模式不
    // 走此分支（无法撤回已 flush 内容），保留现有流式行为。
    const promise = resolveChunkTree(content, hooks).then(
      resolved => [resolved],
      rejected => fail(rejected),
    )
    return {
      kind: "sequence",
      chunks: [marker, { kind: "async", promise }],
    }
  }
  return {
    kind: "sequence",
    chunks: [marker, content],
  }
}

/**
 * Suspend：同步内容直接输出；异步内容产出 async chunk——流式 walker 遍历到
 * 此处先 flush 已缓冲的同步骨架、再 await 解析后继续输出真实内容。reject 时
 * 上报错误并渲染 `fallback`。
 */
export function controlSuspend(
  props: { fallback?: unknown; children: unknown },
  hooks?: ControlFlowHooks,
): StreamChunk {
  // children 渲染 thunk：每次渲染调用一次（普通函数；品牌 accessor 仍是信号
  // 值）。与客户端 Suspend 一致：thunk 只在渲染路径求值一次。
  let childrenIsThunk = false
  let rawChildren: unknown
  if (isRenderThunk(props.children)) {
    childrenIsThunk = true
    rawChildren = props.children()
  } else {
    rawChildren = props.children
  }
  // 组件 JSX 现在是惰性占位：先物化当前层（以及数组子项）才能看到真实的
  // async 组件 promise；否则 pending/reject 检测会漏掉，reject 变成未处理
  // 的异步块错误而不是渲染 fallback。与客户端 settleChildren 的解包位置一致。
  // A thunk's result is materialized as a child value by the client too: a
  // signal returned from the thunk stays a signal binding (its marker is part
  // of the SSR output). Direct signal children keep the existing unwrap
  // behaviour, where the Suspend watcher drives re-renders.
  let children = childrenIsThunk ? rawChildren : unwrap(rawChildren)
  if (isLazy(children)) children = realizeLazy(children)
  if (Array.isArray(children)) {
    children = children.map(item => (isLazy(item) ? realizeLazy(item) : item))
  }

  // fallback 渲染 thunk（无参数）：同一次挂起内只求值一次——流式模式 pending
  // 时先渲染 fallback，reject 时复用同一份值，避免 thunk 里的组件/信号被重复
  // 创建导致 SSR 捕获顺序错位；字符串模式仅在 reject 时求值一次。
  let fallbackValue: unknown
  let fallbackEvaluated = false
  const getFallback = (): unknown => {
    if (!fallbackEvaluated) {
      fallbackEvaluated = true
      fallbackValue = isRenderThunk(props.fallback) ? props.fallback() : props.fallback
    }
    return fallbackValue
  }

  // 异步内容 resolve 时按需重新换入模式运行时（见 ControlFlowHooks）
  const resolveAsync = (value: unknown): Promise<StreamChunk[]> =>
    Promise.resolve(value).then(resolved => {
      const restore = hooks?.reenterRuntime?.()
      try {
        return chunkify(resolved)
      } finally {
        restore?.()
      }
    })
  // 在 controlSuspend 求值时（尚处于 ErrorBoundary 的 children 求值栈内）
  // 捕获是否由最近的字符串 ErrorBoundary 接管；reject 回调发生在栈弹出之后。
  const propagateToBoundary = !hooks?.streamSuspense && hasStringAsyncBoundary()
  const resolveWithFallback = (value: unknown): Promise<StreamChunk[]> =>
    resolveAsync(value).catch(rejected => {
      // 字符串模式且位于 ErrorBoundary 内：把 rejection 交给边界统一处理
      //（onError / errorSignal / boundary fallback），不在 Suspend 自己吞掉。
      if (propagateToBoundary) throw rejected
      reportError(rejected)
      return resolveAsync(getFallback())
    })
  const pending = isPromiseLike(children)
    ? { promise: resolveWithFallback(children) }
    : Array.isArray(children) && children.some(isPromiseLike)
      ? { promise: resolveWithFallback(Promise.all(children)) }
      : null

  // 流式模式：children 已由块树表示（元素/数组内嵌 async chunk），顶层不是
  // promise 时也要识别块树里的异步叶，才能像字符串模式一样把 Suspend 当作
  // 挂起（先输出 fallback + 迟到内容原位替换）；reject 同样回退 fallback。
  const nestedStreamPending =
    hooks?.streamSuspense === true &&
    pending === null &&
    hasBlockingAsyncChunk(streamValue(children))

  if (nestedStreamPending) {
    // 流式协议：fallback 立即输出（低 TTFB、可见骨架），迟到内容在流末尾
    // 由内联脚本替换 fallback 区段。嵌套 async 的 reject 同样上报并回退 fallback。
    const contentChunk = streamValue(children)
    const content = resolveChunkTree(contentChunk, hooks).then(
      resolved => [resolved],
      rejected => {
        reportError(rejected)
        return resolveChunkTree(streamValue(getFallback()), hooks).then(resolved => [resolved])
      },
    )
    return { kind: "suspense", fallback: streamValue(getFallback()), content }
  }
  if (pending) {
    if (hooks?.streamSuspense) {
      // 流式协议：fallback 立即输出（低 TTFB、可见骨架），迟到内容在流末尾
      // 由内联脚本替换 fallback 区段。reject 时 resolveWithFallback 已上报
      // 错误并给出 fallback 块，作为迟到内容原位换入。
      return {
        kind: "suspense",
        fallback: streamValue(getFallback()),
        content: pending.promise,
      }
    }
    return {
      kind: "sequence",
      chunks: [
        sync(markerHtml(SUSPEND_MARKER)),
        { kind: "async", promise: pending.promise },
        sync(markerHtml(SUSPEND_END_MARKER)),
      ],
    }
  }

  return {
    kind: "sequence",
    chunks: [
      sync(markerHtml(SUSPEND_MARKER)),
      streamValue(children),
      sync(markerHtml(SUSPEND_END_MARKER)),
    ],
  }
}

/**
 * NoSSR（静态页抠洞）：SSR 只输出 fallback（骨架屏），`children` 永不求值——
 * 函数形态连调用都不发生，服务端无 fetch、无浏览器 API 访问、不占用信号捕获槽位。
 * 水合采纳骨架后，客户端在微任务中填充真实内容（见 hydrateNoSSR）。
 */
export function controlNoSSR(props: { fallback?: unknown; children: unknown }): StreamChunk {
  return { kind: "sequence", chunks: [sync(markerHtml(NOSSR_MARKER)), streamValue(props.fallback)] }
}

// ---------------------------------------------------------------------------
// 字符串模式 walker：块树 → 完整 HTML（全同步时保持同步）
// ---------------------------------------------------------------------------

interface JoinedChunk {
  html: string
  scopes: string[]
}

/** 全同步 join；含异步块时返回 null（无法同步完成） */
function tryJoinSync(chunk: StreamChunk): JoinedChunk | null {
  switch (chunk.kind) {
    case "empty":
      return { html: "", scopes: [] }
    case "scope":
      return { html: "", scopes: [chunk.attr] }
    case "sync":
      return { html: chunk.html, scopes: [] }
    case "async":
      return null
    case "suspense":
      return null
    case "sequence": {
      let html = ""
      const scopes: string[] = []
      for (const child of chunk.chunks) {
        const s = tryJoinSync(child)
        if (s === null) return null
        html += s.html
        scopes.push(...s.scopes)
      }
      return { html, scopes }
    }
  }
}

/** 字符串模式 walker：把块树完整 join 为 HTML（异步块 resolve 后继续）。 */
export async function chunksToString(chunk: StreamChunk): Promise<string> {
  return (await joinChunkAsync(chunk)).html
}

async function joinChunkAsync(chunk: StreamChunk): Promise<JoinedChunk> {
  let out = ""
  const scopes: string[] = []
  const walk = async (c: StreamChunk): Promise<void> => {
    switch (c.kind) {
      case "empty":
        return
      case "scope":
        scopes.push(c.attr)
        return
      case "sync":
        out += c.html
        return
      case "async":
        for (const r of await c.promise) await walk(r)
        return
      case "suspense":
        // 字符串模式不会生成 suspense 块（controlSuspend 只在流式模式产出）；
        // 若被直接构造，退化为等待迟到内容（不丢内容）。
        for (const r of await c.content) await walk(r)
        return
      case "sequence":
        for (const child of c.chunks) await walk(child)
        return
    }
  }
  await walk(chunk)
  return { html: out, scopes }
}

/**
 * 字符串模式的控制流出口：全同步时同步返回 `SSRElement`（与历史行为一致，
 * 不引入多余微任务），含异步块时返回 promise。
 */
export function chunksToSSRValue(chunk: StreamChunk): SSRElement | Promise<SSRElement> {
  const joined = tryJoinSync(chunk)
  if (joined !== null) return new SSRElement(joined.html, joined.scopes)
  return joinChunkAsync(chunk).then(({ html, scopes }) => new SSRElement(html, scopes))
}
