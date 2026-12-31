/**
 * 信号序列化：服务端渲染时捕获信号状态，嵌入 HTML；客户端水合前恢复，
 * 使客户端信号初始值与服务端快照一致，消除「客户端初始值 == SSR 快照」假设。
 *
 * - 服务端：`startSignalCapture()` → `renderToFragment()` → `serializeSignals()`
 *   在 createSignal 调用顺序中给每个信号分配递增 ID，渲染完后序列化为
 *   `{"v":1,"s":[value0, value1, ...],"k":[key|null,...]?}` envelope（`v` = 格式
 *   版本号；有 keyed 信号时才输出与 `s` 对齐的 `k`），嵌入
 *   `<script type="application/json">`（`signalStateScript()` 一步生成）。
 * - 客户端：`restoreSignals(json)` → `hydrate()` 在组件求值期把
 *   createSignal 的初始值替换为序列化值。未 key 信号按同一顺序消费；带
 *   `createSignal(initial, { key })` 的信号按 key 恢复（可乱序、可在 await
 *   之后迟到恢复）。
 *
 * 前提：服务端与客户端的组件树结构相同；未 key 信号的 createSignal 调用
 * 顺序需一致（水合对齐的固有要求），带 key 的信号不受顺序/async 创建时机
 * 限制。`stopSignalRestore()` 会校验两端数量；恢复消费时比对类型指纹
 * （基础类型用 typeof；对象再加类别——纯对象/数组/Map/Set/Date/类实例），
 * 可报出多数跨型与对象结构漂移。检出边界：typeof 相同的基础类型（两个
 * number、两个 string…）未 key 信号错序在位置化恢复下不可区分，保持静默
 * ——这是位置契约的固有盲区，能挡的是「结构性/类型级」漂移。
 *
 * 限制：
 * - 捕获覆盖 `@kikojs/dom` 与 `@kikojs/signal` 的 `createSignal`（两者共享同一
 *   捕获/恢复窗口：`@kikojs/signal` 通过 `kiko:signal-hooks` 全局钩子接入，
 *   需在渲染前加载 `@kikojs/dom`/其 server 入口）。`computed` 不捕获——客户端
 *   按同一依赖重算（只读派生，无需也不应快照）。模块级 signal 创建于捕获窗口
 *   之外，同样不捕获：请求相关状态不要放模块级（跨请求还会互相污染）；会话/
 *   登录态应在渲染函数内以初值创建。
 * - 恢复窗口是**同步**的（`hydrate()` 单同步栈）。`<Suspend>` 内 async
 *   组件 await 之后创建的**未 key** 信号在窗口关闭后才运行，不会恢复；
 *   带 `key` 的信号会保留迟到恢复表，可在窗口关闭后按 key 恢复（见
 *   `docs/design/signal-restore-async.md`）。
 * - JSON 序列化：默认只做 `JSON.stringify` / `JSON.parse`（或注册 codec 的
 *   encode/decode）往返，零逐值校验、零报错——只承诺 **JSON 语义等价**的数据
 *   （有限数 / string / boolean / null / 纯对象 / 数组），其余类型由 JSON 降级
 *   （Date→string、Map/Set/类实例→纯对象、undefined/NaN→null…）。需要排查类型
 *   降级时让服务端以开发模式运行（`NODE_ENV=development`）：服务端跑无损 gate，
 *   无法完美转换的值记录错误并在 envelope `l` 字段标记；客户端恢复逻辑常驻
 *   （不读环境变量、无独立开关），无条件兑现 `l` 标记并在命中处 throw
 *   （fail-fast）。生产无 `l` 产出 → 客户端自然静默。循环 / bigint / 函数 /
 *   symbol 在 gate 下 throw；纯 JSON 路径下由原生 `JSON.stringify` throw
 *   （bigint/循环）。需要类型保真请用 `SignalStateCodec`，或 `@kikojs/signal`
 *   的 `createStore` / 自序列化。
 * - 序列化输出把 `<` 转义为 `\u003c`（JSON 语义等价）：信号值里含 `</script>`
 *   时直接嵌入 `<script>` 不会破防。
 * - 非并发安全：同进程多次渲染会共享捕获状态（与 hydrate 游标相同的约束）。
 *   重入 `startSignalCapture()` 不重置已捕获信号（避免截断本请求），新会话
 *   必须先 `stopSignalCapture()`。
 */

