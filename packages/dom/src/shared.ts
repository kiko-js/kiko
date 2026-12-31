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

// ---------------------------------------------------------------------------
// Suspend 异步收集与 settle 结果缓存
// ---------------------------------------------------------------------------

/** 单条异步收集记录：一个 promise 在一次 Suspend 代际中的落地状态。 */
export interface AsyncEntry {
  readonly promise: PromiseLike<unknown>
  status: "pending" | "fulfilled" | "rejected"
  value?: unknown
  error?: unknown
  /** DOM 层为嵌套 promise 创建的占位锚点（客户端 Suspend 使用）。 */
  anchor?: unknown
  /** 该 promise 落地后 resolve（永不 reject；错误看 status/error）。 */
  readonly settled: Promise<void>
}

export interface AsyncCollectionOptions {
  /**
   * 客户端/hydrate 的 DOM 占位锚点工厂；缺省时只做收集（探针），
   * lazy-node 不会把 async 组件的 promise 转成占位锚点。
   */
  createAnchor?: () => unknown
}

/** 一次 Suspend 求值窗口内收集到的 promise 集合。 */
export interface AsyncCollection {
  readonly entries: AsyncEntry[]
  /** 尚未 settle 的条目数。 */
  readonly pendingCount: number
  readonly createAnchor?: () => unknown
  /** 收集一个 promise（每次调用生成独立条目：同一 promise 出现两次需要两个锚点）。 */
  collect(promise: PromiseLike<unknown>, anchor?: unknown): AsyncEntry
  /** 第一个 reject 的条目（按收集顺序）；没有则返回 null。 */
  firstRejection(): { error: unknown } | null
  /**
   * 在当前条目全部 settle 时回调（不额外引入微任务：单 promise 直接在
   * 其 then 反应里触发；任一 reject 立即回调 onRejected）。条目已 settle
   * 时同步回调。调用方在回调里继续同步解析/换入 DOM。
   */
  onSettled(onFulfilled: () => void, onRejected: (error: unknown) => void): void
  /** 等待当前条目的全部 promise settle；任一 reject 立即以该错误 reject。 */
  whenSettled(): Promise<void>
}

type SettledPromiseResult =
  | { status: "fulfilled"; value: unknown }
  | { status: "rejected"; error: unknown }

const settledPromises = new WeakMap<object, SettledPromiseResult>()
const collectionStack: AsyncCollection[] = []

function promiseObjectKey(value: PromiseLike<unknown>): object | null {
  return typeof value === "object" || typeof value === "function" ? (value as object) : null
}

/**
 * 已 settle 的 promise 结果缓存。缓存按 promise 身份（WeakMap）记录：
 * 同一 promise 被多次物化时不再挂起/重跑，已解析的值可直接同步复用；
 * 已拒绝的 promise 由 lazy-node 识别后丢弃其 Lazy 缓存以允许 reset 重试。
 */
export function getSettledPromise(promise: PromiseLike<unknown>): SettledPromiseResult | null {
  const key = promiseObjectKey(promise)
  return key ? (settledPromises.get(key) ?? null) : null
}

function recordPromiseFulfilled(promise: PromiseLike<unknown>, value: unknown): void {
  const key = promiseObjectKey(promise)
  if (key && !settledPromises.has(key)) settledPromises.set(key, { status: "fulfilled", value })
}

function recordPromiseRejected(promise: PromiseLike<unknown>, error: unknown): void {
  const key = promiseObjectKey(promise)
  if (key && !settledPromises.has(key)) settledPromises.set(key, { status: "rejected", error })
}

