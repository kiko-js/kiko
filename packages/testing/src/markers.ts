/**
 * kiko 注释标记的「测试侧镜像」。
 *
 * 完整协议是 `packages/dom/src/markers.ts` 的唯一实现，但该模块不在
 * `@kikojs/dom` 的公共导出面上（属于内部实现细节）。测试包只对 SSR/客户端
 * 输出做**快照归一化**，不参与水合对齐；镜像仅用于识别并剥离标记注释。
 * 新增/改名标记时必须同步这里（以及 `packages/testing/test/markers.test.tsx`
 * 对拍用例），避免 normalizeMarkers 静默漏掉新标记。
 *
 * 取舍：`renderHTML` 默认**保留**标记——SSR 输出可直接回灌 `hydrateStrict`，
 * 也可断言精确的 marker 协议；只有需要人类可读快照时才传
 * `normalizeMarkers: true`。归一化后的 HTML 不可再用于水合。
 */

/** 控制流 / 信号 / 锚点标记的注释文本。空串是信号子节点锚 `<!---->`。 */
export const KIKO_MARKER_TEXTS: ReadonlySet<string> = new Set([
  "",
  "show",
  "for",
  "error-boundary",
  "suspend",
  "/suspend",
  "suspend-fallback",
  "/suspend-fallback",
  "nossr",
  "portal",
  "kiko-style",
])

/** 流式 Suspense fallback 起始标记前缀（`suspend-fallback:<id>`）。 */
const SUSPEND_FALLBACK_PREFIX = "suspend-fallback:"
/** scoped `<Style>` 锚点前缀（客户端）。 */
const SCOPE_ANCHOR_PREFIX = "kiko-scope:"

/** 判断注释文本是否属于 kiko 内部标记（非用户注释）。 */
export function isKikoMarkerComment(data: string): boolean {
  return (
    KIKO_MARKER_TEXTS.has(data) ||
    data.startsWith(SUSPEND_FALLBACK_PREFIX) ||
    data.startsWith(SCOPE_ANCHOR_PREFIX)
  )
}

/**
 * 去除 HTML 中的 kiko 注释标记，保留用户注释。
 *
 * 仅剥离已知标记拼写的注释（`<!---->`、`<!--show-->` 等），不是「删掉所有
 * HTML 注释」；因此应用自己输出的注释不会被误删。
 */
export function normalizeMarkers(html: string): string {
  if (!html.includes("<!--")) return html
  return html.replace(/<!--([\s\S]*?)-->/g, (match, data: string) =>
    isKikoMarkerComment(data) ? "" : match,
  )
}
