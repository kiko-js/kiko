import { hydrate } from "@kikojs/dom"
import type {
  HydrateMismatch,
  HydrateOptions,
  HydratePosition,
  Renderable,
  SerializedSignalState,
} from "@kikojs/dom"
import { tick } from "./async"
import { ensureTestDOM } from "./dom"
import type { RenderHTMLResult } from "./ssr"

const HYDRATE_PREFIX = "[kiko hydrate]"

/** `hydrateStrict` 诊断的类别：DOM 失配类别 + 信号恢复/运行时错误类别。 */
export type HydrateStrictMismatchKind =
  | HydrateMismatch["kind"]
  | "signal-count"
  | "signal-type"
  | "signal-lossy"
  | "signal-state"
  | "hydrate"

/** 一条结构化水合诊断。 */
export interface HydrateStrictMismatch {
  kind: HydrateStrictMismatchKind
  /** 来源：DOM `onMismatch` 回调 / `console.error` / `reportError` / 抛出的错误。 */
  source: "dom" | "console" | "reportError" | "throw"
  /** 诊断正文（已去除 `[kiko hydrate]` 前缀）：DOM 失配为原始 message。 */
  message: string
  /** DOM 失配所在采纳路径（外层在前，如 `main>ul`）。 */
  path?: string
  /** DOM 失配的游标位置。 */
  position?: HydratePosition | null
  expected?: string
  found?: string
  node?: Node
  recovered?: boolean
  strict?: boolean
  /** 原始 `HydrateMismatch`（source 为 dom 时存在）。 */
  raw?: HydrateMismatch
  /** 对应抛出的 Error（source 为 throw 或由异常转换时存在）。 */
  error?: Error
}

/** `hydrateStrict` 失败时抛出的错误，携带全部结构化诊断与当时容器 HTML 快照。 */
export class HydrateStrictError extends Error {
  readonly mismatches: HydrateStrictMismatch[]
  readonly html: string

  constructor(mismatches: HydrateStrictMismatch[], html: string) {
    super(
      `[kiko testing] hydrateStrict found ${mismatches.length} hydration mismatch(es):\n` +
        mismatches.map(describeMismatch).join("\n"),
    )
    this.name = "HydrateStrictError"
    this.mismatches = mismatches
    this.html = html
  }
}

function describeMismatch(m: HydrateStrictMismatch): string {
  let line = `- [${m.source}/${m.kind}] ${m.message}`
  if (m.path) line += ` (path: ${m.path})`
  if (m.expected !== undefined) line += ` expected=${JSON.stringify(m.expected)}`
  if (m.found !== undefined) line += ` found=${JSON.stringify(m.found)}`
  if (m.recovered !== undefined) line += ` recovered=${m.recovered}`
  return line
}

/** `hydrateStrict` 选项：在 `HydrateOptions` 基础上增加容器/状态脚本/断言控制。 */
export interface HydrateStrictOptions extends Omit<
  HydrateOptions,
  "strict" | "state" | "onMismatch"
> {
  /** 已有容器（元素或选择器字符串）；不传则自动创建并挂到 document.body。 */
  container?: Element | string
  /** 显式信号状态（JSON 字符串 / envelope 对象 / 状态脚本 HTML），优先于 stateScript。 */
  state?: string | SerializedSignalState
  /** 状态脚本块（`renderHTML` 的 `stateScript`，也接受裸 envelope JSON）。 */
  stateScript?: string
  /** 传给 `hydrate` 的 strict，默认 `true`（首条 DOM 失配即中止并抛错）。 */
  strict?: boolean
  /** 是否由本封装在发现任何诊断时抛 `HydrateStrictError`，默认 `true`。 */
  throwOnMismatch?: boolean
  /** 观察每条结构化诊断（在内部判定抛错之前调用）。 */
  onMismatch?: (mismatch: HydrateStrictMismatch) => void
  /** 传给 `tick()` 的微任务轮数，默认 4。 */
  tickRounds?: number
  /** 自动创建容器的 tag，默认 `div`。 */
  tagName?: string
  /** 自动创建容器时使用的 document；默认测试 DOM 的 document。 */
  document?: Document
}

/** `hydrateStrict` 返回的水合句柄。 */
export interface HydrateStrictResult {
  readonly container: Element
  readonly root: Node | null
  /** 本次水合收集到的全部结构化诊断（成功时为空数组）。 */
  mismatches: HydrateStrictMismatch[]
  /** 当前容器 innerHTML（getter，反映水合后的实时 DOM）。 */
  readonly html: string
  /** 当前容器 textContent。 */
  readonly text: string
  query<T extends Element = Element>(selector: string): T | null
  queryAll<T extends Element = Element>(selector: string): T[]
  /** 卸载水合（停止 watcher/effect 监听）并清空容器；自动容器同时从文档移除。幂等。 */
  dispose(): void
}