import { Signal } from "signal-polyfill"

/**
 * 序列化状态槽:模块级兜底;服务端请求作用域(@kikojs/dom/server 的
 * AsyncLocalStorage 装置)按请求注入,并发渲染的捕获互不污染。
 * 客户端恢复路径从不装作用域,恒走兜底槽。
 * @internal 槽位结构仅供 server 侧装置消费
 */
export interface SerializeSlot {
  capturing: boolean
  capturedSignals: Signal.State<unknown>[]
  /** 与 capturedSignals 对齐的 key（null = 未 key） */
  capturedKeys: Array<string | null>
  restoring: boolean
  restoreIndex: number
  restoreValues: unknown[]
  restoreDeficit: number
  /** 当前信封的 key 表（旧载荷无 k 时为 null，退化为纯位置语义） */
  restoreKeys: Array<string | null> | null
  /** 当前信封的 key → 原始 index（仅 keyed 项） */
  restoreKeyIndex: Map<string, number>
  /** 每个原始 index 是否已被消费（keyed 按 key / unkeyed 按位置） */
  restoreConsumed: boolean[]
  /** 已消费的信号数量（数量失配诊断用） */
  restoreConsumedCount: number
  /** 最近一次消费的原始 index（类型指纹诊断定位用；未消费为 -1） */
  restoreLastIndex: number
  /**
   * stopSignalRestore 后保留的 keyed 条目：同步水合窗口关闭后，await 续体里
   * 创建的 keyed 信号仍可按 key 恢复（直到下一次 restoreSignals / 捕获开始）。
   */
  restoreLateKeys: Map<
    string,
    { value: unknown; index: number; lossy: boolean; consumed: boolean }
  > | null
  /** 恢复类型指纹诊断：服务端快照与客户端初始值类型不符的位置数与首例描述 */
  restoreTypeMismatchCount: number
  restoreTypeMismatchSample: string | null
  /** 服务端标记的「无法完美 JSON 化、已降级」的信号位置（恢复时逐位记录） */
  restoreLossy: number[]
}

function emptySerializeSlot(): SerializeSlot {
  return {
    capturing: false,
    capturedSignals: [],
    capturedKeys: [],
    restoring: false,
    restoreIndex: 0,
    restoreValues: [],
    restoreDeficit: 0,
    restoreKeys: null,
    restoreKeyIndex: new Map(),
    restoreConsumed: [],
    restoreConsumedCount: 0,
    restoreLastIndex: -1,
    restoreLateKeys: null,
    restoreTypeMismatchCount: 0,
    restoreTypeMismatchSample: null,
    restoreLossy: [],
  }
}

let fallback: SerializeSlot = emptySerializeSlot()

type SerializeScope = () => SerializeSlot | undefined
let scope: SerializeScope | null = null

/** 注册请求作用域读取器(由 server 侧装置调用) */
export function setSerializeStateScope(read: SerializeScope | null): void {
  scope = read
}

/**
 * 调试开关只存在于**服务端**（由 Node 自身的 `NODE_ENV` 判定），无独立 API。
 * 是否开发模式决定 `serializeSignals()` 是否运行无损 gate 校验并报错：
 * - `NODE_ENV === 'development'`：对每个快照做 JSON 无损判定，无法完美转换的
 *   值 `console.error` 记录并在 envelope `l` 字段标记（客户端据此 fail-fast）。
 * - 其余（production / 未设置 / test…）：零扫描零告警，信号状态仅经
 *   `JSON.stringify` / `JSON.parse`（或注册的 codec）往返，不产出 `l`。
 *
 * 客户端恢复路径**不读环境变量、无自己的开关**——它常驻且纯数据驱动：恢复时
 * 无条件兑现 envelope 携带的 `l` 标记（命中即 throw）。生产不报错的原因不是
 * 客户端忽略，而是生产服务端根本不产出 `l`。开发模式因此只需服务端置
 * `NODE_ENV=development`（前端构建工具/框架的 dev 模式默认即设）。
 */
function isDevMode(): boolean {
  return typeof process !== "undefined" && process.env?.NODE_ENV === "development"
}

