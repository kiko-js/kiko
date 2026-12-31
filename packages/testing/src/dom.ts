import { Window as HappyWindow } from "happy-dom"

/**
 * 无头测试 DOM：用 happy-dom 安装浏览器全局。
 *
 * `mount` / `hydrateStrict` 首次调用会自动安装；也可以显式调用
 * `createTestDOM()` / `installTestDOM()` 并在 afterAll 里 `cleanup()`。
 * 自动安装的状态记录在 `globalThis[Symbol.for("kiko:testing.dom")]`，
 * 多个入口 / 多次调用只安装一次。若测试文件已自行安装 DOM
 * （如 `packages/dom/test/setup.ts`），这里会复用它，cleanup 不会拆除
 * 外部安装的全局。
 */

const DOM_STATE_KEY: unique symbol = Symbol.for("kiko:testing.dom")

export interface TestDOMOptions {
  /** 忽略已有安装，强制创建并安装一个新的 happy-dom Window。 */
  force?: boolean
}

export interface TestDOMHandle {
  /** happy-dom Window 实例；按浏览器全局 Window 类型暴露。 */
  readonly window: Window
  readonly document: Document
  /** 幂等：恢复安装前的全局（只有本包创建的 Window 才会被关闭/拆除）。 */
  readonly cleanup: () => void
  /** 是否由本句柄创建并拥有该 Window（false 表示复用外部已安装的 DOM）。 */
  readonly owned: boolean
}

interface DOMState {
  handle: TestDOMHandle
}

type GlobalRecord = Record<string, unknown>

function globals(): GlobalRecord {
  return globalThis as unknown as GlobalRecord
}

function storedState(): DOMState | undefined {
  return (globalThis as unknown as Record<PropertyKey, unknown>)[DOM_STATE_KEY] as
    | DOMState
    | undefined
}

function setStoredState(state: DOMState | undefined): void {
  const g = globalThis as unknown as Record<PropertyKey, unknown>
  if (state === undefined) delete g[DOM_STATE_KEY]
  else g[DOM_STATE_KEY] = state
}

/** 每个全局名如何从 happy-dom Window 取值。只覆盖测试/框架实际会用到的 API。 */
const GLOBAL_GETTERS: Record<string, (w: HappyWindow) => unknown> = {
  window: w => w,
  document: w => w.document,
  location: w => w.location,
  history: w => w.history,
  Node: w => w.Node,
  Element: w => w.Element,
  HTMLElement: w => w.HTMLElement,
  SVGElement: w => w.SVGElement,
  Document: w => w.Document,
  DocumentFragment: w => w.DocumentFragment,
  Text: w => w.Text,
  Comment: w => w.Comment,
  Event: w => w.Event,
  MouseEvent: w => w.MouseEvent,
  KeyboardEvent: w => w.KeyboardEvent,
  InputEvent: w => w.InputEvent,
  CustomEvent: w => w.CustomEvent,
  FocusEvent: w => w.FocusEvent,
  HTMLInputElement: w => w.HTMLInputElement,
  HTMLTemplateElement: w => w.HTMLTemplateElement,
  MutationObserver: w => w.MutationObserver,
  requestAnimationFrame: w => w.requestAnimationFrame.bind(w),
  cancelAnimationFrame: w => w.cancelAnimationFrame.bind(w),
  getComputedStyle: w => w.getComputedStyle.bind(w),
}

function createWindow(): HappyWindow {
  return new HappyWindow({
    settings: {
      // happy-dom v20+ 默认禁用 JS 求值；测试执行的都是可信代码，开启后
      // 内联脚本 / 事件属性行为更接近浏览器。
      enableJavaScriptEvaluation: true,
      // 可信测试环境：静默 happy-dom 对不安全环境的安全告警。
      suppressInsecureJavaScriptEnvironmentWarning: true,
    },
  })
}

interface InstalledGlobals {
  restore: () => void
}

