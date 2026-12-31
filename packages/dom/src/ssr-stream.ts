/**
 * 流式 SSR：把组件树渲染为 `ReadableStream<string>`，同步骨架立即 flush，
 * 异步内容（`<Suspend>` 内的 promise）resolve 后再补发——降低 TTFB。
 *
 * 与 `ssr.ts`（`renderToFragment`）的区别：
 * - `renderToFragment` 等待整棵树 resolve 后返回完整字符串
 * - `renderToStream` 同步部分立即输出，异步边界处 await 后继续
 *
 * 实现策略：控制流与叶序列化语义单源于 `ssr-engine.ts`（块树 IR）；本模块
 * 只保留流式模式的元素序列化（`streamJsx` / `streamStyle`，scoped `<Style>`
 * 的结构性限制见下）与增量 walker——`renderToStream` 按文档序遍历块树，
 * 遇到异步叶时先输出已缓冲的同步内容、再 await 解析后继续。
 *
 * 流式 Suspense 协议：pending 的 `<Suspend>` 先输出完整 fallback 区段
 * `<!--suspend--><!--suspend-fallback-->...<!--/suspend-fallback--><!--/suspend-->`，
 * 同步骨架继续 flush；迟到内容在流末尾以
 * `<script>…</script><!--suspend-->...<!--/suspend-->` 追加（带 `data-kiko-suspend`
 * 的内联脚本按 marker 将 fallback 区段原位替换）。脚本只替换它前面的第一段
 * fallback，因此多个边界可独立 resolve、按任意顺序到达。水合端采用 SSR 最终
 * 内容（可能仍为 fallback），与既有 `<!--suspend-->…<!--/suspend-->` 对齐协议兼容。
 */
import { extractCssText, isPromiseLike } from "./shared"
import { beginSSRRealizeCache, useSSRRuntime } from "./ssr-mode"
import type { SSRRuntime } from "./ssr-mode"
import {
  controlErrorBoundary,
  controlFor,
  controlNoSSR,
  controlShow,
  controlSuspend,
  escapeAttr,
  escapeStyleText,
  streamValue,
  sync,
} from "./ssr-engine"
import type { StreamChunk } from "./ssr-engine"
import {
  SUSPEND_APPLY_ATTR,
  SUSPEND_END_MARKER,
  SUSPEND_FALLBACK_END_MARKER,
  SUSPEND_MARKER,
  SUSPEND_TEMPLATE_ATTR,
  markerHtml,
  suspendFallbackStartMarker,
} from "./markers"
import { RAW_TEXT_ELEMENTS, VOID_ELEMENTS, guardRawText, serializeAttrs, toRawText } from "./ssr"
import { hasInnerHTMLProp, innerHTMLContent } from "./props"
import { KikoLazy } from "./lazy-node"
import type { AsyncComponent, Component, Props, StyleProps } from "./jsx-runtime"

// ---------------------------------------------------------------------------
// 元素 / 组件 → 块树
// ---------------------------------------------------------------------------

function streamJsx(
  tag: string | Component<any> | AsyncComponent<any>,
  props: Props | null,
): StreamChunk | KikoLazy {
  const p = props ?? ({} as Props)

  if (typeof tag === "function") {
    // 与字符串模式和客户端一致：组件 JSX 先返回惰性占位，组件体在
    // 文档序消费点才执行，保证两端信号创建顺序相同。这里不能立刻
    // streamValue(占位)，否则 JSX 构造点就会先执行子组件体（急切语义回归）。
    return new KikoLazy(() => tag(p), tag, p)
  }

  if (tag === "style") return streamStyle(p as StyleProps)

  if (VOID_ELEMENTS.has(tag)) {
    return sync(`<${tag}${serializeAttrs(p, tag)}>`)
  }

  // innerHTML owns the content slot (same contract as ssrJsx / client):
  // emit raw content, ignore children, never serialize an attribute.
  if (hasInnerHTMLProp(p)) {
    const content = innerHTMLContent(p.innerHTML)
    if (RAW_TEXT_ELEMENTS.has(tag)) {
      return sync(`<${tag}${serializeAttrs(p, tag)}>${guardRawText(content, tag)}</${tag}>`)
    }
    return sync(`<${tag}${serializeAttrs(p, tag)}>${content}</${tag}>`)
  }

  if (RAW_TEXT_ELEMENTS.has(tag)) {
    const content = toRawText(p.children)
    if (isPromiseLike(content)) {
      return {
        kind: "async",
        promise: Promise.resolve(content).then(c => [
          sync(`<${tag}${serializeAttrs(p, tag)}>${guardRawText(c as string, tag)}</${tag}>`),
        ]),
      }
    }
    return sync(`<${tag}${serializeAttrs(p, tag)}>${guardRawText(content as string, tag)}</${tag}>`)
  }

  return {
    kind: "sequence",
    chunks: [sync(`<${tag}${serializeAttrs(p, tag)}>`), streamValue(p.children), sync(`</${tag}>`)],
  }
}

