/**
 * JSX type surface for `@kikojs/dom`.
 *
 * These are pure type declarations — no runtime. They make `jsxImportSource:
 * @kikojs/dom` type-check intrinsic elements (`<div />`, `<svg />`, ...), the
 * `ref`/`children`/`style` props, event handlers, and function components with
 * a generic props type. The runtime stays 100% signal-polyfill compatible; the
 * JSX namespace only shapes what the compiler accepts.
 *
 * The namespace is exported from `jsx-runtime.ts` so TypeScript's
 * `jsxImportSource` resolution picks it up.
 */

import type { Props } from "./jsx-runtime"
import type { KikoLazy } from "./lazy-node"
import type { MaybeSignal, ReactiveNode } from "./reactive"
import type { WatchableSignal } from "./signal"

export type { MaybeSignal }

/**
 * Any value the runtime can render: a DOM node, text/number/boolean/nullish
 * (nullish/booleans are skipped), a signal or branded reactive source, a lazy
 * component placeholder, or (nested) arrays of those.
 */
export type Renderable =
  | Node
  | string
  | number
  | boolean
  | null
  | undefined
  | WatchableSignal<unknown>
  | ReactiveNode<unknown>
  | KikoLazy
  | readonly Renderable[]
  | Iterable<Renderable>

/**
 * Value accepted by the `class` / `className` prop: a string, a number,
 * booleans/nullish (ignored), nested arrays, or an object whose truthy keys are
 * class names. The runtime normalizes all shapes to one space-separated string
 * identically on the client and SSR.
 */
export type ClassValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly ClassValue[]
  | Readonly<Record<string, unknown>>

/** A function component: receives `props`, returns anything renderable.
 *  Generic over the concrete props shape so callers get type-checking at the
 *  call site. */
export type Component<P extends Props = Props> = (props: P) => Renderable

/** Event handler maps — the DOM prop name (`onClick`) → handler signature. */
export interface DOMEventHandlers {
  onClick?: MaybeSignal<(event: MouseEvent) => void>
  onAuxClick?: MaybeSignal<(event: MouseEvent) => void>
  onDblClick?: MaybeSignal<(event: MouseEvent) => void>
  onMouseDown?: MaybeSignal<(event: MouseEvent) => void>
  onMouseUp?: MaybeSignal<(event: MouseEvent) => void>
  onMouseMove?: MaybeSignal<(event: MouseEvent) => void>
  onMouseEnter?: MaybeSignal<(event: MouseEvent) => void>
  onMouseLeave?: MaybeSignal<(event: MouseEvent) => void>
  onMouseOver?: MaybeSignal<(event: MouseEvent) => void>
  onMouseOut?: MaybeSignal<(event: MouseEvent) => void>
  onKeyDown?: MaybeSignal<(event: KeyboardEvent) => void>
  onKeyUp?: MaybeSignal<(event: KeyboardEvent) => void>
  onKeyPress?: MaybeSignal<(event: KeyboardEvent) => void>
  onInput?: MaybeSignal<(event: InputEvent) => void>
  onChange?: MaybeSignal<(event: Event) => void>
  onFocus?: MaybeSignal<(event: FocusEvent) => void>
  onBlur?: MaybeSignal<(event: FocusEvent) => void>
  /** 表单提交：kiko 不自动 preventDefault。如需 SPA 内处理，首行手写 `e.preventDefault()`，否则浏览器原生提交并跳页。 */
  onSubmit?: MaybeSignal<(event: SubmitEvent) => void>
  onReset?: MaybeSignal<(event: Event) => void>
  onScroll?: MaybeSignal<(event: Event) => void>
  onLoad?: MaybeSignal<(event: Event) => void>
  onError?: MaybeSignal<(event: Event) => void>
  onTouchStart?: MaybeSignal<(event: TouchEvent) => void>
  onTouchMove?: MaybeSignal<(event: TouchEvent) => void>
  onTouchEnd?: MaybeSignal<(event: TouchEvent) => void>
  onPointerDown?: MaybeSignal<(event: PointerEvent) => void>
  onPointerUp?: MaybeSignal<(event: PointerEvent) => void>
  onPointerMove?: MaybeSignal<(event: PointerEvent) => void>
  onPointerOver?: MaybeSignal<(event: PointerEvent) => void>
  onPointerOut?: MaybeSignal<(event: PointerEvent) => void>
  onPointerEnter?: MaybeSignal<(event: PointerEvent) => void>
  onPointerLeave?: MaybeSignal<(event: PointerEvent) => void>
  onPointerCancel?: MaybeSignal<(event: PointerEvent) => void>
  onWheel?: MaybeSignal<(event: WheelEvent) => void>
  onContextMenu?: MaybeSignal<(event: MouseEvent) => void>
  onDrag?: MaybeSignal<(event: DragEvent) => void>
  onDragStart?: MaybeSignal<(event: DragEvent) => void>
  onDragEnd?: MaybeSignal<(event: DragEvent) => void>
  onDragEnter?: MaybeSignal<(event: DragEvent) => void>
  onDragLeave?: MaybeSignal<(event: DragEvent) => void>
  onDragOver?: MaybeSignal<(event: DragEvent) => void>
  onDrop?: MaybeSignal<(event: DragEvent) => void>
  onCopy?: MaybeSignal<(event: ClipboardEvent) => void>
  onCut?: MaybeSignal<(event: ClipboardEvent) => void>
  onPaste?: MaybeSignal<(event: ClipboardEvent) => void>
}