/** @internal 供 server 侧装置创建每请求状态 */
export function freshSerializeState(): SerializeSlot {
  return emptySerializeSlot()
}

function slot(): SerializeSlot {
  return clientSlots[clientSlots.length - 1] ?? scope?.() ?? fallback
}

/**
 * 把某个水合根槽位在 stopSignalRestore() 时保留的 keyed 迟到恢复表合并到
 * 兜底槽：hydrate() 的根槽位在同步栈结束后弹出，而 async 续体运行在栈外
 * （slot() 回落到兜底槽），keyed 信号仍需能按 key 迟到恢复。
 */
function mergeLateKeys(target: SerializeSlot, source: SerializeSlot): void {
  if (source === target || source.restoreLateKeys === null) return
  if (target.restoreLateKeys === null) {
    target.restoreLateKeys = new Map(source.restoreLateKeys)
    return
  }
  for (const [key, entry] of source.restoreLateKeys) {
    target.restoreLateKeys.set(key, entry)
  }
}

/** 新水合根开始时清掉上一根已消费的迟到 keyed 条目（保留仍未消费的 async 项）。 */
function pruneConsumedLateKeys(target: SerializeSlot = fallback): void {
  if (target.restoreLateKeys === null) return
  for (const [key, entry] of target.restoreLateKeys) {
    if (entry.consumed) target.restoreLateKeys.delete(key)
  }
  if (target.restoreLateKeys.size === 0) target.restoreLateKeys = null
}

// Hydration roots push their own restore slot while they evaluate (hydrate.ts),
// so nested or sequential roots cannot share/clobber a restore window. The
// stack is synchronous-only (hydrate() is one synchronous stack); SSR keeps
// using the AsyncLocalStorage scope hook above.
const clientSlots: SerializeSlot[] = []

/** @internal 在指定槽位上同步执行（hydrate 用：每个根恢复状态隔离）。 */
export function withSerializeSlot<T>(s: SerializeSlot, fn: () => T): T {
  pruneConsumedLateKeys()
  clientSlots.push(s)
  try {
    return fn()
  } finally {
    clientSlots.pop()
  }
}

// ---------------------------------------------------------------------------
// 信号状态编解码器（依赖注入）
// ---------------------------------------------------------------------------

/**
 * 信号状态编解码器（依赖注入）：类型化数据需要跨 SSR 边界保真时的扩展点。
 *
 * 默认（不注册 codec）只做 JSON 往返，非开发模式零校验——信号值如非 JSON
 * 语义等价会被 JSON 静默降级。开发模式（服务端 `NODE_ENV=development`）下这些
 * 降级会被无损 gate 标记并报错。需要类型保真的用户自行提供一对对称函数：
 * - `encode`（服务端）：把捕获的信号快照转成可完美往返的形式（可带类型 tag，
 *   如 `Date → { $date: iso }`），随后该值即通过无损判定，不再被标记降级；
 * - `decode`（客户端）：把 `JSON.parse` 后的值还原为类型化形式，作为
 *   `createSignal` 的初始值。
 *
 * encode/decode 必须对称，两端共享同一份实现；库对位置数组逐值应用（未处理
 * 的值应原样返回）。注册后所有入口自动生效：服务端 `serializeSignals()` /
 * `signalStateScript()`，客户端 `restoreSignals()` / `hydrate()`。
 */
export interface SignalStateCodec {
  encode?: (value: unknown) => unknown
  decode?: (value: unknown) => unknown
}

let codec: SignalStateCodec | null = null

/**
 * 注册 / 清除信号状态编解码器（依赖注入）。传 `null` 恢复默认 JSON 语义等价
 * 契约。两端（服务端 encode、客户端 decode）各注册所需那一半即可。
 */
export function setSignalStateCodec(c: SignalStateCodec | null): void {
  codec = c
}

// ---------------------------------------------------------------------------
// 公共 API
// ---------------------------------------------------------------------------

/**
 * 开始捕获信号（服务端，渲染前调用）。
 * 重置捕获状态，后续 `createSignal` 调用会被记录。
 */
