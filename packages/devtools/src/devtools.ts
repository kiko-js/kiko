import {
  DEFAULT_MAX_ERRORS,
  DEFAULT_MAX_MISMATCHES,
  DEVTOOLS_BASE_PATH,
  DEVTOOLS_NAME,
  DEVTOOLS_VERSION,
  ERRORS_PATH,
  MCP_PATH,
  MISMATCHES_PATH,
  OVERLAY_SCRIPT_PATH,
} from "./types"
import type {
  Devtools,
  DevtoolsOptions,
  DevtoolsSnapshot,
  DevtoolsState,
  ErrorEntry,
  ErrorMeta,
  HealthSnapshot,
  HealthStatus,
  MismatchRecord,
  RouteRecord,
  RoutesSource,
  SerializedRoute,
} from "./types"
import { handleMcpHttp } from "./mcp"
import {
  isDevtoolsPath,
  javascriptResponse,
  jsonResponse,
  preflightResponse,
  requestPathname,
} from "./http"
import { buildErrorReports, buildMismatchReports, readJsonRequestBody } from "./ingest"
import { createOverlayScript } from "./overlay"
import {
  createErrorEntry,
  normalizeError,
  normalizeMismatch,
  sanitizeRecord,
  setOwn,
} from "./sanitize"
import { serializeRoutes } from "./routes"

const GET_ENDPOINTS: ReadonlySet<string> = new Set([
  `${DEVTOOLS_BASE_PATH}/inspect`,
  `${DEVTOOLS_BASE_PATH}/routes`,
  ERRORS_PATH,
  MISMATCHES_PATH,
  `${DEVTOOLS_BASE_PATH}/state`,
  `${DEVTOOLS_BASE_PATH}/health`,
  OVERLAY_SCRIPT_PATH,
])

const POST_ENDPOINTS: ReadonlySet<string> = new Set([ERRORS_PATH, MISMATCHES_PATH])

function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback
  return Math.max(0, Math.floor(value))
}

function safeNumber(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.floor(value))
  return 0
}

function countBuildErrors(state: DevtoolsState): number {
  let value: unknown
  try {
    value = state.buildErrors
  } catch {
    return 0
  }
  if (Array.isArray(value)) return value.length
  const numeric = safeNumber(value)
  if (numeric > 0) return numeric
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>
    let list: unknown
    try {
      list = record.errors
    } catch {
      return 0
    }
    if (Array.isArray(list)) return list.length
    let count: unknown
    try {
      count = record.count
    } catch {
      count = undefined
    }
    return safeNumber(count)
  }
  return 0
}

function countRoutes(routes: readonly SerializedRoute[]): number {
  let total = 0
  for (const route of routes) {
    total += 1
    if (route.children.length > 0) total += countRoutes(route.children)
  }
  return total
}

function methodNotAllowed(method: string, allowed: readonly string[]): Response {
  return jsonResponse({ error: "method_not_allowed", method, allowed: [...allowed] }, 405, {
    allow: allowed.join(", "),
  })
}

/**
 * 创建 devtools 实例：收集路由、运行时错误、水合失配、自由 state 与健康状态，
 * 并通过纯 Fetch API 暴露 `/__kiko/*` 自省端点与 MCP（JSON-RPC 2.0）。
 *
 * 仅用于开发/测试环境；所有响应带 `access-control-allow-origin: *`。
 */