// ---------------------------------------------------------------------------
// <Style>：流式模式下输出为全局样式（见文件头说明）
// ---------------------------------------------------------------------------

function streamStyle(props: StyleProps): StreamChunk {
  if (!props.global) {
    // 流式块树无法在 opening tag 输出前把 scope 标记回溯到祖先元素(见文件头)。
    // 与其把 scoped css 静默降级为全局(泄漏到整页、污染无关元素),不如丢弃该
    // 样式并明确告警:样式无效果,其余渲染不受影响。需要 scoped style 请用
    // renderToFragment,或用 <Style global> 显式接受全局。
    console.warn(
      `[kiko] scoped <Style> in renderToStream is omitted (no effect): streaming cannot ` +
        `apply scope attributes retroactively. Use <Style global> or renderToFragment ` +
        `for scoped css.`,
    )
    // 保留空 <style> 节点(含 nonce):样式不生效,但维持与 renderToFragment /
    // 水合对齐相同的节点结构,避免流式输出在这里留下空洞错位。
    const nonceAttr = props.nonce ? ` nonce="${escapeAttr(props.nonce)}"` : ""
    return sync(`<style${nonceAttr}></style>`)
  }
  const css = escapeStyleText(extractCssText(props.children))
  const nonceAttr = props.nonce ? ` nonce="${escapeAttr(props.nonce)}"` : ""
  return sync(`<style${nonceAttr}>${css}</style>`)
}

export const ssrStreamRuntime: SSRRuntime = {
  jsx: (tag, props) => streamJsx(tag as string | Component<any>, props as Props | null) as unknown,
  fragment: children => streamValue(children) as unknown,
  style: props => streamStyle(props as StyleProps) as unknown,
  show: props => controlShow(props as Parameters<typeof controlShow>[0]) as unknown,
  for: props => controlFor(props as Parameters<typeof controlFor>[0]) as unknown,
  errorBoundary: props =>
    controlErrorBoundary(props as Parameters<typeof controlErrorBoundary>[0], {
      reenterRuntime: () => useSSRRuntime(ssrStreamRuntime),
      streamSuspense: true,
    }) as unknown,
  suspend: props =>
    controlSuspend(props as Parameters<typeof controlSuspend>[0], {
      reenterRuntime: () => useSSRRuntime(ssrStreamRuntime),
      streamSuspense: true,
    }) as unknown,
  nossr: props => controlNoSSR(props as Parameters<typeof controlNoSSR>[0]) as unknown,
}

// ---------------------------------------------------------------------------
// 入口：遍历块树并流式输出
// ---------------------------------------------------------------------------

/**
 * 流式渲染：返回 `ReadableStream<string>`，同步骨架立即输出，异步内容
 * resolve 后补发。适用于 HTTP 流式响应（TTFB 低于 `renderToFragment`）。
 *
 * `options.signal`（AbortSignal）：abort 后渲染在下一个 await 边界停止，
 * 流以 `signal.reason` 报错——不做静默截断（半截 HTML 以 200 返回比可见
 * 失败更危险）。已 flush 的片段不回收，由消费方（HTTP 层）自行处理。
 *
 * ```ts
 * const stream = renderToStream(() => <App />, { signal: req.abortSignal })
 * return new Response(stream, { headers: { "content-type": "text/html" } })
 * ```
 */
/** 每个流内 suspense fallback 的 id 计数器（保证同一页面多次流渲染的标记唯一）。 */
let suspendIdCounter = 0

/**
 * 生成流式 Suspense 迟到内容替换脚本。模板 `t` 是脚本前一个元素
 * （`<template data-kiko-suspend="id">`），fallback 区段通过带 id 的注释标记
 * 定位；脚本把模板内容搬到 fallback 位置、删除 fallback 标记、模板自身与脚本。
 * 脚本幂等：找不到对应 fallback 时直接返回（例如 fallback 已被外层替换）。
 */