export function startSignalCapture(): void {
  const s = slot()
  if (s.capturing) {
    // 重入时绝不重置:清空 in-flight 会话已捕获的信号会把本请求的序列化截断,
    // 客户端照顺序恢复时报 phantom 数量错位(比残留告警更糟)。恢复一个新会话
    // 必须先 stopSignalCapture();并发渲染必须 withSSRScope() 各自隔离。
    console.warn(
      "[kiko ssr] startSignalCapture() while a capture is already active in this scope — " +
        "ignored (already-captured signals are kept). Call stopSignalCapture() before " +
        "starting a new session, and wrap concurrent renders in withSSRScope() " +
        "(@kikojs/dom/server) so each request owns its capture state",
    )
    return
  }
  s.capturing = true
  s.capturedSignals.length = 0
  s.capturedKeys.length = 0
  // 新捕获会话开始后，上一次水合留下的迟到 keyed 恢复表失效（避免串会话）。
  s.restoreLateKeys = null
  pruneConsumedLateKeys()
}

/**
 * 停止捕获（服务端，渲染后调用）。
 */
export function stopSignalCapture(): void {
  slot().capturing = false
}

/**
 * 序列化已捕获信号当前值（服务端，渲染后调用）。
 * 输出 `{"v":1,"s":[...],"k":[key|null,...]?}` envelope，数组下标 = 信号创建
 * 顺序 ID，值 = `signal.get()` 的快照；有 keyed 信号时附带与 `s` 对齐的 `k`
 *（未 key 为 null；没有任何 key 时省略 `k` 以保持旧载荷最小）。key 重复会
 * fail-fast throw。输出中的 `<` 转义为 `\u003c`（JSON 语义等价）。
 *
 * 非开发模式只做 `JSON.stringify`（或注册 codec 的 `encode`）往返，零逐值
 * 校验。**开发模式**（服务端 `NODE_ENV=development`）下才对每个快照做无损
 * gate：无法被**完美**转换为 JSON 的值（undefined / NaN / ±Infinity / Date /
 * Map / Set / 类实例 / 嵌套被丢弃的键）`console.error` 记录，并在 envelope 的
 * `l` 字段标记位置，供客户端恢复时定位/throw。循环 / bigint / 函数 / symbol 由
 * `JSON.stringify` 本身 throw（fail-fast，任何模式一致）。
 */
export function serializeSignals(): string {
  const s = slot()
  // 若注册了 codec,先把每个快照 encode 成 JSON 语义等价形式再校验/嵌入。
  const encode = codec?.encode
  const values = s.capturedSignals.map(signal => {
    const v = signal.get()
    return encode ? encode(v) : v
  })
  const keys = s.capturedKeys
  const hasKeyed = keys.some(key => key !== null)
  if (hasKeyed) {
    const seen = new Set<string>()
    for (const key of keys) {
      if (key === null) continue
      if (seen.has(key)) {
        throw new Error(
          `[kiko ssr] duplicate signal key ${JSON.stringify(key)} — signal keys must be unique within a capture`,
        )
      }
      seen.add(key)
    }
  }
  const payload: SerializedSignalState = { v: SIGNAL_STATE_VERSION, s: values }
  if (hasKeyed) payload.k = keys.slice()
  if (isDevMode()) {
    const lossy: number[] = []
    for (let i = 0; i < values.length; i++) {
      if (!isLosslessJson(values[i], new Set(), `signal #${i}`)) lossy.push(i)
    }
    if (lossy.length > 0) {
      payload.l = lossy
      console.error(
        `[kiko ssr] ${lossy.length} captured signal value(s) cannot be perfectly converted to JSON ` +
          `and will hydrate degraded (positions ${lossy.map(i => `#${i} ${describeValue(values[i])}`).join(", ")}). ` +
          `Keep signal state JSON-plain (finite numbers, strings, booleans, null, plain objects, ` +
          `arrays) or register a SignalStateCodec.encode to tag typed values`,
      )
    }
  }
  return JSON.stringify(payload).replace(/</g, "\\u003c")
}

/** 序列化状态 envelope 的形状（`v` = 格式版本号；`s` = 按创建顺序的值快照；
 *  `k` = 与 `s` 对齐的 key 表（未 key 为 null；无 keyed 信号时省略）；
 *  `l` = 无法完美 JSON 化的位置索引，仅在有降级值时存在） */
export interface SerializedSignalState {
  v: 1
  s: unknown[]
  k?: Array<string | null>
  l?: number[]
}

const SIGNAL_STATE_VERSION = 1

