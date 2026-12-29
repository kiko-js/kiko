import { isLazy, realizeLazy } from "./lazy-node"
import { assertRenderableValue } from "./reactive"
import type { MaybeSignal } from "./reactive"
import { isSignal } from "./signal"
import type { WatchableSignal } from "./signal"

/**
 * Value-shape helpers shared by the DOM runtime paths (client jsx-runtime,
 * flow control, hydration, SSR). Pure functions — no DOM access.
 */

/** True for any thenable (native promise or a `{ then }` object). */
export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { then?: unknown } | null)?.then === "function"
}

/** JS truthiness (`Boolean(cond)`): `false`, nullish, `""`, `0`, `-0`, `0n` and `NaN` are falsy. */
export function isTruthy(cond: unknown): boolean {
  return Boolean(cond)
}

/** Read a value that may be a signal / reactive source; plain values pass through. */
export function unwrap<T>(value: MaybeSignal<T>): T {
  return isSignal(value) ? (value as WatchableSignal<T>).get() : (value as T)
}
/**
 * React 风格的 camelCase prop 名 → HTML 属性名。只收录「写错即静默失效」的项：
 * 对应的 IDL 属性/HTML 属性是全小写的，`key in el` 查不到、kebab 转换又产出
 * 废属性名（如 `autoFocus` → `auto-focus`，浏览器直接忽略）。
 * 客户端 `applyProp` 与 SSR `serializeAttr` 共用，保证两端输出一致。
 */
const ATTR_ALIASES: Record<string, string> = {
  autoFocus: "autofocus",
  htmlFor: "for",
  className: "class",
}

/** 规范化 prop 名：别名表命中则替换，否则原样返回。 */
export function normalizeAttrKey(key: string): string {
  return ATTR_ALIASES[key] ?? key
}

/**
 * HTML IDL 属性的属性名全小写（`tabIndex` → `tabindex`、`maxLength` →
 * `maxlength`）。客户端在浏览器里走 `key in el` 的属性赋值，服务端没有元素
 * 实例，只能查这张表；表外的 camelCase 按 kebab-case 处理，与客户端未知
 * 属性的 fallback 一致。
 */
const HTML_LOWERCASE_ATTRS = new Set(
  [
    "acceptCharset",
    "accessKey",
    "allowFullScreen",
    "allowTransparency",
    "autoCapitalize",
    "autoComplete",
    "autoCorrect",
    "autoFocus",
    "autoPlay",
    "cellPadding",
    "cellSpacing",
    "charSet",
    "colSpan",
    "contentEditable",
    "crossOrigin",
    "dateTime",
    "dirName",
    "encType",
    "enterKeyHint",
    "fetchPriority",
    "formAction",
    "formEncType",
    "formMethod",
    "formNoValidate",
    "formTarget",
    "frameBorder",
    "hrefLang",
    "inputMode",
    "itemID",
    "itemProp",
    "itemRef",
    "itemScope",
    "itemType",
    "marginHeight",
    "marginWidth",
    "maxLength",
    "minLength",
    "noModule",
    "noValidate",
    "playsInline",
    "readOnly",
    "referrerPolicy",
    "rowSpan",
    "spellCheck",
    "srcDoc",
    "srcLang",
    "srcSet",
    "tabIndex",
    "useMap",
  ].map(name => name.toLowerCase()),
)

/**
 * SVG 中大小写敏感的属性名。JSX 里写成 camelCase，但序列化/设置时必须保留
 * 规范拼写（`viewBox`、`gradientUnits`）；`strokeWidth` 这类 presentation
 * attribute 不在表内，按 kebab-case 输出 `stroke-width`。
 */
const SVG_CASE_ATTRS = new Set([
  "attributeName",
  "attributeType",
  "baseFrequency",
  "baseProfile",
  "calcMode",
  "clipPathUnits",
  "contentScriptType",
  "contentStyleType",
  "diffuseConstant",
  "edgeMode",
  "externalResourcesRequired",
  "filterRes",
  "filterUnits",
  "glyphRef",
  "gradientTransform",
  "gradientUnits",
  "kernelMatrix",
  "kernelUnitLength",
  "keySplines",
  "keyTimes",
  "lengthAdjust",
  "limitingConeAngle",
  "markerHeight",
  "markerUnits",
  "markerWidth",
  "maskContentUnits",
  "maskUnits",
  "numOctaves",
  "pathLength",
  "patternContentUnits",
  "patternTransform",
  "patternUnits",
  "pointsAtX",
  "pointsAtY",
  "pointsAtZ",
  "preserveAspectRatio",
  "primitiveUnits",
  "refX",
  "refY",
  "repeatCount",
  "repeatDur",
  "requiredExtensions",
  "requiredFeatures",
  "specularConstant",
  "specularExponent",
  "spreadMethod",
  "startOffset",
  "stdDeviation",
  "surfaceScale",
  "systemLanguage",
  "tableValues",
  "targetX",
  "targetY",
  "textLength",
  "viewBox",
  "viewTarget",
  "xChannelSelector",
  "yChannelSelector",
  "zoomAndPan",
])

