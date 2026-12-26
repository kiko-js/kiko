/**
 * DOM 注释标记协议——客户端 anchor 与 SSR 序列化共用的唯一拼写源。
 *
 * kiko 用注释节点做结构锚点:客户端 `createComment(text)`,SSR 端序列化为
 * `<!--text-->`,水合靠同一拼写识别/对齐。任何一侧改动拼写都会静默破坏
 * 水合对齐——所以全部拼写集中在本模块,禁止散落硬编码。
 *
 * 控制流标记是「起始锚」:客户端在该 comment 后做分支交换,SSR 端输出
 * `<!--show-->` 等给水合端当对齐起点。`/suspend` 是唯一的「结束锚」:
 * Suspend 采纳需扫描到内容右边界。
 */

// 控制流组件锚(客户端 createComment 文本;SSR 用 markerHtml 包裹)
export const SHOW_MARKER = "show"
export const FOR_MARKER = "for"
export const ERROR_BOUNDARY_MARKER = "error-boundary"
export const SUSPEND_MARKER = "suspend"
/** Suspend 内容结束标记(水合对齐的右边界) */
export const SUSPEND_END_MARKER = "/suspend"
/** 流式 Suspend 的 fallback 区段标记前缀：fallback 立即可见，迟到内容以
 *  `<!--/suspend-fallback-->` 关闭（原位替换由流内联脚本完成）。带 `:id`
 *  后缀的起始标记与该 id 的迟到 `<template>` 对应。 */
export const SUSPEND_FALLBACK_MARKER = "suspend-fallback"
export const SUSPEND_FALLBACK_END_MARKER = "/suspend-fallback"

/** 带 id 的流式 fallback 起始标记文本（`suspend-fallback:<id>`） */
export function suspendFallbackStartMarker(id: string): string {
  return `${SUSPEND_FALLBACK_MARKER}:${id}`
}

/** 是否为流式 fallback 起始标记（带或不带 id） */
export function isSuspendFallbackStartMarker(data: string): boolean {
  return data === SUSPEND_FALLBACK_MARKER || data.startsWith(`${SUSPEND_FALLBACK_MARKER}:`)
}
/** NoSSR 抠洞锚：SSR 只输出 fallback（骨架），水合后客户端填充真实内容 */
export const NOSSR_MARKER = "nossr"

/** Portal 在宿主位置留下的锚 */
export const PORTAL_MARKER = "portal"

/** 信号子节点锚:客户端是空注释,SSR 序列化为固定拼写 */
export const SIGNAL_MARKER_HTML = "<!---->"

/** 客户端 scoped-style anchor 的文本前缀(applyScopeRoots 按 comment 文本识别) */
export const SCOPE_ANCHOR_PREFIX = "kiko-scope:"
/** 非作用域 <style> 的 anchor 文本(constructable sheets 模式) */
export const STYLE_ANCHOR_TEXT = "kiko-style"
/** SSR 端 scoped-style 内嵌标记:由最近的序列化祖先元素提取并挂到自身 attrs */
export const SCOPE_MARKER_PREFIX = "<!--kiko-scope:"
export const SCOPE_MARKER_SUFFIX = "-->"

/** 流式 Suspense 迟到内容 `<template>` 的属性名（脚本按它找到模板）。 */
export const SUSPEND_TEMPLATE_ATTR = "data-kiko-suspend"
/** 流式 Suspense 替换脚本的属性名（水合端据此识别并丢弃传输节点）。 */
export const SUSPEND_APPLY_ATTR = "data-kiko-suspend-apply"

/** 控制流标记的 SSR HTML 形式(`<!--text-->`) */
export function markerHtml(text: string): string {
  return `<!--${text}-->`
}