/** 值的可读描述（诊断信息用） */
function describeValue(value: unknown): string {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  const type = typeof value
  if (type === "object" || type === "function") {
    const name = (value as object).constructor?.name
    return name && name !== "Object" ? `${name} instance` : type
  }
  return type
}

/**
 * 值能否被**完美**转换为 JSON（宽松模式的判定，替代手写有损类型名单）：
 * JSON 能无损表达的是——有限数 / string / boolean / null / 纯对象（原型为
 * Object.prototype 或 null）/ 数组。其余（undefined、NaN/±Infinity、Date、
 * Map、Set、类实例、RegExp、boxed、typed array、以及纯对象/数组里嵌套的
 * 上述值）都会在嵌入时变形或丢失，返回 false。
 * 循环引用 / bigint / 函数 / symbol 无法表达甚至无法 stringify，直接 throw
 * （fail-fast，与既有语义一致）。
 */
function isLosslessJson(value: unknown, seen: Set<object>, label: string): boolean {
  if (value === undefined) return false
  if (value === null || typeof value === "boolean" || typeof value === "string") return true
  if (typeof value === "number") return Number.isFinite(value)
  if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") {
    throw new Error(
      `[kiko ssr] ${label} holds a non-serializable value (${describeValue(value)}) — ` +
        `hydration would silently corrupt this signal's state; keep captured signal state JSON-safe`,
    )
  }
  const obj = value as object
  if (seen.has(obj)) {
    throw new Error(
      `[kiko ssr] ${label} contains a cyclic reference — it cannot be serialized as JSON; ` +
        `keep captured signal state JSON-safe`,
    )
  }
  seen.add(obj)
  let lossless = true
  if (obj instanceof Date || obj instanceof Map || obj instanceof Set) {
    lossless = false
  } else if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      if (!isLosslessJson(obj[i], seen, `${label}[${i}]`)) lossless = false
    }
  } else {
    const proto = Object.getPrototypeOf(obj)
    // 非纯对象(类实例/RegExp/boxed/typed array…)经 JSON 只剩 own 字段,
    // 原型/方法丢失 → 非完美往返
    if (proto !== Object.prototype && proto !== null) lossless = false
    for (const [k, v] of Object.entries(obj)) {
      if (!isLosslessJson(v, seen, `${label}.${k}`)) lossless = false
    }
  }
  seen.delete(obj)
  return lossless
}

/** 水合状态脚本块的固定 id（`hydrate()` 自动查找）。 */
export const SIGNAL_STATE_SCRIPT_ID = "kiko-state"

/** 把序列化状态包成可直接嵌入页面的水合状态脚本块（`hydrate()` 自动恢复）。 */
export function signalStateScript(): string {
  return `<script id="${SIGNAL_STATE_SCRIPT_ID}" type="application/json">${serializeSignals()}</script>`
}

/**
 * 准备恢复信号（客户端，水合前调用）。
 * 接受 `signalStateScript()` / `serializeSignals()` 产出的 envelope JSON
 * （或已解析的 envelope 对象）。后续 `createSignal` 消费这些值作为初始值
 * 并做类型指纹诊断：带 key 的信号按 key 映射恢复，未 key 信号按位置恢复
 * （跳过 keyed / 已消费槽位）。
 */
