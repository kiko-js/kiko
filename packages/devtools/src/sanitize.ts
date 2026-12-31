import type { ErrorEntry, ErrorMeta, MismatchNode, MismatchPosition, MismatchRecord } from "./types"

/** 堆栈最多保留的行数（含首行 message）。 */
export const MAX_STACK_LINES = 12

/** 堆栈最大字符数；超过后截断并追加省略号。 */
export const MAX_STACK_CHARS = 2000

/** 任意值序列化时的最大嵌套深度，防止深层/循环对象拖垮端点。 */
const MAX_SANITIZE_DEPTH = 16

/** 节点文本快照的最大字符数。 */
const MAX_NODE_TEXT = 200

/** 未知值兜底描述的最大字符数。 */
const MAX_DESCRIPTION_CHARS = 500

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** 安全写入自有属性（避免 `__proto__` 等键污染原型）。 */
export function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  })
}

function safeGet(target: Record<string, unknown>, key: string): { ok: boolean; value: unknown } {
  try {
    return { ok: true, value: target[key] }
  } catch {
    return { ok: false, value: undefined }
  }
}

/** 读取字符串属性；属性不存在、抛错或非字符串时返回 undefined。 */
export function readString(target: Record<string, unknown>, key: string): string | undefined {
  const read = safeGet(target, key)
  return read.ok && typeof read.value === "string" ? read.value : undefined
}

function readFiniteNumber(target: Record<string, unknown>, key: string): number | undefined {
  const read = safeGet(target, key)
  return read.ok && typeof read.value === "number" && Number.isFinite(read.value)
    ? read.value
    : undefined
}

/** 是否像 DOM 节点（有 nodeName 字符串与 nodeType 数字），避免整棵 DOM 进 JSON。 */
function isNodeLike(value: object): boolean {
  const rec = value as Record<string, unknown>
  const name = safeGet(rec, "nodeName")
  const type = safeGet(rec, "nodeType")
  return name.ok && typeof name.value === "string" && type.ok && typeof type.value === "number"
}

/** 把 DOM 节点（或节点形状对象）压缩为最小快照。 */
export function snapshotNode(node: unknown): MismatchNode | undefined {
  if (!isRecord(node)) return undefined
  const out: MismatchNode = {}
  let has = false
  const nodeName = readString(node, "nodeName")
  if (nodeName !== undefined) {
    out.nodeName = nodeName
    has = true
  }
  const tagName = readString(node, "tagName")
  if (tagName !== undefined) {
    out.tagName = tagName
    has = true
  }
  const textContent = readString(node, "textContent")
  if (textContent !== undefined) {
    out.textContent =
      textContent.length > MAX_NODE_TEXT ? textContent.slice(0, MAX_NODE_TEXT) + "…" : textContent
    has = true
  }
  return has ? out : undefined
}

/** 截断堆栈：最多保留 MAX_STACK_LINES 行，并限制总字符数。 */
export function clipStack(stack: string | undefined): string | undefined {
  if (stack === undefined) return undefined
  const lines = stack.split(/\r?\n/)
  let text: string
  if (lines.length > MAX_STACK_LINES) {
    const extra = lines.length - MAX_STACK_LINES
    const plural = extra === 1 ? "" : "s"
    text = [...lines.slice(0, MAX_STACK_LINES), `... (${extra} more frame${plural})`].join("\n")
  } else {
    text = lines.join("\n")
  }
  if (text.length > MAX_STACK_CHARS) {
    text = text.slice(0, MAX_STACK_CHARS - 1) + "…"
  }
  return text
}

function describeUnknown(value: unknown): string {
  if (typeof value === "string") return value
  if (value === undefined) return "undefined"
  if (value === null) return "null"
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (typeof value === "bigint") return value.toString()
  if (typeof value === "symbol") return value.toString()
  if (typeof value === "function") return "[Function]"
  try {
    const safe = sanitizeValue(value)
    const text = JSON.stringify(safe)
    if (typeof text === "string") {
      return text.length > MAX_DESCRIPTION_CHARS
        ? text.slice(0, MAX_DESCRIPTION_CHARS - 1) + "…"
        : text
    }
  } catch {
    // fall through
  }
  try {
    return Object.prototype.toString.call(value)
  } catch {
    return "[Unserializable]"
  }
}