const XLINK_ATTRS = new Set([
  "xlinkActuate",
  "xlinkArcrole",
  "xlinkHref",
  "xlinkRole",
  "xlinkShow",
  "xlinkTitle",
  "xlinkType",
])

const XML_ATTRS = new Set(["xmlBase", "xmlLang", "xmlSpace"])

function kebabCase(key: string): string {
  return /[A-Z]/.test(key) ? key.replace(/[A-Z]/g, m => "-" + m.toLowerCase()) : key
}

/**
 * CSS property name for a style-object key: camelCase → kebab-case with
 * vendor prefixes preserved (`fontSize` → `font-size`, `WebkitTransform` →
 * `-webkit-transform`, `msTransform` → `-ms-transform`); custom properties
 * (`--x`) pass through unchanged. Shared by the client `applyProp`/`setProp`
 * style paths and SSR `serializeAttr` so both emit the same property names.
 */
export function cssPropertyName(prop: string): string {
  if (prop.startsWith("--")) return prop
  return kebabCase(prop).replace(/^ms-/, "-ms-")
}

/**
 * `dataset` object key → `data-*` attribute name (camelCase → kebab-case).
 * Keys already written as `data-*` are accepted without doubling the prefix.
 * Shared by the client dataset path and SSR serialization.
 */
export function datasetAttrName(key: string): string {
  const bare = key.startsWith("data-") ? key.slice(5) : key
  // Lowercase a leading capital so `dataset={{ UserId: 1 }}` maps to
  // `data-user-id` instead of the double-dash `data--user-id`.
  const normalized = bare.charAt(0).toLowerCase() + bare.slice(1)
  return "data-" + kebabCase(normalized)
}

/**
 * Normalize a style object into `[cssPropertyName, value]` pairs. Nullish and
 * `false` values are skipped: on the client they remove the property, and SSR
 * omits the declaration — so both sides agree on the rendered style.
 */
export function styleObjectEntries(style: Record<string, unknown>): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const key of Object.keys(style)) {
    const value = style[key]
    if (value == null || value === false) continue
    out.push([cssPropertyName(key), String(value)])
  }
  return out
}

/**
 * Normalize a `dataset` object into `[data-* name, value]` pairs. Nullish and
 * `false` values are skipped on both client and SSR (the attribute is
 * removed/omitted); `true` and numbers stringify like any other attribute.
 */
export function datasetObjectEntries(dataset: Record<string, unknown>): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const key of Object.keys(dataset)) {
    const value = dataset[key]
    if (value == null || value === false) continue
    out.push([datasetAttrName(key), String(value)])
  }
  return out
}

function namespacedAttrName(key: string): string | null {
  if (key === "xmlnsXlink") return "xmlns:xlink"
  if (XLINK_ATTRS.has(key)) return "xlink:" + key.slice(5).toLowerCase()
  if (XML_ATTRS.has(key)) return "xml:" + key.slice(3).toLowerCase()
  return null
}

export type AttrNamespace = "html" | "svg"

/**
 * prop 名 → 实际 DOM 属性名。客户端 `applyProp` 与 SSR `serializeAttr` 共用，
 * 保证 `<div className>` 在两端都输出 `class`，`ariaLabel` 都输出
 * `aria-label`，SVG 的 `gradientUnits` 不会被错误地 kebab 化。
 *
 * `namespace` 由元素决定（客户端看 `namespaceURI`，SSR 看 tag 是否在
 * `SVG_TAGS` 中）；HTML 走 IDL 小写表，SVG 走大小写保留表 + kebab fallback。
 */
export function attrNameFor(key: string, namespace: AttrNamespace = "html"): string {
  key = normalizeAttrKey(key)
  if (/^aria[A-Z]/.test(key)) return "aria-" + key.slice(4).toLowerCase()
  const namespaced = namespacedAttrName(key)
  if (namespaced !== null) return namespaced
  if (namespace === "svg") {
    return SVG_CASE_ATTRS.has(key) ? key : kebabCase(key)
  }
  if (HTML_LOWERCASE_ATTRS.has(key.toLowerCase())) return key.toLowerCase()
  return kebabCase(key)
}

