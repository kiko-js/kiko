import { MAX_REPORT_BODY_BYTES } from "./types"
import type { ErrorMeta } from "./types"
import { setOwn } from "./sanitize"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function utf8Length(value: string): number {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(value).length
  return value.length
}

function tooLarge(maxBytes: number): {
  ok: false
  status: number
  error: string
  message: string
  limit: number
} {
  return {
    ok: false,
    status: 413,
    error: "payload_too_large",
    message: `Request body exceeds ${maxBytes} bytes`,
    limit: maxBytes,
  }
}

export type ReportBodyResult =
  | { ok: true; value: unknown }
  | { ok: false; status: number; error: string; message: string; limit?: number }

/**
 * 读取并解析客户端上报的 JSON 请求体：
 * - 超过 `maxBytes`（默认 64 KiB）→ 413 `payload_too_large`（流式计数，不无界读取）；
 * - 空 body 或非法 JSON → 400 `invalid_json`；读取失败 → 400 `invalid_body`。
 */
export async function readJsonRequestBody(
  request: Request,
  maxBytes: number = MAX_REPORT_BODY_BYTES,
): Promise<ReportBodyResult> {
  const declared = request.headers.get("content-length")
  if (declared !== null) {
    const length = Number(declared)
    if (Number.isFinite(length) && length > maxBytes) return tooLarge(maxBytes)
  }
  let text: string
  const body = request.body
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const step = await reader.read()
        if (step.done) break
        const chunk = step.value
        if (!chunk) continue
        total += chunk.byteLength
        if (total > maxBytes) {
          try {
            await reader.cancel()
          } catch {
            // ignore cancel failure
          }
          return tooLarge(maxBytes)
        }
        chunks.push(chunk)
      }
    } catch {
      return {
        ok: false,
        status: 400,
        error: "invalid_body",
        message: "Could not read request body",
      }
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    text = new TextDecoder().decode(merged)
  } else {
    try {
      text = await request.text()
    } catch {
      return {
        ok: false,
        status: 400,
        error: "invalid_body",
        message: "Could not read request body",
      }
    }
    if (utf8Length(text) > maxBytes) return tooLarge(maxBytes)
  }
  if (text.trim().length === 0) {
    return {
      ok: false,
      status: 400,
      error: "invalid_json",
      message: "Request body is empty; expected JSON",
    }
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    return {
      ok: false,
      status: 400,
      error: "invalid_json",
      message: "Request body is not valid JSON",
    }
  }
}

/** 一条可交给 `recordError` 的上报。 */
export interface ErrorReportInput {
  error: unknown
  meta: ErrorMeta
}

function copyMeta(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  excluded: ReadonlySet<string>,
): void {
  for (const key of Object.keys(source)) {
    if (excluded.has(key)) continue
    setOwn(target, key, source[key])
  }
}

function toErrorReport(item: unknown): ErrorReportInput {
  if (!isRecord(item)) {
    return { error: item, meta: { phase: "client" } }
  }
  const hasEnvelope =
    Object.prototype.hasOwnProperty.call(item, "error") &&
    (isRecord(item.error) || typeof item.error === "string")
  const source: unknown = hasEnvelope ? item.error : item
  const meta: ErrorMeta = {}
  if (isRecord(item.meta)) copyMeta(meta, item.meta, new Set())
  const excluded = hasEnvelope
    ? new Set(["error", "meta", "request", "phase"])
    : new Set(["name", "message", "stack", "kind", "meta", "request", "phase"])
  copyMeta(meta, item, excluded)
  if (typeof item.request === "string") setOwn(meta, "request", item.request)
  if (typeof item.phase === "string") setOwn(meta, "phase", item.phase)
  if (typeof meta.phase !== "string") setOwn(meta, "phase", "client")

  let errorInput: unknown = source
  if (hasEnvelope) {
    const kind = typeof item.kind === "string" ? item.kind : undefined
    if (kind !== undefined) {
      if (isRecord(source)) {
        if (typeof source.kind !== "string") errorInput = { ...source, kind }
      } else if (typeof source === "string") {
        errorInput = { message: source, kind }
      }
    }
  }
  return { error: errorInput, meta }
}

/**
 * 归一化错误上报 body：支持单个对象、`{ error, meta, request?, phase?, kind? }` 信封、
 * 字符串/任意 JSON 值，以及数组批量（数组按项处理）。默认 `phase: "client"`。
 */
export function buildErrorReports(body: unknown): ErrorReportInput[] {
  const items = Array.isArray(body) ? body : [body]
  return items.map(item => toErrorReport(item))
}

/** 归一化失配上报 body：数组按批量，其余值直接交给 `recordMismatch`。 */
export function buildMismatchReports(body: unknown): unknown[] {
  return Array.isArray(body) ? body : [body]
}