/**
 * 把任意值转换为 JSON 安全结构：
 * - 函数只留 `[Function]`（绝不带函数体），Symbol 转字符串，BigInt 转字符串；
 * - Error 转 `{ name, message, stack }`，DOM 节点转最小快照；
 * - Map/Set 转数组，Date/RegExp/URL 转字符串；
 * - 循环引用 → `[Circular]`，超过深度 → `[MaxDepth]`，读取抛错 → `[Unreadable]`。
 */
export function sanitizeValue(
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (value === null) return null
  const type = typeof value
  if (type === "string" || type === "boolean") return value
  if (type === "number") return Number.isFinite(value as number) ? value : null
  if (type === "undefined") return undefined
  if (type === "bigint") return (value as bigint).toString()
  if (type === "symbol") return (value as symbol).toString()
  if (type === "function") return "[Function]"
  const object = value as object
  if (depth > MAX_SANITIZE_DEPTH) return "[MaxDepth]"
  if (seen.has(object)) return "[Circular]"
  seen.add(object)
  try {
    if (object instanceof Date) {
      const time = object.getTime()
      return Number.isNaN(time) ? null : object.toISOString()
    }
    if (object instanceof RegExp) return object.toString()
    if (typeof URL !== "undefined" && object instanceof URL) return object.href
    if (object instanceof Error) {
      const info = normalizeError(object)
      const out: Record<string, unknown> = { name: info.name, message: info.message }
      if (info.stack !== undefined) out.stack = info.stack
      return out
    }
    if (isNodeLike(object)) return snapshotNode(object) ?? "[DOM Node]"
    if (object instanceof Map) {
      const entries: unknown[] = []
      for (const [key, entryValue] of object) {
        entries.push([
          sanitizeValue(key, depth + 1, seen),
          sanitizeValue(entryValue, depth + 1, seen),
        ])
      }
      return entries
    }
    if (object instanceof Set) {
      const entries: unknown[] = []
      for (const entryValue of object) {
        entries.push(sanitizeValue(entryValue, depth + 1, seen))
      }
      return entries
    }
    if (Array.isArray(object)) {
      const out: unknown[] = []
      for (let index = 0; index < object.length; index++) {
        let item: unknown
        try {
          item = object[index]
        } catch {
          item = "[Unreadable]"
        }
        out.push(sanitizeValue(item, depth + 1, seen))
      }
      return out
    }
    const out: Record<string, unknown> = {}
    let keys: string[] = []
    try {
      keys = Object.keys(object)
    } catch {
      keys = []
    }
    for (const key of keys) {
      const read = safeGet(object as Record<string, unknown>, key)
      setOwn(out, key, read.ok ? sanitizeValue(read.value, depth + 1, seen) : "[Unreadable]")
    }
    return out
  } catch {
    return "[Unserializable]"
  } finally {
    seen.delete(object)
  }
}

/** 把 `Object` 值安全化为 record；非对象返回空 record。 */
export function sanitizeRecord(value: unknown): Record<string, unknown> {
  const safe = sanitizeValue(value)
  return isRecord(safe) ? safe : {}
}

/** 归一化错误对象：Error、string、`{ message, stack, name?, kind? }` 或任意值。 */
export interface NormalizedError {
  name: string
  message: string
  stack?: string
  kind?: string
}

export function normalizeError(error: unknown): NormalizedError {
  if (error instanceof Error) {
    const out: NormalizedError = {
      name: readString(error as unknown as Record<string, unknown>, "name") || "Error",
      message:
        readString(error as unknown as Record<string, unknown>, "message") ||
        describeUnknown(error),
    }
    const stack = readString(error as unknown as Record<string, unknown>, "stack")
    if (stack !== undefined) {
      const clipped = clipStack(stack)
      if (clipped !== undefined) out.stack = clipped
    }
    const kind = readString(error as unknown as Record<string, unknown>, "kind")
    if (kind !== undefined) out.kind = kind
    return out
  }
  if (typeof error === "string") return { name: "Error", message: error }
  if (isRecord(error)) {
    const name = readString(error, "name") ?? "Error"
    const message = readString(error, "message") ?? describeUnknown(error)
    const out: NormalizedError = { name, message }
    const stack = readString(error, "stack")
    if (stack !== undefined) {
      const clipped = clipStack(stack)
      if (clipped !== undefined) out.stack = clipped
    }
    const kind = readString(error, "kind")
    if (kind !== undefined) out.kind = kind
    return out
  }
  return { name: "Error", message: describeUnknown(error) }
}