/** Capture-phase variants (`onClickCapture` …), derived from `DOMEventHandlers`.
 * Capture handlers attach as direct native listeners (exact capture semantics). */
export type DOMCaptureHandlers = {
  [K in keyof DOMEventHandlers as `${K}Capture`]?: DOMEventHandlers[K]
}

/**
 * Handler accepted by a custom `on*` prop (`onMyEvent`). Declared bivariant so
 * handlers taking a concrete Event subtype (CustomEvent, MouseEvent, ...) stay
 * assignable while known props (`onClick`) keep their strict signatures.
 */
export type CustomEventHandler = { bivarianceHack(event: Event): void }["bivarianceHack"]

/** Custom-event index (`onMyEvent`, `onMyEventCapture`). Applied only through
 *  the JSX intrinsic intersection so it never weakens known event handlers. */
export type CustomEventProps = {
  [event: `on${string}`]: MaybeSignal<CustomEventHandler>
}

/**
 * Global attributes shared by every HTML and SVG element. There is **no broad
 * `[key: string]: unknown` index signature** — arbitrary props are rejected
 * (notably `key`, which kiko does not use for reconciliation). Extend this
 * interface (declaration merging) or `HTMLIntrinsicElements` for app-specific
 * attributes.
 *
 * `innerHTML` is a raw HTML content slot: the runtime assigns the IDL property
 * (client) / emits the value verbatim (SSR) and ignores `children`. The value
 * is trusted markup — never pass unsanitized user input (XSS risk).
 */
export interface GlobalAttributes<T extends Element = Element> {
  children?: unknown
  ref?: ((el: T) => void | (() => void)) | { current: T | null }
  id?: MaybeSignal<string>
  /** Class names: string, nested arrays, truthy-key objects, nullish/false. */
  class?: MaybeSignal<ClassValue>
  className?: MaybeSignal<ClassValue>
  /** Raw HTML content; ignores children; trusted markup (XSS boundary). */
  innerHTML?: MaybeSignal<string>
  style?: MaybeSignal<string | Record<string, string | number | null | undefined | false>>
  title?: MaybeSignal<string>
  lang?: MaybeSignal<string>
  dir?: MaybeSignal<string>
  hidden?: MaybeSignal<boolean>
  tabIndex?: MaybeSignal<number>
  role?: MaybeSignal<string>
  draggable?: MaybeSignal<boolean>
  spellCheck?: MaybeSignal<boolean>
  /** Lowercase HTML spelling kept for compatibility with `<div spellcheck>`. */
  spellcheck?: MaybeSignal<boolean>
  contentEditable?: MaybeSignal<boolean | "true" | "false" | "plaintext-only">
  dataset?: MaybeSignal<Record<string, string | number | boolean | null | undefined>>
  inert?: MaybeSignal<boolean>
  slot?: MaybeSignal<string>
  part?: MaybeSignal<string>
  accessKey?: MaybeSignal<string>
  autoCapitalize?: MaybeSignal<
    "off" | "none" | "on" | "sentences" | "words" | "characters" | (string & {})
  >
  enterKeyHint?: MaybeSignal<
    "enter" | "done" | "go" | "next" | "previous" | "search" | "send" | (string & {})
  >
  inputMode?: MaybeSignal<
    "none" | "text" | "decimal" | "numeric" | "tel" | "search" | "email" | "url" | (string & {})
  >
  translate?: MaybeSignal<"yes" | "no" | boolean>
  nonce?: MaybeSignal<string>
  popover?: MaybeSignal<boolean | "auto" | "manual" | "hint" | (string & {})>
  is?: MaybeSignal<string>
  itemScope?: MaybeSignal<boolean>
  itemID?: MaybeSignal<string>
  itemType?: MaybeSignal<string>
  itemProp?: MaybeSignal<string>
  itemRef?: MaybeSignal<string>
  [data: `data-${string}`]: unknown
  [aria: `aria-${string}`]: unknown
}