function suspendReplaceScript(id: string, nonceAttr: string): string {
  const startMarker = JSON.stringify(suspendFallbackStartMarker(id))
  const endMarker = JSON.stringify(SUSPEND_FALLBACK_END_MARKER)
  const templateAttr = JSON.stringify(SUSPEND_TEMPLATE_ATTR)
  const applyAttr = JSON.stringify(SUSPEND_APPLY_ATTR)
  return (
    `<script ${SUSPEND_APPLY_ATTR}="${id}"${nonceAttr}>(function(){` +
    `var id=${JSON.stringify(id)};` +
    `var s=document.currentScript||document.querySelector("script["+${applyAttr}+"=\\""+id+"\\"]");` +
    `var t=document.querySelector("template["+${templateAttr}+"=\\""+id+"\\"]");` +
    `function drop(){if(t&&t.parentNode)t.parentNode.removeChild(t);if(s&&s.parentNode)s.parentNode.removeChild(s)}` +
    `if(!t){if(s&&s.parentNode)s.parentNode.removeChild(s);return}` +
    `var w=document.createTreeWalker(document,128),f=null;` +
    `while(w.nextNode()){if(w.currentNode.data===${startMarker}){f=w.currentNode;break}}` +
    `if(!f){drop();return}` +
    `var e=f.nextSibling;while(e&&!(e.nodeType===8&&e.data===${endMarker}))e=e.nextSibling;` +
    `if(!e){drop();return}` +
    `var p=f.parentNode;while(f.nextSibling&&f.nextSibling!==e)p.removeChild(f.nextSibling);` +
    `if(t.content)p.insertBefore(t.content,e);` +
    `p.removeChild(f);p.removeChild(e);` +
    `drop()` +
    `})()</script>`
  )
}

/** 流式挂起的异步边界；主遍历只输出 fallback，结束后按 resolve 顺序原位替换。 */
interface PendingSuspense {
  id: string
  promise: Promise<StreamChunk[]>
}

/** 收集一段块树的最终 HTML（不输出 fallback 协议）：用于流末尾的迟到内容。
 *  嵌套的 suspense 块在迟到内容里必须等其最终内容（fallback 仅用于首屏骨架），
 *  因此这里 await `content` 而非输出第二套标记。 */
async function collectChunksHtml(
  chunk: StreamChunk,
  race?: <T>(p: PromiseLike<T>) => Promise<T>,
): Promise<string> {
  let out = ""
  const walk = async (c: StreamChunk): Promise<void> => {
    switch (c.kind) {
      case "empty":
        return
      case "scope":
        // 流式模式不回溯 opening tag，scoped <Style> 已被降级为空 <style>；
        // 若外部值经 SSRElement 带入 scope 属性，直接丢弃（不产生可伪造的输出）。
        return
      case "sync":
        out += c.html
        return
      case "async":
        for (const r of await (race ? race(c.promise) : c.promise)) await walk(r)
        return
      case "suspense": {
        // 迟到模板里的嵌套 Suspense：等其最终内容并保留 `<!--suspend-->` 标记，
        // 水合端才能像字符串 SSR 一样对齐嵌套边界（不能只内联内容）。
        out += markerHtml(SUSPEND_MARKER)
        for (const r of await (race ? race(c.content) : c.content)) await walk(r)
        out += markerHtml(SUSPEND_END_MARKER)
        return
      }
      case "sequence":
        for (const child of c.chunks) await walk(child)
        return
    }
  }
  await walk(chunk)
  return out
}

/** 流式渲染选项。 */
export interface RenderToStreamOptions {
  signal?: AbortSignal
  /** 注入到流式 Suspense 替换脚本上的 CSP nonce（可选）。 */
  nonce?: string
}