function makeCollection(options?: AsyncCollectionOptions): AsyncCollection {
  const entries: AsyncEntry[] = []
  interface SettleWaiter {
    remaining: number
    done: boolean
    onFulfilled: () => void
    onRejected: (error: unknown) => void
  }
  const waiters = new Set<SettleWaiter>()
  const notify = (entry: AsyncEntry): void => {
    for (const waiter of Array.from(waiters)) {
      if (waiter.done) continue
      if (entry.status === "rejected") {
        waiter.done = true
        waiters.delete(waiter)
        waiter.onRejected(entry.error)
        continue
      }
      waiter.remaining--
      if (waiter.remaining <= 0) {
        waiter.done = true
        waiters.delete(waiter)
        waiter.onFulfilled()
      }
    }
  }
  const collection: AsyncCollection = {
    entries,
    get pendingCount() {
      let pending = 0
      for (const entry of entries) if (entry.status === "pending") pending++
      return pending
    },
    createAnchor: options?.createAnchor,
    collect(promise, anchor) {
      const key = promiseObjectKey(promise)
      const cached = key ? settledPromises.get(key) : undefined
      let resolveSettled!: () => void
      const settled = new Promise<void>(resolve => {
        resolveSettled = resolve
      })
      const entry: AsyncEntry = {
        promise,
        status: cached?.status ?? "pending",
        anchor,
        settled,
      }
      if (cached?.status === "fulfilled") entry.value = cached.value
      if (cached?.status === "rejected") entry.error = cached.error
      entries.push(entry)
      if (cached) {
        resolveSettled()
      } else {
        Promise.resolve(promise).then(
          value => {
            entry.status = "fulfilled"
            entry.value = value
            recordPromiseFulfilled(promise, value)
            resolveSettled()
            notify(entry)
          },
          error => {
            entry.status = "rejected"
            entry.error = error
            recordPromiseRejected(promise, error)
            resolveSettled()
            notify(entry)
          },
        )
      }
      return entry
    },
    firstRejection() {
      for (const entry of entries) {
        if (entry.status === "rejected") return { error: entry.error }
      }
      return null
    },
    onSettled(onFulfilled, onRejected) {
      for (const entry of entries) {
        if (entry.status === "rejected") {
          onRejected(entry.error)
          return
        }
      }
      let pending = 0
      for (const entry of entries) if (entry.status === "pending") pending++
      if (pending === 0) {
        onFulfilled()
        return
      }
      waiters.add({ remaining: pending, done: false, onFulfilled, onRejected })
    },
    whenSettled() {
      return new Promise<void>((resolve, reject) => {
        collection.onSettled(resolve, reject)
      })
    },
  }
  return collection
}

/** 当前活跃的异步收集窗口；不在 Suspend 求值窗口内时为 null。 */
export function getActiveAsyncCollection(): AsyncCollection | null {
  return collectionStack[collectionStack.length - 1] ?? null
}

/** 在新建的异步收集窗口内同步执行 fn（嵌套 Suspend 各用各的窗口）。 */
export function withAsyncCollection<T>(
  fn: (collection: AsyncCollection) => T,
  options?: AsyncCollectionOptions,
): { value: T; collection: AsyncCollection } {
  const collection = makeCollection(options)
  collectionStack.push(collection)
  try {
    return { value: fn(collection), collection }
  } finally {
    collectionStack.pop()
  }
}

/**
 * 供 jsx-runtime / lazy-node 在遇到 promise 时调用：若处于客户端 Suspend
 * 收集窗口，创建占位注释锚点并登记 promise，返回锚点；否则返回 null
 * （调用方保持原有「Promise rendered outside <Suspend>」报错）。
 */
export function collectAsyncAnchor(promise: PromiseLike<unknown>): unknown | null {
  const collection = getActiveAsyncCollection()
  if (!collection?.createAnchor) return null
  const anchor = collection.createAnchor()
  collection.collect(promise, anchor)
  return anchor
}

/**
 * hydration 用：在异步探针确认全部 promise 已 settle 后，把值树里已解析的
 * promise 换成缓存值并解包 Lazy（不创建 DOM、不等待未决 promise）。
 * 未决/已拒绝且未缓存的值原样返回。
 */
export function resolveSettledValue(value: unknown): unknown {
  if (isLazy(value)) {
    const realized = realizeLazy(value)
    return realized === value ? value : resolveSettledValue(realized)
  }
  if (isPromiseLike(value)) {
    const settled = getSettledPromise(value)
    if (settled?.status === "fulfilled") return resolveSettledValue(settled.value)
    return value
  }
  if (Array.isArray(value)) return value.map(resolveSettledValue)
  return value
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
    const cached = getSettledPromise(v)
    if (cached?.status === "fulfilled") {
      h.onResolved(cached.value)
      return
    }
    h.onPending()
    Promise.resolve(v).then(
      r => {
        recordPromiseFulfilled(v, r)
        if (h.isStale()) h.onSuperseded?.(r)
        else h.onResolved(r)
      },
      e => {
        recordPromiseRejected(v, e)
        if (!h.isStale()) h.onRejected(e)
      },
    )
    return
  }
  if (Array.isArray(v) && v.some(isPromiseLike)) {
    const cachedValues: unknown[] = []
    let allCached = true
    for (const item of v) {
      if (!isPromiseLike(item)) {
        cachedValues.push(item)
        continue
      }
      const cached = getSettledPromise(item)
      if (cached?.status !== "fulfilled") {
        allCached = false
        break
      }
      cachedValues.push(cached.value)
    }
    if (allCached) {
      h.onResolved(cachedValues)
      return
    }
    h.onPending()
    Promise.all(v).then(
      r => {
        for (let i = 0; i < v.length; i++) {
          const item = v[i]
          if (item !== undefined && isPromiseLike(item)) recordPromiseFulfilled(item, r[i])
        }
        if (h.isStale()) h.onSuperseded?.(r)
        else h.onResolved(r)
      },
      e => {
        for (const item of v) {
          if (isPromiseLike(item)) recordPromiseRejected(item, e)
        }
        if (!h.isStale()) h.onRejected(e)
      },
    )
    return
  }
  h.onResolved(v)
}