/** Attributes shared by every HTML element (plus HTML-only globals). */
export interface HTMLAttributes<T extends HTMLElement> extends GlobalAttributes<T> {
  /** `<option>` selectedness; assigns the IDL property and syncs the attribute. */
  selected?: MaybeSignal<boolean>
  /** `<label for>` 的 JSX 写法（`for` 是保留字）；运行时归一化为 `for` 属性。 */
  htmlFor?: MaybeSignal<string>
}

/** HTML attributes + DOM event handlers. */
export interface HTMLProps<T extends HTMLElement>
  extends HTMLAttributes<T>, DOMEventHandlers, DOMCaptureHandlers {}

/** `<input>`-specific attributes (kept under the historical `FormProps` name). */
export interface FormProps extends HTMLProps<HTMLInputElement> {
  type?: MaybeSignal<string>
  name?: MaybeSignal<string>
  value?: MaybeSignal<string | number | boolean | readonly string[] | null | undefined>
  checked?: MaybeSignal<boolean>
  disabled?: MaybeSignal<boolean>
  placeholder?: MaybeSignal<string>
  required?: MaybeSignal<boolean>
  readOnly?: MaybeSignal<boolean>
  autoFocus?: MaybeSignal<boolean>
  multiple?: MaybeSignal<boolean>
  accept?: MaybeSignal<string>
  alt?: MaybeSignal<string>
  src?: MaybeSignal<string>
  list?: MaybeSignal<string>
  size?: MaybeSignal<number | string>
  form?: MaybeSignal<string>
  formAction?: MaybeSignal<string>
  formEncType?: MaybeSignal<string>
  formMethod?: MaybeSignal<string>
  formNoValidate?: MaybeSignal<boolean>
  formTarget?: MaybeSignal<string>
  dirName?: MaybeSignal<string>
  min?: MaybeSignal<number | string>
  max?: MaybeSignal<number | string>
  minLength?: MaybeSignal<number>
  maxLength?: MaybeSignal<number>
  step?: MaybeSignal<number | string>
  pattern?: MaybeSignal<string>
  autocomplete?: MaybeSignal<string>
  autoComplete?: MaybeSignal<string>
}

/** `<form>`-specific attributes. */
export interface FormElementProps extends HTMLProps<HTMLFormElement> {
  action?: MaybeSignal<string>
  method?: MaybeSignal<"get" | "post" | "dialog" | (string & {})>
  enctype?: MaybeSignal<string>
  encType?: MaybeSignal<string>
  noValidate?: MaybeSignal<boolean>
  target?: MaybeSignal<"_self" | "_blank" | "_parent" | "_top" | (string & {})>
  name?: MaybeSignal<string>
  autocomplete?: MaybeSignal<string>
  autoComplete?: MaybeSignal<string>
  acceptCharset?: MaybeSignal<string>
  rel?: MaybeSignal<string>
}

/** `<textarea>`-specific attributes. */
export interface TextareaProps extends HTMLProps<HTMLTextAreaElement> {
  name?: MaybeSignal<string>
  value?: MaybeSignal<string | number | null | undefined>
  rows?: MaybeSignal<number | string>
  cols?: MaybeSignal<number | string>
  placeholder?: MaybeSignal<string>
  disabled?: MaybeSignal<boolean>
  readOnly?: MaybeSignal<boolean>
  required?: MaybeSignal<boolean>
  maxLength?: MaybeSignal<number>
  minLength?: MaybeSignal<number>
  wrap?: MaybeSignal<"soft" | "hard" | "off" | (string & {})>
  form?: MaybeSignal<string>
  dirName?: MaybeSignal<string>
  autoComplete?: MaybeSignal<string>
  autocomplete?: MaybeSignal<string>
  autoFocus?: MaybeSignal<boolean>
  spellCheck?: MaybeSignal<boolean>
}