export function renderToStream(
  component: () => unknown,
  options?: RenderToStreamOptions,
): ReadableStream<string> {
  const signal = options?.signal
  const nonceAttr = options?.nonce ? ` nonce="${escapeAttr(options.nonce)}"` : ""
  return new ReadableStream<string>({
    async start(controller) {
      let aborted = false
      let abortPromise: Promise<never> | null = null
      let removeAbortListener: (() => void) | null = null
      // abort 时在通知消费方之前恢复运行时槽（下方 useSSRRuntime 的 restore
      // 幂等，重复调用无害）：错误路径 restore 在 finally 中先于 controller.error
      // 执行，abort 路径对齐这一顺序，否则消费方（HTTP 层）在 abort 后的
      // 后续渲染会拿到残留的流式运行时
      let restoreRuntime: (() => void) | null = null
      let restoreRealizeCache: (() => void) | null = null
      if (signal) {
        const reason = (): unknown => signal.reason ?? new Error("renderToStream aborted")
        let rejectAbort!: (r: unknown) => void
        abortPromise = new Promise<never>((_, reject) => {
          rejectAbort = reject
        })
        // 竞速点之外（如渲染全程同步完成）的 rejection 自行消费，避免 unhandled
        abortPromise.catch(() => {})
        const onAbort = (): void => {
          aborted = true
          restoreRuntime?.()
          restoreRealizeCache?.()
          try {
            controller.error(reason())
          } catch {
            // 流已关闭或已出错——中止无需再报
          }
          rejectAbort(reason())
        }
        if (signal.aborted) onAbort()
        else {
          signal.addEventListener("abort", onAbort, { once: true })
          removeAbortListener = () => signal.removeEventListener("abort", onAbort)
        }
      }
      if (aborted) return
      const race = <T>(p: PromiseLike<T>): Promise<T> =>
        abortPromise ? Promise.race([p, abortPromise]) : Promise.resolve(p)
      const ctx: StreamContext = {
        emit(chunk: string) {
          if (chunk && !aborted) controller.enqueue(chunk)
        },
      }
      restoreRealizeCache = beginSSRRealizeCache()
      try {
        // 临时切换为流式运行时,让 JSX 求值构建块树
        restoreRuntime = useSSRRuntime(ssrStreamRuntime)
        try {
          const result = component()
          const root = isPromiseLike(result)
            ? await race(result.then(r => streamValue(r)))
            : streamValue(result)
          const pending: PendingSuspense[] = []
          // 先完整输出同步骨架（含各 Suspense 的 fallback），异步边界不阻塞后续内容
          await flushChunks(root, ctx, race, pending)
          // 再按各自 resolve 顺序追加迟到内容（模板 + 替换脚本）
          await Promise.all(
            pending.map(async task => {
              const chunks = await race(task.promise)
              const html = await collectChunksHtml({ kind: "sequence", chunks }, race)
              if (aborted) return
              ctx.emit(
                `<template ${SUSPEND_TEMPLATE_ATTR}="${task.id}">${html}</template>` +
                  suspendReplaceScript(task.id, nonceAttr),
              )
            }),
          )
          if (!aborted) controller.close()
        } finally {
          restoreRuntime()
          restoreRealizeCache?.()
        }
      } catch (e) {
        if (!aborted) controller.error(e)
      } finally {
        removeAbortListener?.()
      }
    },
  })
}

/** 流式输出上下文 */
export interface StreamContext {
  emit(chunk: string): void
}

/**
 * 按文档序遍历块树，同步叶立即输出；异步叶（非 Suspend 的顶层 promise）
 * 仍然 await，但 Suspense 块不阻塞：输出 fallback 区段后把迟到内容登记到
 * `pending`，由调用方在骨架 flush 完成后追加。
 * `race`（renderToStream 注入）把每个 await 点挂在 abort 竞速上，使中止
 * 能在下一个边界打断渲染，而不是无限等待挂死的 promise。
 */
async function flushChunks(
  chunk: StreamChunk,
  ctx: StreamContext,
  race: (<T>(p: PromiseLike<T>) => Promise<T>) | undefined,
  pending: PendingSuspense[],
): Promise<void> {
  switch (chunk.kind) {
    case "empty":
      return
    case "scope":
      // 流式模式无 scope 属性回溯（见 streamStyle 的说明），丢弃标记块。
      return
    case "sync":
      ctx.emit(chunk.html)
      return
    case "suspense": {
      // 每个 pending 边界都独立登记：即使嵌套，内层替换先完成也无妨——
      // 外层迟到模板最终会整体替换外层 fallback 区段（其中包含内层最终内容），
      // 内层脚本此时找不到自己的 fallback 标记会自行清理模板/脚本。
      const id = String(++suspendIdCounter)
      ctx.emit(markerHtml(SUSPEND_MARKER) + markerHtml(suspendFallbackStartMarker(id)))
      await flushChunks(chunk.fallback, ctx, race, pending)
      ctx.emit(markerHtml(SUSPEND_FALLBACK_END_MARKER) + markerHtml(SUSPEND_END_MARKER))
      pending.push({ id, promise: chunk.content })
      return
    }
    case "async": {
      const resolved = await (race ? race(chunk.promise) : chunk.promise)
      for (const r of resolved) await flushChunks(r, ctx, race, pending)
      return
    }
    case "sequence":
      for (const child of chunk.chunks) await flushChunks(child, ctx, race, pending)
      return
  }
}