function resolveContainer(
  doc: Document,
  container: Element | string | undefined,
  tagName: string,
): { container: Element; owned: boolean } {
  if (container !== undefined) {
    if (typeof container === "string") {
      const found = doc.querySelector(container)
      if (!found) {
        throw new Error(`[kiko testing] hydrateStrict container not found: ${container}`)
      }
      return { container: found, owned: false }
    }
    return { container, owned: false }
  }
  const el = doc.createElement(tagName)
  const parent = doc.body ?? doc.documentElement
  parent.appendChild(el)
  return { container: el, owned: true }
}

function normalizeStatePayload(
  value: string | SerializedSignalState,
  doc: Document,
): string | SerializedSignalState {
  if (typeof value !== "string" || !/^\s*<script\b/i.test(value)) return value
  const host = doc.createElement("div")
  host.innerHTML = value
  const script = host.querySelector("script#kiko-state") ?? host.querySelector("script")
  return script ? (script.textContent ?? "") : value
}

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === "string") return err
  try {
    return String(err)
  } catch {
    return "[unprintable error]"
  }
}

function describeArgs(args: unknown[]): string {
  return args
    .map(arg => {
      if (arg instanceof Error) return arg.message
      if (typeof arg === "string") return arg
      try {
        return String(arg)
      } catch {
        return "[unprintable]"
      }
    })
    .join(" ")
}

function stripPrefix(text: string): string {
  const trimmed = text.trimStart()
  return trimmed.startsWith(HYDRATE_PREFIX) ? trimmed.slice(HYDRATE_PREFIX.length).trim() : trimmed
}

function classifyHydrateMessage(body: string): HydrateStrictMismatchKind {
  if (body.startsWith("signal state type mismatch")) return "signal-type"
  if (body.startsWith("signal state mismatch")) return "signal-count"
  if (body.includes("could not be perfectly serialized")) return "signal-lossy"
  if (
    body.startsWith("embedded signal state") ||
    body.startsWith("unsupported signal state format") ||
    body.startsWith("malformed signal state envelope") ||
    body.startsWith("unrecognized signal state payload")
  ) {
    return "signal-state"
  }
  return "hydrate"
}

/**
 * 严格水合：把 SSR HTML 放进容器、执行 `hydrate(..., { strict: true })`，并
 * 收集 `onMismatch` 与 `console.error` / `reportError` 中的 `[kiko hydrate]`
 * 诊断（含信号数量 / 类型 / 顺序失配）。默认任何诊断都会抛
 * `HydrateStrictError`（含结构化 `mismatches` 与 `html`）。
 *
 * 支持直接传 `renderHTML` 的结果对象，自动复用其 `html` 与 `stateScript`；
 * 也支持 `hydrateStrict(html, App, { stateScript })` 或把状态脚本拼进 html
 * （`hydrate` 会自动查找 `#kiko-state`）。
 *
 * 同步 `hydrate` 结束后会 `await tick()` 让 `onMount`、Suspend 迟到内容与
 * 延迟 watcher 的失配也进入捕获窗口；因此返回 Promise，失败路径会先清理
 * 容器再抛错。
 */