/** 清洗 meta：对象保留键（含 request/phase），非对象包装为 `{ value }`。 */
export function sanitizeMeta(meta: unknown): ErrorMeta {
  if (isRecord(meta)) {
    const safe = sanitizeValue(meta)
    if (isRecord(safe)) return safe as ErrorMeta
  }
  return { value: sanitizeValue(meta) }
}

/** 构造错误环形缓冲条目（时间戳、id、裁剪后的堆栈、清洗后的 meta）。 */
export function createErrorEntry(
  error: unknown,
  meta: ErrorMeta | undefined,
  id: number,
): ErrorEntry {
  const info = normalizeError(error)
  const entry: ErrorEntry = {
    id,
    timestamp: new Date().toISOString(),
    name: info.name,
    message: info.message,
  }
  if (info.stack !== undefined) entry.stack = info.stack
  if (info.kind !== undefined) entry.kind = info.kind
  if (meta !== undefined && meta !== null) {
    const safeMeta = sanitizeMeta(meta)
    entry.meta = safeMeta
    const request = safeMeta.request
    if (typeof request === "string") entry.request = request
    const phase = safeMeta.phase
    if (typeof phase === "string") entry.phase = phase
  }
  return entry
}

function readPosition(value: unknown): MismatchPosition | null {
  if (!isRecord(value)) return null
  const index = readFiniteNumber(value, "index")
  const total = readFiniteNumber(value, "total")
  if (index === undefined || total === undefined) return null
  return { index, total }
}

/**
 * 归一化水合失配：接受结构化 `HydrateMismatch` 或任意值。
 * 结构化输入保留 kind/message/path/position/expected/found/recovered/strict，
 * DOM `node` 压缩为最小快照，其余自有键清洗后保留；非结构化值放进 `value`。
 */
export function normalizeMismatch(input: unknown): MismatchRecord {
  const timestamp = new Date().toISOString()
  if (typeof input === "string") return { timestamp, message: input }
  if (isRecord(input)) {
    const hasStructure = typeof input.kind === "string" || typeof input.message === "string"
    if (!hasStructure) return { timestamp, value: sanitizeValue(input) }
    const out: MismatchRecord = { timestamp }
    const kind = readString(input, "kind")
    if (kind !== undefined) out.kind = kind
    const message = readString(input, "message")
    if (message !== undefined) out.message = message
    const path = readString(input, "path")
    if (path !== undefined) out.path = path
    if (Object.prototype.hasOwnProperty.call(input, "position")) {
      out.position = readPosition(input.position)
    }
    const expected = readString(input, "expected")
    if (expected !== undefined) out.expected = expected
    const found = readString(input, "found")
    if (found !== undefined) out.found = found
    if (
      Object.prototype.hasOwnProperty.call(input, "node") &&
      input.node !== undefined &&
      input.node !== null
    ) {
      const node = snapshotNode(input.node)
      if (node !== undefined) out.node = node
      else out.node = sanitizeValue(input.node) as MismatchNode
    }
    const recovered = safeGet(input, "recovered")
    if (recovered.ok && typeof recovered.value === "boolean") out.recovered = recovered.value
    const strict = safeGet(input, "strict")
    if (strict.ok && typeof strict.value === "boolean") out.strict = strict.value
    const known = new Set([
      "kind",
      "message",
      "path",
      "position",
      "expected",
      "found",
      "node",
      "recovered",
      "strict",
    ])
    for (const key of Object.keys(input)) {
      if (known.has(key)) continue
      const read = safeGet(input, key)
      setOwn(out, key, read.ok ? sanitizeValue(read.value) : "[Unreadable]")
    }
    return out
  }
  return { timestamp, value: sanitizeValue(input) }
}
