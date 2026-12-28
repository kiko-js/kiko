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

export function controlShow(props: {
  when: unknown
  fallback?: unknown
  children: unknown | ((value: unknown) => unknown)
}): StreamChunk {
  const cond = unwrap(props.when)
  if (isTruthy(cond)) {
    const value =
      typeof props.children === "function"
        ? (props.children as (value: unknown) => unknown)(cond)
        : props.children
    return { kind: "sequence", chunks: [sync(markerHtml(SHOW_MARKER)), streamValue(value)] }
  }
  return { kind: "sequence", chunks: [sync(markerHtml(SHOW_MARKER)), streamValue(props.fallback)] }
}

export function controlFor(props: {
  each: unknown
  getKey?: (item: unknown, index: number) => unknown
  children: (item: unknown, index: () => number) => unknown
}): StreamChunk {
  const list = unwrap(props.each) as readonly unknown[]
  const chunks: StreamChunk[] = [sync(markerHtml(FOR_MARKER))]
  for (let i = 0; i < list.length; i++) {
    const index = (): number => i
    const arg = props.getKey ? () => list[i] : list[i]
    chunks.push(streamValue(props.children(arg, index)))
  }
  return { kind: "sequence", chunks }
}

export function controlErrorBoundary(props: {
  fallback?: unknown | ((error: unknown) => unknown)
  onError?: (error: unknown) => void
  children: () => unknown
}): StreamChunk {
  try {
    return {
      kind: "sequence",
      chunks: [sync(markerHtml(ERROR_BOUNDARY_MARKER)), streamValue(props.children())],
    }
  } catch (e) {
    try {
      props.onError?.(e)
    } catch {
      // onError 是用户代码，不能破坏错误边界
    }
    const fb =
      typeof props.fallback === "function"
        ? (props.fallback as (error: unknown) => unknown)(e)
        : props.fallback
    return {
      kind: "sequence",
      chunks: [sync(markerHtml(ERROR_BOUNDARY_MARKER)), streamValue(fb)],
    }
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
  // 组件 JSX 现在是惰性占位：先物化当前层（以及数组子项）才能看到真实的
  // async 组件 promise；否则 pending/reject 检测会漏掉，reject 变成未处理
  // 的异步块错误而不是渲染 fallback。与客户端 settleChildren 的解包位置一致。
  let children = unwrap(props.children)
  if (isLazy(children)) children = realizeLazy(children)
  if (Array.isArray(children)) {
    children = children.map(item => (isLazy(item) ? realizeLazy(item) : item))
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
  const resolveWithFallback = (value: unknown): Promise<StreamChunk[]> =>
    resolveAsync(value).catch(rejected => {
      reportError(rejected)
      return resolveAsync(props.fallback)
    })
  const pending = isPromiseLike(children)
    ? { promise: resolveWithFallback(children) }
    : Array.isArray(children) && children.some(isPromiseLike)
      ? { promise: resolveWithFallback(Promise.all(children)) }
      : null

  if (pending) {
    if (hooks?.streamSuspense) {
      // 流式协议：fallback 立即输出（低 TTFB、可见骨架），迟到内容在流末尾
      // 由内联脚本替换 fallback 区段。reject 时 resolveWithFallback 已上报
      // 错误并给出 fallback 块，作为迟到内容原位换入。
      return {
        kind: "suspense",
        fallback: streamValue(props.fallback),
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