export async function hydrateStrict(
  html: string | RenderHTMLResult,
  renderable: Renderable | (() => Renderable),
  options: HydrateStrictOptions = {},
): Promise<HydrateStrictResult> {
  const dom = ensureTestDOM()
  const doc = options.document ?? dom.document
  const { container, owned } = resolveContainer(doc, options.container, options.tagName ?? "div")
  const source = typeof html === "string" ? { html, stateScript: "" } : html
  let payload: string | SerializedSignalState | undefined
  if (options.state !== undefined) payload = options.state
  else if (options.stateScript !== undefined && options.stateScript !== "") {
    payload = options.stateScript
  } else if (source.stateScript !== "") {
    payload = source.stateScript
  }
  if (payload !== undefined) payload = normalizeStatePayload(payload, doc)
  container.innerHTML = source.html

  const mismatches: HydrateStrictMismatch[] = []
  const userOnMismatch = options.onMismatch
  const alreadyReported = (full: string): boolean =>
    mismatches.some(
      entry =>
        entry.source === "dom" &&
        (full === `${HYDRATE_PREFIX} ${entry.message}` ||
          full.startsWith(`${HYDRATE_PREFIX} ${entry.message}`)),
    )

  const recordMessage = (
    full: string,
    sourceKind: "console" | "reportError" | "throw",
    error?: Error,
  ): boolean => {
    if (!full.includes(HYDRATE_PREFIX)) return false
    if (alreadyReported(full)) return true
    const body = stripPrefix(full)
    const entry: HydrateStrictMismatch = {
      kind: classifyHydrateMessage(body),
      source: sourceKind,
      message: body,
    }
    if (error) entry.error = error
    mismatches.push(entry)
    return true
  }

  const onDomMismatch = (mismatch: HydrateMismatch): void => {
    const entry: HydrateStrictMismatch = {
      kind: mismatch.kind,
      source: "dom",
      message: mismatch.message,
      path: mismatch.path,
      position: mismatch.position,
      expected: mismatch.expected,
      found: mismatch.found,
      node: mismatch.node,
      recovered: mismatch.recovered,
      strict: mismatch.strict,
      raw: mismatch,
    }
    mismatches.push(entry)
    userOnMismatch?.(entry)
  }

  const {
    container: _container,
    document: _document,
    state: _state,
    stateScript: _stateScript,
    strict: strictOption,
    throwOnMismatch: throwOnMismatchOption,
    onMismatch: _userOnMismatch,
    tickRounds: tickRoundsOption,
    tagName: _tagName,
    ...hydrateRest
  } = options
  const strict = strictOption ?? true
  const throwOnMismatch = throwOnMismatchOption ?? true
  const hydrateOptions: HydrateOptions = {
    ...hydrateRest,
    strict,
    onMismatch: onDomMismatch,
    ...(payload !== undefined ? { state: payload } : {}),
  }

  // 捕获窗口覆盖 hydrate 同步求值与随后的 tick（onMount / Suspend 迟到内容 /
  // 信号恢复汇总在 stopSignalRestore 中才 console.error）。
  const originalConsoleError = console.error
  const globalRecord = globalThis as unknown as { reportError?: (err: unknown) => void }
  const hadReportError = "reportError" in globalThis
  const originalReportError = globalRecord.reportError
  const captureConsole = (...args: unknown[]): void => {
    const full = describeArgs(args)
    if (recordMessage(full, "console")) return
    originalConsoleError.apply(console, args)
  }
  const captureReportError = (err: unknown): void => {
    const full = messageOf(err)
    if (recordMessage(full, "reportError", err instanceof Error ? err : undefined)) return
    if (typeof originalReportError === "function") originalReportError.call(globalThis, err)
    else originalConsoleError.apply(console, [err])
  }
  const restoreConsole = (): void => {
    console.error = originalConsoleError
    if (hadReportError) globalRecord.reportError = originalReportError
    else delete globalRecord.reportError
  }
  console.error = captureConsole as typeof console.error
  globalRecord.reportError = captureReportError

  let disposeHydrate: (() => void) | undefined
  let appError: unknown
  try {
    try {
      disposeHydrate = hydrate(renderable, container, hydrateOptions)
    } catch (err) {
      const full = messageOf(err)
      const isHydrateError = recordMessage(full, "throw", err instanceof Error ? err : undefined)
      if (!isHydrateError) appError = err
    }
    if (appError === undefined) await tick(tickRoundsOption ?? 4)
  } finally {
    restoreConsole()
  }

  const snapshot = container.innerHTML

  let disposed = false
  const release = (): void => {
    if (disposed) return
    disposed = true
    try {
      disposeHydrate?.()
    } catch {
      // 卸载异常不遮蔽诊断结果
    }
    try {
      container.innerHTML = ""
    } catch {
      // 容器已从文档移除
    }
    if (owned && container.parentNode) container.remove()
  }

  if (appError !== undefined) {
    release()
    throw appError
  }
  if (mismatches.length > 0 && throwOnMismatch) {
    release()
    throw new HydrateStrictError(mismatches, snapshot)
  }

  function query<T extends Element = Element>(selector: string): T | null {
    return container.querySelector<T>(selector)
  }
  function queryAll<T extends Element = Element>(selector: string): T[] {
    return Array.from(container.querySelectorAll<T>(selector))
  }

  return {
    container,
    get root(): Node | null {
      return container.firstChild
    },
    mismatches,
    get html(): string {
      return container.innerHTML
    },
    get text(): string {
      return container.textContent ?? ""
    },
    query,
    queryAll,
    dispose: release,
  }
}