export function restoreSignals(state: string | SerializedSignalState): void {
  const s = slot()
  if (s.restoring) {
    console.warn(
      "[kiko hydrate] restoreSignals() called while another restore is still active — " +
        "the previous session was never stopped with stopSignalRestore()",
    )
  }
  let parsed: unknown = state
  if (typeof state === "string") {
    try {
      parsed = JSON.parse(state)
    } catch (e) {
      throw new Error(
        `[kiko hydrate] embedded signal state is not valid JSON (${(e as Error).message})`,
        { cause: e },
      )
    }
  }
  let values: unknown[]
  let keys: Array<string | null> | null = null
  const keyIndex = new Map<string, number>()
  let lossy: number[] = []
  if (typeof parsed === "object" && parsed !== null && "v" in parsed && "s" in parsed) {
    const envelope = parsed as SerializedSignalState
    if (envelope.v !== SIGNAL_STATE_VERSION) {
      throw new Error(
        `[kiko hydrate] unsupported signal state format version ${JSON.stringify(envelope.v)} ` +
          `(expected ${SIGNAL_STATE_VERSION}) — server and client packages are out of sync`,
      )
    }
    if (!Array.isArray(envelope.s)) {
      throw new Error('[kiko hydrate] malformed signal state envelope: "s" must be an array')
    }
    values = envelope.s
    if (envelope.l !== undefined && !Array.isArray(envelope.l)) {
      throw new Error('[kiko hydrate] malformed signal state envelope: "l" must be an array')
    }
    lossy = envelope.l ?? []
    const rawKeys: unknown = (envelope as { k?: unknown }).k
    if (rawKeys !== undefined) {
      if (!Array.isArray(rawKeys)) {
        throw new Error('[kiko hydrate] malformed signal state envelope: "k" must be an array')
      }
      if (rawKeys.length !== values.length) {
        throw new Error(
          '[kiko hydrate] malformed signal state envelope: "k" must align with "s" (same length)',
        )
      }
      const validated: Array<string | null> = []
      for (let i = 0; i < rawKeys.length; i++) {
        const key = rawKeys[i]
        if (key === null) {
          validated.push(null)
          continue
        }
        if (typeof key !== "string") {
          throw new Error(
            '[kiko hydrate] malformed signal state envelope: "k" entries must be strings or null',
          )
        }
        if (keyIndex.has(key)) {
          throw new Error(
            `[kiko hydrate] duplicate signal key ${JSON.stringify(key)} in state envelope — signal keys must be unique`,
          )
        }
        keyIndex.set(key, i)
        validated.push(key)
      }
      keys = validated
    }
  } else {
    throw new Error(
      '[kiko hydrate] unrecognized signal state payload — expected {"v":1,"s":[...]} envelope',
    )
  }
  // 若注册了 codec,把每个解析值 decode 成类型化形式作为 createSignal 初始值。
  // decode 必须与序列化时的 encode 对称(对未处理的普通值原样返回)。
  const decode = codec?.decode
  if (decode && values.length > 0) {
    values = values.map(v => decode(v))
  }
  s.restoreValues = values
  s.restoreKeys = keys
  s.restoreKeyIndex = keyIndex
  s.restoreConsumed = new Array<boolean>(values.length).fill(false)
  s.restoreConsumedCount = 0
  s.restoreLastIndex = -1
  s.restoreLateKeys = null
  // 客户端常驻且纯数据驱动：无条件兑现 envelope 携带的降级位置标记。生产
  // 不报错是因为生产服务端从不产出 `l`；开发模式下服务端产出 `l`，此处
  // 照单消费并在 nextRestoreValue 命中时 throw（fail-fast）。
  s.restoreLossy = lossy
  s.restoreDeficit = 0
  s.restoreIndex = 0
  s.restoreTypeMismatchCount = 0
  s.restoreTypeMismatchSample = null
  s.restoring = true
}

/**
 * 停止恢复（客户端，水合后调用）。
 */