/** `<select>`-specific attributes. */
export interface SelectProps extends HTMLProps<HTMLSelectElement> {
  name?: MaybeSignal<string>
  value?: MaybeSignal<string | number | readonly string[] | null | undefined>
  multiple?: MaybeSignal<boolean>
  required?: MaybeSignal<boolean>
  disabled?: MaybeSignal<boolean>
  size?: MaybeSignal<number | string>
  form?: MaybeSignal<string>
  autoComplete?: MaybeSignal<string>
  autocomplete?: MaybeSignal<string>
  autoFocus?: MaybeSignal<boolean>
}

/** `<option>`-specific attributes. */
export interface OptionProps extends HTMLProps<HTMLOptionElement> {
  value?: MaybeSignal<string | number | null | undefined>
  disabled?: MaybeSignal<boolean>
  selected?: MaybeSignal<boolean>
  label?: MaybeSignal<string>
}

/** `<a>`-specific. */
export interface AnchorProps extends HTMLProps<HTMLAnchorElement> {
  href?: MaybeSignal<string>
  target?: MaybeSignal<string>
  rel?: MaybeSignal<string>
  download?: MaybeSignal<string | boolean>
  hreflang?: MaybeSignal<string>
  type?: MaybeSignal<string>
  ping?: MaybeSignal<string>
  referrerPolicy?: MaybeSignal<string>
}

/** `<img>`-specific. */
export interface ImgProps extends HTMLProps<HTMLImageElement> {
  src?: MaybeSignal<string>
  alt?: MaybeSignal<string>
  width?: MaybeSignal<number | string>
  height?: MaybeSignal<number | string>
  srcSet?: MaybeSignal<string>
  sizes?: MaybeSignal<string>
  crossOrigin?: MaybeSignal<"anonymous" | "use-credentials" | "" | (string & {})>
  decoding?: MaybeSignal<"sync" | "async" | "auto" | (string & {})>
  loading?: MaybeSignal<"lazy" | "eager">
  referrerPolicy?: MaybeSignal<string>
  fetchPriority?: MaybeSignal<"high" | "low" | "auto" | (string & {})>
  useMap?: MaybeSignal<string>
}

/** `<button>`-specific. */
export interface ButtonProps extends HTMLProps<HTMLButtonElement> {
  type?: MaybeSignal<"button" | "submit" | "reset">
  disabled?: MaybeSignal<boolean>
  name?: MaybeSignal<string>
  value?: MaybeSignal<string>
  form?: MaybeSignal<string>
  formAction?: MaybeSignal<string>
  formEncType?: MaybeSignal<string>
  formMethod?: MaybeSignal<string>
  formNoValidate?: MaybeSignal<boolean>
  formTarget?: MaybeSignal<string>
}

/** SVG attributes — a permissive subset; SVG has its own attribute set. */
export interface SVGProps<T extends SVGElement> extends GlobalAttributes<T> {
  width?: MaybeSignal<number | string>
  height?: MaybeSignal<number | string>
  viewBox?: MaybeSignal<string>
  fill?: MaybeSignal<string>
  stroke?: MaybeSignal<string>
  strokeWidth?: MaybeSignal<number | string>
  d?: MaybeSignal<string>
  cx?: MaybeSignal<number | string>
  cy?: MaybeSignal<number | string>
  r?: MaybeSignal<number | string>
  x?: MaybeSignal<number | string>
  y?: MaybeSignal<number | string>
  x1?: MaybeSignal<number | string>
  y1?: MaybeSignal<number | string>
  x2?: MaybeSignal<number | string>
  y2?: MaybeSignal<number | string>
  points?: MaybeSignal<string>
  transform?: MaybeSignal<string>
  href?: MaybeSignal<string>
}

