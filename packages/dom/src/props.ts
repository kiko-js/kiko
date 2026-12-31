import { isSignal } from "./signal"
import type { WatchableSignal } from "./signal"

/**
 * Prop normalization helpers shared by the client JSX runtime and SSR
 * serializers. Pure functions — no DOM access — so both sides produce the
 * same class string, event type, and innerHTML content.
 */

/** Collect class tokens: strings/numbers, nested arrays, and objects keyed by
 * truthy values. `null` / `undefined` / booleans are skipped. */
function collectClassTokens(value: unknown, out: string[]): void {
  if (value === null || value === undefined || value === false || value === true) return
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (trimmed !== "") out.push(trimmed)
    return
  }
  if (typeof value === "number") {
    if (Number.isFinite(value)) out.push(String(value))
    return
  }
  if (typeof value === "bigint") {
    out.push(String(value))
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectClassTokens(item, out)
    return
  }
  if (typeof value === "object") {
    // classnames-style object map: include keys whose value is truthy.
    const record = value as Record<string, unknown>
    for (const key of Object.keys(record)) {
      if (record[key]) out.push(key)
    }
  }
}

/**
 * Normalize any supported `class` / `className` value to a single
 * space-separated string (empty string means "omit/remove the attribute").
 * Accepts strings, numbers, nested arrays, and objects whose truthy keys are
 * class names; `null` / `undefined` / booleans are skipped. Whitespace is
 * collapsed so client and SSR always emit identical markup.
 */
export function normalizeClassValue(value: unknown): string {
  const tokens: string[] = []
  collectClassTokens(value, tokens)
  return tokens.join(" ").replace(/\s+/g, " ").trim()
}

/**
 * Known built-in DOM event types (lowercase). Only these are normalized to
 * lowercase and eligible for event delegation; any other `onFoo` prop keeps
 * its suffix casing (`onMyEvent` → event type `"MyEvent"`) and gets a direct
 * native listener.
 */
const KNOWN_DOM_EVENT_TYPES = new Set([
  "abort",
  "animationcancel",
  "animationend",
  "animationiteration",
  "animationstart",
  "auxclick",
  "beforeinput",
  "beforematch",
  "beforetoggle",
  "blur",
  "cancel",
  "canplay",
  "canplaythrough",
  "change",
  "click",
  "close",
  "compositionend",
  "compositionstart",
  "compositionupdate",
  "contextmenu",
  "copy",
  "cuechange",
  "cut",
  "dblclick",
  "drag",
  "dragend",
  "dragenter",
  "dragleave",
  "dragover",
  "dragstart",
  "drop",
  "durationchange",
  "emptied",
  "ended",
  "error",
  "focus",
  "focusin",
  "focusout",
  "formdata",
  "fullscreenchange",
  "fullscreenerror",
  "gotpointercapture",
  "hashchange",
  "input",
  "invalid",
  "keydown",
  "keypress",
  "keyup",
  "load",
  "loadeddata",
  "loadedmetadata",
  "loadstart",
  "lostpointercapture",
  "mousedown",
  "mouseenter",
  "mouseleave",
  "mousemove",
  "mouseout",
  "mouseover",
  "mouseup",
  "mousewheel",
  "paste",
  "pause",
  "play",
  "playing",
  "pointercancel",
  "pointerdown",
  "pointerenter",
  "pointerleave",
  "pointermove",
  "pointerout",
  "pointerover",
  "pointerup",
  "popstate",
  "progress",
  "ratechange",
  "reset",
  "resize",
  "scroll",
  "scrollend",
  "search",
  "securitypolicyviolation",
  "seeked",
  "seeking",
  "select",
  "selectionchange",
  "selectstart",
  "slotchange",
  "stalled",
  "storage",
  "submit",
  "suspend",
  "timeupdate",
  "toggle",
  "touchcancel",
  "touchend",
  "touchmove",
  "touchstart",
  "transitioncancel",
  "transitionend",
  "transitionrun",
  "transitionstart",
  "unload",
  "volumechange",
  "waiting",
  "wheel",
])

export interface ResolvedEventHandler {
  /** Native event type passed to addEventListener / delegation maps. */
  type: string
  /** True for `...Capture` props (direct capture-phase listener). */
  capture: boolean
}

/**
 * Parse an `on*` prop into its native event type + capture flag. Built-in
 * events normalize to lowercase (`onClick` → `click`); unknown/custom events
 * keep the suffix casing (`onMyEvent` → `MyEvent`) so `CustomEvent('MyEvent')`
 * can be dispatched. Capture is recognized as a `Capture` suffix.
 */
export function resolveEventHandler(key: string): ResolvedEventHandler | null {
  if (!key.startsWith("on") || key.length <= 2) return null
  const capture = key.endsWith("Capture") && key.length > "onCapture".length
  const suffix = key.slice(2, capture ? -7 : undefined)
  if (suffix === "") return null
  const lower = suffix.toLowerCase()
  return {
    type: KNOWN_DOM_EVENT_TYPES.has(lower) ? lower : suffix,
    capture,
  }
}

/** True when the element props explicitly declare an `innerHTML` slot. */
export function hasInnerHTMLProp(props: Record<string, unknown>): boolean {
  return Object.prototype.hasOwnProperty.call(props, "innerHTML")
}

/**
 * Normalize the raw value of an `innerHTML` prop: unwrap a signal snapshot,
 * treat nullish/false as empty, and stringify everything else. The result is
 * assigned via the IDL `innerHTML` property on the client and emitted as raw
 * element content on the server (never as an attribute).
 */
export function innerHTMLContent(value: unknown): string {
  const resolved = isSignal(value) ? (value as WatchableSignal<unknown>).get() : value
  if (resolved === null || resolved === undefined || resolved === false) return ""
  return String(resolved)
}