export function stopSignalRestore(): void {
  const s = slot()
  if (s.restoring) {
    let unconsumedUnkeyed = 0
    for (let i = 0; i < s.restoreValues.length; i++) {
      if (s.restoreConsumed[i]) continue
      // 未消费的 keyed 槽位可能是 async 迟到创建：不计入数量失配告警。
      if (s.restoreKeys !== null && s.restoreKeys[i] != null) continue
      unconsumedUnkeyed++
    }
    if (unconsumedUnkeyed > 0 || s.restoreDeficit > 0) {
      const consumed = s.restoreConsumedCount + s.restoreDeficit
      console.error(
        `[kiko hydrate] signal state mismatch: server serialized ${s.restoreValues.length} signals, ` +
          `client created ${consumed} — server and client must render the same component tree in ` +
          `the same order` +
          (s.restoreValues.length > consumed
            ? `; unkeyed signals are restored positionally and cannot be restored if created after ` +
              `an await — give async signals a createSignal(initial, { key }) identity, or keep ` +
              `them outside the async subtree (see docs/design/signal-restore-async.md)`
            : ""),
      )
    }
    if (s.restoreTypeMismatchCount > 0) {
      console.error(
        `[kiko hydrate] signal state type mismatch at ${s.restoreTypeMismatchCount} position(s) ` +
          `(${s.restoreTypeMismatchSample}) — server and client may create signals in a different ` +
          `order; keep createSignal calls symmetric between server and client`,
      )
    }
    // 保留 keyed 条目供同步窗口关闭后的迟到恢复（await 续体里的 keyed 信号）；
    // 已消费的 keyed 也保留 consumed=true 以检测重复消费。
    if (s.restoreKeys !== null) {
      const late = new Map<
        string,
        { value: unknown; index: number; lossy: boolean; consumed: boolean }
      >()
      for (let i = 0; i < s.restoreKeys.length; i++) {
        const key = s.restoreKeys[i]
        if (key == null) continue
        late.set(key, {
          value: s.restoreValues[i],
          index: i,
          lossy: s.restoreLossy.includes(i),
          consumed: s.restoreConsumed[i] === true,
        })
      }
      s.restoreLateKeys = late
      if (s !== fallback) mergeLateKeys(fallback, s)
    } else {
      s.restoreLateKeys = null
    }
    s.restoring = false
  }
  s.restoreValues = []
  s.restoreKeys = null
  s.restoreKeyIndex = new Map()
  s.restoreConsumed = []
  s.restoreIndex = 0
  s.restoreConsumedCount = 0
  s.restoreLastIndex = -1
  s.restoreDeficit = 0
  s.restoreTypeMismatchCount = 0
  s.restoreTypeMismatchSample = null
  s.restoreLossy = []
}

/**
 * 内部：由 `signal.ts` 的 `createSignal` 调用。
 * - 捕获模式：记录信号（及可选 key；key 与 capturedSignals 对齐，未 key 为 null）。
 */
export function trackSignal<T>(sig: Signal.State<T>, key?: string): void {
  if (key !== undefined && typeof key !== "string") {
    throw new TypeError("[kiko] signal key must be a string")
  }
  const s = slot()
  if (!s.capturing) return
  s.capturedSignals.push(sig as Signal.State<unknown>)
  s.capturedKeys.push(key ?? null)
}

/** 在恢复槽位上消费原始 index 对应的值（标记已消费并兑现 lossy gate）。 */
function consumeRestoreAt(s: SerializeSlot, index: number): unknown {
  s.restoreConsumed[index] = true
  s.restoreConsumedCount++
  s.restoreLastIndex = index
  if (s.restoreLossy.includes(index)) {
    // 命中服务端标记的降级位置:客户端常驻逻辑直接 throw(fail-fast)。
    // 生产无 l 标记,此处不命中;开发模式才由服务端产出 l。
    throw new Error(
      `[kiko hydrate] signal #${index} could not be perfectly serialized to JSON on the server and ` +
        `hydrates in degraded form — keep signal state JSON-plain or register a SignalStateCodec`,
    )
  }
  return s.restoreValues[index]
}

/**
 * 恢复模式下的下一个初始值；无更多值时返回 undefined。
 *
 * - 传 `key` 且信封带 `k` 时按 key 取对应原始位置并标记已消费；同一 key 被
 *   消费两次、或 key 不在信封中（deficit）都有明确处理。
 * - 未 key（或旧载荷无 `k`）按位置顺序消费，跳过已消费与 keyed 槽位。
 * - 同步水合窗口关闭后，仍允许 keyed 信号按 key 迟到恢复（await 之后创建）。
 */
