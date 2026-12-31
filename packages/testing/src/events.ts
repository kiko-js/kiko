import { ensureTestDOM } from "./dom"

/** `fireEvent` 的 init：可传构造器对应字段，也可传任意额外属性。 */
export interface FireEventInit {
  bubbles?: boolean
  cancelable?: boolean
  composed?: boolean
  /** CustomEvent 可携带任意 detail；MouseEvent 默认 1/2。 */
  detail?: unknown
  // MouseEvent
  button?: number
  buttons?: number
  clientX?: number
  clientY?: number
  ctrlKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
  metaKey?: boolean
  relatedTarget?: EventTarget | null
  // KeyboardEvent
  key?: string
  code?: string
  repeat?: boolean
  location?: number
  // InputEvent
  data?: string | null
  inputType?: string
  isComposing?: boolean
  [key: string]: unknown
}

const MOUSE_EVENTS = new Set([
  "click",
  "dblclick",
  "auxclick",
  "contextmenu",
  "mousedown",
  "mouseup",
  "mousemove",
  "mouseover",
  "mouseout",
  "mouseenter",
  "mouseleave",
])
const KEYBOARD_EVENTS = new Set(["keydown", "keyup", "keypress"])
const INPUT_EVENTS = new Set(["input", "beforeinput"])
const FOCUS_EVENTS = new Set(["focus", "blur", "focusin", "focusout"])
const BASIC_EVENTS = new Set([
  "change",
  "submit",
  "reset",
  "select",
  "invalid",
  "toggle",
  "load",
  "error",
  "abort",
  "scroll",
  "slotchange",
])

/** 各事件类型的 bubbles/cancelable 默认值（遵循 DOM 语义，可由 init 覆盖）。 */
const EVENT_DEFAULTS: Record<string, { bubbles?: boolean; cancelable?: boolean }> = {
  click: { bubbles: true, cancelable: true },
  dblclick: { bubbles: true, cancelable: true },
  auxclick: { bubbles: true, cancelable: true },
  contextmenu: { bubbles: true, cancelable: true },
  mousedown: { bubbles: true, cancelable: true },
  mouseup: { bubbles: true, cancelable: true },
  mousemove: { bubbles: true, cancelable: true },
  mouseover: { bubbles: true, cancelable: true },
  mouseout: { bubbles: true, cancelable: true },
  mouseenter: { bubbles: false, cancelable: false },
  mouseleave: { bubbles: false, cancelable: false },
  keydown: { bubbles: true, cancelable: true },
  keyup: { bubbles: true, cancelable: true },
  keypress: { bubbles: true, cancelable: true },
  input: { bubbles: true, cancelable: false },
  beforeinput: { bubbles: true, cancelable: true },
  change: { bubbles: true, cancelable: false },
  submit: { bubbles: true, cancelable: true },
  reset: { bubbles: true, cancelable: true },
  focus: { bubbles: false, cancelable: false },
  blur: { bubbles: false, cancelable: false },
  focusin: { bubbles: true, cancelable: false },
  focusout: { bubbles: true, cancelable: false },
  select: { bubbles: true, cancelable: false },
  scroll: { bubbles: false, cancelable: false },
  load: { bubbles: false, cancelable: false },
  error: { bubbles: false, cancelable: false },
  abort: { bubbles: false, cancelable: false },
}

type EventConstructorName =
  | "Event"
  | "MouseEvent"
  | "KeyboardEvent"
  | "InputEvent"
  | "FocusEvent"
  | "CustomEvent"

function constructorNameFor(type: string): EventConstructorName {
  if (MOUSE_EVENTS.has(type) || type.startsWith("mouse")) return "MouseEvent"
  if (KEYBOARD_EVENTS.has(type) || type.startsWith("key")) return "KeyboardEvent"
  if (INPUT_EVENTS.has(type)) return "InputEvent"
  if (FOCUS_EVENTS.has(type)) return "FocusEvent"
  if (BASIC_EVENTS.has(type)) return "Event"
  // 未知类型按 CustomEvent 处理，支持 detail 等自定义载荷。
  return "CustomEvent"
}

type ViewRecord = Record<string, unknown>

function viewFor(target: EventTarget): ViewRecord | undefined {
  const anyTarget = target as unknown as {
    ownerDocument?: Document | null
    nodeType?: number
    document?: Document
    defaultView?: unknown
  }
  const doc: Document | undefined =
    anyTarget.ownerDocument ??
    (anyTarget.nodeType === 9 ? (target as unknown as Document) : anyTarget.document)
  const view = (doc?.defaultView ?? undefined) as ViewRecord | undefined
  return view && typeof view === "object" ? view : undefined
}

function resolveConstructor(
  name: EventConstructorName,
  view: ViewRecord | undefined,
): new (type: string, init?: Record<string, unknown>) => Event {
  const fromView = view?.[name]
  if (typeof fromView === "function") {
    return fromView as new (type: string, init?: Record<string, unknown>) => Event
  }
  const globalRecord = globalThis as unknown as ViewRecord
  const fromGlobal = globalRecord[name]
  if (typeof fromGlobal === "function") {
    return fromGlobal as new (type: string, init?: Record<string, unknown>) => Event
  }
  ensureTestDOM()
  const afterInstall = globalRecord[name]
  if (typeof afterInstall !== "function") {
    throw new Error(`[kiko testing] ${name} constructor is not available`)
  }
  return afterInstall as new (type: string, init?: Record<string, unknown>) => Event
}

/**
 * 在元素上触发一个事件（`el.dispatchEvent`）。
 *
 * 按 type 选择构造器：mouse* → `MouseEvent`；key* → `KeyboardEvent`；
 * input/beforeinput → `InputEvent`；focus/blur/focusin/focusout → `FocusEvent`；
 * change/submit/... → `Event`；其余（含 `custom`）→ `CustomEvent`。
 * `bubbles`/`cancelable` 有符合 DOM 语义的默认值并可被 `init` 覆盖，返回
 * 已派发的事件对象（可检查 `defaultPrevented` / `detail` 等）。
 */
export function fireEvent(el: EventTarget, type: string, init: FireEventInit = {}): Event {
  const constructorName = constructorNameFor(type)
  const view = viewFor(el)
  const Ctor = resolveConstructor(constructorName, view)
  const defaults = { bubbles: true, cancelable: true, ...EVENT_DEFAULTS[type] }
  const eventInit: Record<string, unknown> = { ...defaults, ...init }
  switch (constructorName) {
    case "MouseEvent":
      if (eventInit.button === undefined) eventInit.button = 0
      if (
        eventInit.detail === undefined &&
        type !== "mousemove" &&
        type !== "mouseover" &&
        type !== "mouseout" &&
        type !== "mouseenter" &&
        type !== "mouseleave"
      ) {
        eventInit.detail = type === "dblclick" ? 2 : 1
      }
      break
    case "KeyboardEvent":
      if (eventInit.key === undefined) eventInit.key = ""
      if (eventInit.code === undefined) eventInit.code = ""
      break
    case "InputEvent":
      if (eventInit.data === undefined) eventInit.data = null
      if (eventInit.inputType === undefined) eventInit.inputType = ""
      if (eventInit.isComposing === undefined) eventInit.isComposing = false
      break
    case "FocusEvent":
      if (eventInit.relatedTarget === undefined) eventInit.relatedTarget = null
      break
    case "CustomEvent":
      if (eventInit.detail === undefined) eventInit.detail = null
      break
    default:
      break
  }
  const event = new Ctor(type, eventInit)
  el.dispatchEvent(event)
  return event
}