function installGlobals(win: HappyWindow): InstalledGlobals {
  const g = globals()
  const saved = new Map<string, PropertyDescriptor | undefined>()
  for (const [key, getter] of Object.entries(GLOBAL_GETTERS)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    g[key] = getter(win)
  }
  let restored = false
  return {
    restore: () => {
      if (restored) return
      restored = true
      for (const [key, descriptor] of saved) {
        try {
          if (descriptor) Object.defineProperty(globalThis, key, descriptor)
          else delete g[key]
        } catch {
          // 不可配置的全局保底还原为 undefined，避免把测试窗口泄漏给下一个用例。
          try {
            g[key] = undefined
          } catch {
            // 完全不可写：保持原值
          }
        }
      }
    },
  }
}

function hasExternalDOM(): boolean {
  const g = globals()
  const doc = g.document as { createElement?: unknown } | null | undefined
  return (
    typeof doc === "object" &&
    doc !== null &&
    typeof doc.createElement === "function" &&
    typeof g.window === "object" &&
    g.window !== null
  )
}

function isHandleActive(handle: TestDOMHandle): boolean {
  const g = globals()
  return g.window === handle.window && g.document === handle.document
}

function closeWindow(win: HappyWindow): void {
  try {
    const happy = (win as unknown as { happyDOM?: { close?: () => unknown } }).happyDOM
    if (happy && typeof happy.close === "function") {
      void Promise.resolve(happy.close()).catch(() => {})
    }
  } catch {
    // 关闭失败不影响全局还原
  }
}

function abandonHandle(handle: TestDOMHandle): void {
  if (handle.owned) closeWindow(handle.window as unknown as HappyWindow)
}

function createExternalHandle(): TestDOMHandle {
  const g = globals()
  const win = g.window as Window
  const doc = g.document as Document
  let handle: TestDOMHandle
  handle = {
    window: win,
    document: doc,
    owned: false,
    cleanup: () => {
      // 复用外部（如 packages/dom/test/setup.ts）安装的 DOM 时只摘掉登记，
      // 不拆除不属于本包的全局。
      if (storedState()?.handle === handle) setStoredState(undefined)
    },
  }
  return handle
}

/**
 * 安装测试 DOM（幂等）。已有外部 DOM 或本包已安装时直接复用返回；
 * 传 `{ force: true }` 会先清理旧安装再创建新 Window。
 */
export function installTestDOM(options: TestDOMOptions = {}): TestDOMHandle {
  const existing = storedState()?.handle
  if (existing) {
    if (!options.force && isHandleActive(existing)) return existing
    if (options.force && isHandleActive(existing)) existing.cleanup()
    // 句柄已失效：全局被外部 setup 覆盖或已被手工还原。只关闭旧 Window，
    // 不能用旧 cleanup 还原全局（那会覆盖后来安装的外部 DOM）。
    else abandonHandle(existing)
    setStoredState(undefined)
  }
  if (!options.force && hasExternalDOM()) {
    const external = createExternalHandle()
    setStoredState({ handle: external })
    return external
  }
  const win = createWindow()
  const installed = installGlobals(win)
  let cleaned = false
  const handle: TestDOMHandle = {
    window: win as unknown as Window,
    document: win.document as unknown as Document,
    owned: true,
    cleanup: () => {
      if (cleaned) return
      cleaned = true
      installed.restore()
      if (storedState()?.handle === handle) setStoredState(undefined)
      closeWindow(win)
    },
  }
  setStoredState({ handle })
  return handle
}

/**
 * 创建并安装测试 DOM。幂等：已有安装时复用（传 `{ force: true }` 强制新建）。
 * 返回句柄与 `cleanup`；何时清理由调用方决定（`mount` 的自动安装不需要手动清理，
 * 可用 `cleanupTestDOM()` 统一收尾）。
 */
export function createTestDOM(options: TestDOMOptions = {}): TestDOMHandle {
  return installTestDOM(options)
}

/** 首次 mount / hydrateStrict 时自动调用的无副作用安装入口。 */
export function ensureTestDOM(): TestDOMHandle {
  return installTestDOM()
}

/** 清理当前安装的测试 DOM（若为外部安装则只摘除登记）。幂等。 */
export function cleanupTestDOM(): void {
  storedState()?.handle.cleanup()
}

/** 当前是否已安装测试 DOM（本包或外部安装）。 */
export function isTestDOMInstalled(): boolean {
  return storedState() !== undefined || hasExternalDOM()
}