export function nextRestoreValue(key?: string): unknown | undefined {
  const s = slot()
  if (s.restoring) {
    if (key !== undefined && s.restoreKeys !== null) {
      const index = s.restoreKeyIndex.get(key)
      if (index === undefined) {
        // 新格式信封里找不到该 key：不偷取其它槽位，按客户端多创建计入 deficit。
        s.restoreDeficit++
        return undefined
      }
      if (s.restoreConsumed[index]) {
        throw new Error(
          `[kiko hydrate] duplicate signal key ${JSON.stringify(key)}: keyed signal restored more than once — signal keys must be unique`,
        )
      }
      return consumeRestoreAt(s, index)
    }
    // 未 key 信号（旧载荷无 k 时 key 被忽略，退化为原位置语义）。
    let i = s.restoreIndex
    while (i < s.restoreValues.length) {
      if (s.restoreConsumed[i]) {
        i++
        continue
      }
      if (s.restoreKeys !== null && s.restoreKeys[i] != null) {
        i++
        continue
      }
      break
    }
    if (i >= s.restoreValues.length) {
      s.restoreIndex = i
      s.restoreDeficit++
      return undefined
    }
    s.restoreIndex = i + 1
    return consumeRestoreAt(s, i)
  }
  // 同步窗口关闭后：仅为 keyed 信号提供迟到恢复（捕获期间的迟到 key 不生效）。
  if (key !== undefined && !s.capturing && s.restoreLateKeys !== null) {
    const entry = s.restoreLateKeys.get(key)
    if (entry === undefined) return undefined
    if (entry.consumed) {
      throw new Error(
        `[kiko hydrate] duplicate signal key ${JSON.stringify(key)}: keyed signal restored more than once — signal keys must be unique`,
      )
    }
    entry.consumed = true
    s.restoreLastIndex = entry.index
    if (entry.lossy) {
      throw new Error(
        `[kiko hydrate] signal #${entry.index} could not be perfectly serialized to JSON on the server and ` +
          `hydrates in degraded form — keep signal state JSON-plain or register a SignalStateCodec`,
      )
    }
    return entry.value
  }
  return undefined
}

/**
 * 对象值在恢复时的粗粒度类别。只区分会实际影响「恢复后可用性」的差异(纯对象 /
 * 数组 / Map / Set / Date / 类实例),不做按 key 的精确比对:客户端 createSignal
 * 的默认值常比服务端运行时值少字段,比对 key 会把这个「恢复的本意」误报成漂移。
 * 服务端快照经 JSON 后只有 plain / array(其余已降级),客户端初始可为任意类别——
 * 类别不同即方法/结构被顶替,值得报出。
 */
function restoreShape(value: object): string {
  if (Array.isArray(value)) return "array"
  if (value instanceof Date) return "date"
  if (value instanceof Map) return "map"
  if (value instanceof Set) return "set"
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null ? "plain" : "class"
}

function recordRestoreTypeMismatch(restored: unknown, initial: unknown): void {
  const s = slot()
  s.restoreTypeMismatchCount++
  const index = s.restoreLastIndex >= 0 ? s.restoreLastIndex : s.restoreIndex
  const sample = `#${index}: serialized ${describeValue(restored)}, client initial ${describeValue(initial)}`
  s.restoreTypeMismatchSample ??= sample
  // 同步窗口关闭后的 keyed 迟到恢复不再有 stopSignalRestore 汇总点，直接报出。
  if (!s.restoring) {
    console.error(
      `[kiko hydrate] signal state type mismatch at ${sample} — server and client may create ` +
        `signals in a different order; keep createSignal calls symmetric between server and client`,
    )
  }
}

/**
 * 内部：由 `signal.ts` 的 `createSignal` 在消费到恢复值时调用。
 * 比对服务端快照与客户端初始值的类型指纹，等量错序的静默换值在此显形
 * （汇总到槽位，`stopSignalRestore()` 统一上报）。null/undefined 跳过——
 * undefined→null 的有损路径已由序列化侧 warn，避免双报。
 *
 * 检出边界：typeof 相同的基础类型(number/string/boolean/bigint)互换在位置化
 * 恢复下不可区分，保持静默；对象在 typeof 之外再按 `restoreShape` 类别比对，
 * 能报出「服务端纯对象顶替客户端类实例(Map/Date/Set/自定义类)」这类方法/结构
 * 丢失。纯对象之间不比对 key(默认值常少于运行值),因此同型纯对象互换仍是
 * 位置契约的固有盲区。
 */
export function noteRestoreType(restored: unknown, initial: unknown): void {
  if (restored == null || initial == null) return
  if (typeof restored !== typeof initial) {
    recordRestoreTypeMismatch(restored, initial)
    return
  }
  if (typeof restored === "object" && restoreShape(restored) !== restoreShape(initial)) {
    recordRestoreTypeMismatch(restored, initial)
  }
}

/** 是否正在捕获。@internal 仅供包内（hydrate / 测试）使用，不属于公共 API */
export function isCapturing(): boolean {
  return slot().capturing
}

/** 是否正在恢复。@internal 仅供包内（hydrate / 测试）使用，不属于公共 API */
export function isRestoring(): boolean {
  return slot().restoring
}