export function createDevtools(options: DevtoolsOptions = {}): Devtools {
  const opts: DevtoolsOptions = options ?? {}
  const version =
    typeof opts.version === "string" && opts.version.length > 0 ? opts.version : DEVTOOLS_VERSION
  const maxErrors = normalizeLimit(opts.maxErrors, DEFAULT_MAX_ERRORS)
  const maxMismatches = normalizeLimit(opts.maxMismatches, DEFAULT_MAX_MISMATCHES)
  const startedAtMs = Date.now()
  const startedAt = new Date(startedAtMs).toISOString()
  const errors: ErrorEntry[] = []
  const mismatches: MismatchRecord[] = []
  const state: DevtoolsState = {}
  let routesSource: RoutesSource | undefined = opts.routes
  let lastRoutesInput: readonly RouteRecord[] = []
  let errorSequence = 0

  function recordError(error: unknown, meta?: ErrorMeta): void {
    try {
      const id = errorSequence + 1
      const entry = createErrorEntry(error, meta, id)
      errorSequence = id
      if (maxErrors <= 0) return
      errors.push(entry)
      while (errors.length > maxErrors) errors.shift()
    } catch {
      // 诊断收集绝不能影响应用本身的响应。
    }
  }

  function recordMismatch(mismatch: unknown): void {
    try {
      const record = normalizeMismatch(mismatch)
      if (maxMismatches <= 0) return
      mismatches.push(record)
      while (mismatches.length > maxMismatches) mismatches.shift()
    } catch {
      // 同上：失配记录失败不应抛给调用方。
    }
  }

  function setState(key: string, value: unknown): void {
    if (typeof key !== "string" || key.length === 0) return
    setOwn(state, key, value)
  }

  function getState(): DevtoolsState {
    return sanitizeRecord(state) as DevtoolsState
  }

  function setRoutes(routes: RoutesSource): void {
    routesSource = routes
    lastRoutesInput = []
  }

  function resolveRoutes(): SerializedRoute[] {
    try {
      const source = routesSource
      if (source === undefined) return []
      const value = typeof source === "function" ? source() : source
      const list: readonly RouteRecord[] = Array.isArray(value) ? value : []
      lastRoutesInput = list
      return serializeRoutes(list)
    } catch (error) {
      // 路由提供方抛错时保持自省可用：记录错误并回退到最近一次成功的路由表。
      recordError(error, { phase: "devtools" })
      return serializeRoutes(lastRoutesInput)
    }
  }

  function getRoutes(): SerializedRoute[] {
    return resolveRoutes()
  }

  function getErrors(): ErrorEntry[] {
    return errors.slice()
  }

  function getMismatches(): MismatchRecord[] {
    return mismatches.slice()
  }

  function computeHealth(routeCount: number): HealthSnapshot {
    const buildErrors = countBuildErrors(state)
    const status: HealthStatus =
      errors.length > 0 || buildErrors > 0 ? "error" : mismatches.length > 0 ? "degraded" : "ok"
    return {
      status,
      version,
      startedAt,
      uptimeMs: Math.max(0, Date.now() - startedAtMs),
      errors: errors.length,
      mismatches: mismatches.length,
      routes: routeCount,
      buildErrors,
      stateKeys: Object.keys(state).sort(),
    }
  }

  function getHealth(): HealthSnapshot {
    return computeHealth(countRoutes(resolveRoutes()))
  }

  function snapshot(): DevtoolsSnapshot {
    const routes = resolveRoutes()
    const errorsCopy = errors.slice()
    const mismatchesCopy = mismatches.slice()
    const stateCopy = getState()
    const health = computeHealth(countRoutes(routes))
    return {
      name: DEVTOOLS_NAME,
      version,
      health,
      routes,
      errors: errorsCopy,
      mismatches: mismatchesCopy,
      state: stateCopy,
    }
  }

  async function handle(request: Request): Promise<Response | null> {
    const pathname = requestPathname(request)
    if (pathname === null || !isDevtoolsPath(pathname)) return null
    try {
      const method = (request.method || "GET").toUpperCase()
      if (pathname === MCP_PATH) return await handleMcpHttp(devtools, request)
      if (method === "OPTIONS") return preflightResponse()
      if (pathname === DEVTOOLS_BASE_PATH) {
        return jsonResponse({ error: "not_found", path: pathname }, 404)
      }
      const allowGet = GET_ENDPOINTS.has(pathname)
      const allowPost = POST_ENDPOINTS.has(pathname)
      if (!allowGet && !allowPost) {
        return jsonResponse({ error: "not_found", path: pathname }, 404)
      }
      const allowed = [...(allowGet ? ["GET"] : []), ...(allowPost ? ["POST"] : []), "OPTIONS"]
      if (method === "GET") {
        if (!allowGet) return methodNotAllowed(method, allowed)
        switch (pathname) {
          case `${DEVTOOLS_BASE_PATH}/inspect`:
            return jsonResponse(snapshot())
          case `${DEVTOOLS_BASE_PATH}/routes`:
            return jsonResponse({ routes: resolveRoutes() })
          case `${DEVTOOLS_BASE_PATH}/errors`:
            return jsonResponse({ errors: getErrors() })
          case `${DEVTOOLS_BASE_PATH}/mismatches`:
            return jsonResponse({ mismatches: getMismatches() })
          case `${DEVTOOLS_BASE_PATH}/state`:
            return jsonResponse({ state: getState() })
          case `${DEVTOOLS_BASE_PATH}/health`:
            return jsonResponse({ health: getHealth() })
          case `${DEVTOOLS_BASE_PATH}/overlay.js`:
            return javascriptResponse(createOverlayScript())
          default:
            return jsonResponse({ error: "not_found", path: pathname }, 404)
        }
      }
      if (method === "POST") {
        if (!allowPost) return methodNotAllowed(method, allowed)
        const bodyResult = await readJsonRequestBody(request)
        if (!bodyResult.ok) {
          const payload: Record<string, unknown> = {
            error: bodyResult.error,
            message: bodyResult.message,
          }
          if (bodyResult.limit !== undefined) payload.limit = bodyResult.limit
          return jsonResponse(payload, bodyResult.status)
        }
        if (pathname === ERRORS_PATH) {
          const reports = buildErrorReports(bodyResult.value)
          for (const report of reports) recordError(report.error, report.meta)
          return jsonResponse({ ok: true, accepted: reports.length })
        }
        const reports = buildMismatchReports(bodyResult.value)
        for (const report of reports) recordMismatch(report)
        return jsonResponse({ ok: true, accepted: reports.length })
      }
      return methodNotAllowed(method, allowed)
    } catch (error) {
      recordError(error, { phase: "devtools", request: pathname })
      let message = "Internal devtools error"
      try {
        message = normalizeError(error).message
      } catch {
        // 保持兜底消息
      }
      return jsonResponse({ error: "internal_error", message }, 500)
    }
  }

  const devtools: Devtools = {
    version,
    maxErrors,
    maxMismatches,
    handle,
    recordError,
    recordMismatch,
    setState,
    getState,
    setRoutes,
    getRoutes,
    getErrors,
    getMismatches,
    getHealth,
    snapshot,
  }
  return devtools
}