/**
 * SVG-only tag names (no HTML collision). Ambiguous ones (a, script, style, title)
 * default to HTML namespace; opt into SVG via a parent <svg> at the DOM level.
 * Shared by the client element factory and SSR attribute-name mapping.
 */
export const SVG_TAGS = new Set([
  "svg",
  "path",
  "circle",
  "ellipse",
  "rect",
  "g",
  "defs",
  "use",
  "symbol",
  "linearGradient",
  "radialGradient",
  "stop",
  "text",
  "tspan",
  "polygon",
  "polyline",
  "line",
  "image",
  "clipPath",
  "mask",
  "pattern",
  "marker",
  "filter",
  "feGaussianBlur",
  "feOffset",
  "feMerge",
  "feMergeNode",
  "feColorMatrix",
  "feFlood",
  "feComposite",
  "feTile",
  "feTurbulence",
  "feDisplacementMap",
  "feFuncR",
  "feFuncG",
  "feFuncB",
  "feFuncA",
  "feComponentTransfer",
  "feConvolveMatrix",
  "feDiffuseLighting",
  "feSpecularLighting",
  "feDistantLight",
  "fePointLight",
  "feSpotLight",
  "animate",
  "animateTransform",
  "animateMotion",
  "set",
  "foreignObject",
  "desc",
  "metadata",
  "switch",
  "view",
  "hatch",
  "hatchpath",
  "solidcolor",
])

/**
 * For 无 getKey 时的默认 key:item 本身(Map 按 SameValueZero——对象/函数
 * 按引用复用节点,移动不重建;原始值按值)。重复 key(同一引用出现两次,或
 * 重复的原始值)会坍缩,调用方需检测并回退整表重建。
 */
export function defaultForKey(item: unknown): unknown {
  return item
}

/** Recursively stringify style children: signals resolve to their current
 * snapshot, arrays flatten, everything else becomes `String(value)`. */
export function extractCssText(children: unknown): string {
  const parts: string[] = []
  const visit = (value: unknown): void => {
    if (value == null || value === false || value === true) return
    if (isSignal(value)) {
      visit((value as WatchableSignal<unknown>).get())
      return
    }
    if (Array.isArray(value)) {
      for (const c of value) visit(c)
      return
    }
    // `<Style>` children are a value slot: a bare function is not css text
    // (control-flow thunks only exist in Show/For/ErrorBoundary/NoSSR/Suspend).
    assertRenderableValue(value, "<Style> children")
    parts.push(String(value))
  }
  visit(children)
  return parts.join("\n")
}

export interface SettleHandlers {
  /** 一次性判旧(代际快照):迟到结果不得覆盖新代内容 */
  isStale: () => boolean
  /** 存在在途 promise:先渲染挂起态(fallback) */
  onPending: () => void
  /** 全部 settle:以最新值渲染 */
  onResolved: (resolved: unknown) => void
  /** reject 且非过期 */
  onRejected: (error: unknown) => void
  /** 过期(被新代取代/已清理):迟到结果交此清理;缺省静默丢弃 */
  onSuperseded?: (resolved: unknown) => void
}

/**
 * Suspend 的 promise 收集(flow.ts 与 hydrate.ts 共用,语义与客户端路径一致):
 * children 为单个 promise 或「含 promise 的数组」时挂起,全部 settle 后以
 * 最新值回调;非过期才回调 onRejected/onResolved。数组子项先解包惰性组件
 * (async 组件的 Lazy)再做 promise 检测。
 */
export function settleChildren(value: unknown, h: SettleHandlers): void {
  let v = value
  if (Array.isArray(v)) v = v.map(item => (isLazy(item) ? realizeLazy(item) : item))
  if (isPromiseLike(v)) {
    h.onPending()
    Promise.resolve(v).then(
      r => (h.isStale() ? h.onSuperseded?.(r) : h.onResolved(r)),
      e => {
        if (!h.isStale()) h.onRejected(e)
      },
    )
    return
  }
  if (Array.isArray(v) && v.some(isPromiseLike)) {
    h.onPending()
    Promise.all(v).then(
      r => (h.isStale() ? h.onSuperseded?.(r) : h.onResolved(r)),
      e => {
        if (!h.isStale()) h.onRejected(e)
      },
    )
    return
  }
  h.onResolved(v)
}