/** Map of intrinsic HTML tag → props. */
export interface HTMLIntrinsicElements {
  a: AnchorProps
  abbr: HTMLProps<HTMLElement>
  address: HTMLProps<HTMLElement>
  article: HTMLProps<HTMLElement>
  aside: HTMLProps<HTMLElement>
  audio: HTMLProps<HTMLAudioElement>
  b: HTMLProps<HTMLElement>
  base: HTMLProps<HTMLBaseElement>
  bdi: HTMLProps<HTMLElement>
  bdo: HTMLProps<HTMLElement>
  blockquote: HTMLProps<HTMLQuoteElement>
  body: HTMLProps<HTMLBodyElement>
  br: HTMLProps<HTMLBRElement>
  button: ButtonProps
  canvas: HTMLProps<HTMLCanvasElement>
  caption: HTMLProps<HTMLTableCaptionElement>
  cite: HTMLProps<HTMLElement>
  code: HTMLProps<HTMLElement>
  col: HTMLProps<HTMLTableColElement>
  colgroup: HTMLProps<HTMLTableColElement>
  data: HTMLProps<HTMLDataElement>
  datalist: HTMLProps<HTMLDataListElement>
  dd: HTMLProps<HTMLElement>
  del: HTMLProps<HTMLModElement>
  details: HTMLProps<HTMLDetailsElement>
  dfn: HTMLProps<HTMLElement>
  dialog: HTMLProps<HTMLDialogElement>
  div: HTMLProps<HTMLDivElement>
  dl: HTMLProps<HTMLDListElement>
  dt: HTMLProps<HTMLElement>
  em: HTMLProps<HTMLElement>
  embed: HTMLProps<HTMLEmbedElement>
  fieldset: HTMLProps<HTMLFieldSetElement>
  figcaption: HTMLProps<HTMLElement>
  figure: HTMLProps<HTMLElement>
  footer: HTMLProps<HTMLElement>
  form: FormElementProps
  h1: HTMLProps<HTMLHeadingElement>
  h2: HTMLProps<HTMLHeadingElement>
  h3: HTMLProps<HTMLHeadingElement>
  h4: HTMLProps<HTMLHeadingElement>
  h5: HTMLProps<HTMLHeadingElement>
  h6: HTMLProps<HTMLHeadingElement>
  head: HTMLProps<HTMLHeadElement>
  header: HTMLProps<HTMLElement>
  hgroup: HTMLProps<HTMLElement>
  hr: HTMLProps<HTMLHRElement>
  html: HTMLProps<HTMLHtmlElement>
  i: HTMLProps<HTMLElement>
  iframe: HTMLProps<HTMLIFrameElement>
  img: ImgProps
  input: FormProps
  ins: HTMLProps<HTMLModElement>
  kbd: HTMLProps<HTMLElement>
  label: HTMLProps<HTMLLabelElement>
  legend: HTMLProps<HTMLLegendElement>
  li: HTMLProps<HTMLLIElement>
  link: HTMLProps<HTMLLinkElement>
  main: HTMLProps<HTMLElement>
  map: HTMLProps<HTMLMapElement>
  mark: HTMLProps<HTMLElement>
  menu: HTMLProps<HTMLMenuElement>
  meta: HTMLProps<HTMLMetaElement>
  meter: HTMLProps<HTMLMeterElement>
  nav: HTMLProps<HTMLElement>
  noscript: HTMLProps<HTMLElement>
  object: HTMLProps<HTMLObjectElement>
  ol: HTMLProps<HTMLOListElement>
  optgroup: HTMLProps<HTMLOptGroupElement>
  option: OptionProps
  output: HTMLProps<HTMLOutputElement>
  p: HTMLProps<HTMLParagraphElement>
  param: HTMLProps<HTMLParamElement>
  picture: HTMLProps<HTMLPictureElement>
  pre: HTMLProps<HTMLPreElement>
  progress: HTMLProps<HTMLProgressElement>
  q: HTMLProps<HTMLQuoteElement>
  rp: HTMLProps<HTMLElement>
  rt: HTMLProps<HTMLElement>
  ruby: HTMLProps<HTMLElement>
  s: HTMLProps<HTMLElement>
  samp: HTMLProps<HTMLElement>
  script: HTMLProps<HTMLScriptElement>
  section: HTMLProps<HTMLElement>
  select: SelectProps
  small: HTMLProps<HTMLElement>
  source: HTMLProps<HTMLSourceElement>
  span: HTMLProps<HTMLSpanElement>
  strong: HTMLProps<HTMLElement>
  style: HTMLProps<HTMLStyleElement> & { global?: boolean }
  sub: HTMLProps<HTMLElement>
  summary: HTMLProps<HTMLElement>
  sup: HTMLProps<HTMLElement>
  table: HTMLProps<HTMLTableElement>
  tbody: HTMLProps<HTMLTableSectionElement>
  td: HTMLProps<HTMLTableCellElement>
  template: HTMLProps<HTMLTemplateElement>
  textarea: TextareaProps
  tfoot: HTMLProps<HTMLTableSectionElement>
  th: HTMLProps<HTMLTableCellElement>
  thead: HTMLProps<HTMLTableSectionElement>
  time: HTMLProps<HTMLTimeElement>
  title: HTMLProps<HTMLTitleElement>
  tr: HTMLProps<HTMLTableRowElement>
  track: HTMLProps<HTMLTrackElement>
  u: HTMLProps<HTMLElement>
  ul: HTMLProps<HTMLUListElement>
  var: HTMLProps<HTMLElement>
  video: HTMLProps<HTMLVideoElement>
  wbr: HTMLProps<HTMLElement>
}

/** Map of intrinsic SVG tag → props. */
export interface SVGIntrinsicElements {
  svg: SVGProps<SVGSVGElement>
  path: SVGProps<SVGPathElement>
  circle: SVGProps<SVGCircleElement>
  ellipse: SVGProps<SVGEllipseElement>
  rect: SVGProps<SVGRectElement>
  g: SVGProps<SVGGElement>
  defs: SVGProps<SVGDefsElement>
  use: SVGProps<SVGUseElement>
  symbol: SVGProps<SVGSymbolElement>
  linearGradient: SVGProps<SVGLinearGradientElement>
  radialGradient: SVGProps<SVGRadialGradientElement>
  stop: SVGProps<SVGStopElement>
  text: SVGProps<SVGTextElement>
  tspan: SVGProps<SVGTSpanElement>
  polygon: SVGProps<SVGPolygonElement>
  polyline: SVGProps<SVGPolylineElement>
  line: SVGProps<SVGLineElement>
  image: SVGProps<SVGImageElement>
  clipPath: SVGProps<SVGClipPathElement>
  mask: SVGProps<SVGMaskElement>
  pattern: SVGProps<SVGPatternElement>
  marker: SVGProps<SVGMarkerElement>
  filter: SVGProps<SVGFilterElement>
  animate: SVGProps<SVGElement>
  animateTransform: SVGProps<SVGElement>
  animateMotion: SVGProps<SVGElement>
  set: SVGProps<SVGElement>
  foreignObject: SVGProps<SVGForeignObjectElement>
  desc: SVGProps<SVGDescElement>
  metadata: SVGProps<SVGMetadataElement>
  switch: SVGProps<SVGSwitchElement>
  view: SVGProps<SVGViewElement>
}

/**
 * The JSX namespace consumed by `jsxImportSource: @kikojs/dom`.
 * `IntrinsicElements` is the union of HTML and SVG maps; a `[tag: string]`
 * fallback keeps custom/web-component tags compiling without allowing
 * arbitrary attributes on known tags. Custom events (`onMyEvent`) are accepted
 * through `CustomEventProps` intersected at the intrinsic site, so known
 * handlers stay strictly typed and `key` remains rejected.
 */
export namespace JSX {
  export type Element = Renderable
  // 异步组件（返回 Promise<Node>，需配合 <Suspend> 使用）也允许作为 JSX 元素；
  // 显式声明 ElementType 使 TS 走该联合而非默认的"构造函数返回 Element"。
  // `never` 参数经逆变接受任意 props 形状的组件（含无 props 组件）。
  export type ElementType =
    | string
    | ((props: never) => Renderable)
    | ((props?: never) => Promise<Renderable>)
  // kiko has no class components — only function `Component<P>`. `void`
  // makes any class-component usage a type error rather than silently
  // treating a class instance as a `Node`.
  export type ElementClass = void
  export interface ElementAttributesProperty {
    props: unknown
  }
  export type LibraryManagedAttributes<_C, P> = P
  export interface ElementChildrenAttribute {
    children: unknown
  }
  export type IntrinsicElements = {
    [K in keyof HTMLIntrinsicElements]: HTMLIntrinsicElements[K] & CustomEventProps
  } & {
    [K in keyof SVGIntrinsicElements]: SVGIntrinsicElements[K] & CustomEventProps
  } & {
    [tag: string]: HTMLAttributes<HTMLElement> & CustomEventProps
  }
}
