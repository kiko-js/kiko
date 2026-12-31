import { DEVTOOLS_NAME, MCP_PATH } from "./types"
import type {
  DevtoolsSnapshot,
  McpDevtools,
  McpHandlerOptions,
  McpRequestHandler,
  McpToolDefinition,
  McpToolName,
} from "./types"
import {
  emptyResponse,
  jsonResponse,
  normalizePathname,
  preflightResponse,
  requestPathname,
} from "./http"
import { normalizeError } from "./sanitize"

/** 支持的 MCP 协议版本（新的在前）；客户端请求其中之一时原样回显。 */
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const
const DEFAULT_PROTOCOL_VERSION = "2025-06-18"

const ALL_TOOL_NAMES: readonly McpToolName[] = [
  "get_routes",
  "get_errors",
  "get_hydration_mismatches",
  "get_ssr_state",
  "get_health",
  "get_component_tree",
  "get_signal_graph",
]

const OPTIONAL_TOOL_STATE_KEYS: Partial<Record<McpToolName, string>> = {
  get_component_tree: "componentTree",
  get_signal_graph: "signalGraph",
}

type JsonRpcId = string | number | null

interface JsonRpcResponse {
  jsonrpc: "2.0"
  id: JsonRpcId
  result?: unknown
  error?: { code: number; message: string }
}

interface ToolSpec {
  name: McpToolName
  description: string
  run(snapshot: DevtoolsSnapshot): unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function hasStateValue(state: Record<string, unknown>, key: string): boolean {
  if (!Object.prototype.hasOwnProperty.call(state, key)) return false
  const value = state[key]
  return value !== undefined && value !== null
}

function negotiateProtocolVersion(requested: unknown): string {
  if (
    typeof requested === "string" &&
    (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
  ) {
    return requested
  }
  return DEFAULT_PROTOCOL_VERSION
}

/** 根据当前 state 构建工具列表：component tree / signal graph 仅在 state 提供时出现。 */
function buildToolSpecs(snapshot: DevtoolsSnapshot): ToolSpec[] {
  const specs: ToolSpec[] = [
    {
      name: "get_routes",
      description:
        "Return the serialized route table (path, id, fullPath, flags, children). Function bodies are never included.",
      run: s => ({ routes: s.routes }),
    },
    {
      name: "get_errors",
      description:
        "Return recently recorded runtime errors (oldest to newest), with timestamp, message, trimmed stack and meta.",
      run: s => ({ errors: s.errors }),
    },
    {
      name: "get_hydration_mismatches",
      description:
        "Return recorded hydration mismatches, with kind, message, path, node position, expected/found values and recovery flags.",
      run: s => ({ mismatches: s.mismatches }),
    },
    {
      name: "get_ssr_state",
      description:
        "Return the SSR snapshot stored under state key 'ssr' (path, status, head, loaderData, ...), or null when unset.",
      run: s => ({ ssr: s.state.ssr ?? null }),
    },
    {
      name: "get_health",
      description:
        "Return devtools health: status (ok|degraded|error), uptime, error/mismatch/route counts and stored state keys.",
      run: s => ({ health: s.health }),
    },
  ]
  if (hasStateValue(snapshot.state, "componentTree")) {
    specs.push({
      name: "get_component_tree",
      description: "Return the component tree snapshot stored under state key 'componentTree'.",
      run: s => ({ componentTree: s.state.componentTree }),
    })
  }
  if (hasStateValue(snapshot.state, "signalGraph")) {
    specs.push({
      name: "get_signal_graph",
      description: "Return the signal graph snapshot stored under state key 'signalGraph'.",
      run: s => ({ signalGraph: s.state.signalGraph }),
    })
  }
  return specs
}

function toToolDefinition(spec: ToolSpec): McpToolDefinition {
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  }
}

function stringifyPayload(payload: unknown): string {
  try {
    return JSON.stringify(payload, null, 2) ?? "null"
  } catch {
    return "null"
  }
}

function toolSuccess(payload: unknown): Record<string, unknown> {
  return {
    content: [{ type: "text", text: stringifyPayload(payload) }],
    structuredContent: payload,
    isError: false,
  }
}

function toolFailure(message: string): Record<string, unknown> {
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  }
}

function errorMessage(error: unknown): string {
  try {
    return normalizeError(error).message
  } catch {
    return "Unknown error"
  }
}

/** 执行一次 tools/call：成功返回 content + structuredContent；失败返回 isError:true。 */
function executeTool(toolName: string, devtools: McpDevtools): Record<string, unknown> {
  if (!(ALL_TOOL_NAMES as readonly string[]).includes(toolName)) {
    return toolFailure(`Unknown tool: ${toolName}`)
  }
  let snapshot: DevtoolsSnapshot
  try {
    snapshot = devtools.snapshot()
  } catch (error) {
    return toolFailure(
      `Tool "${toolName}" failed to read devtools snapshot: ${errorMessage(error)}`,
    )
  }
  const spec = buildToolSpecs(snapshot).find(candidate => candidate.name === toolName)
  if (!spec) {
    const optional = (ALL_TOOL_NAMES as readonly string[]).includes(toolName)
    if (optional) {
      const stateKey = OPTIONAL_TOOL_STATE_KEYS[toolName as McpToolName]
      return toolFailure(
        `Tool "${toolName}" is unavailable: state key "${stateKey ?? "unknown"}" has not been set.`,
      )
    }
    return toolFailure(`Unknown tool: ${toolName}`)
  }
  try {
    return toolSuccess(spec.run(snapshot))
  } catch (error) {
    return toolFailure(`Tool "${toolName}" failed: ${errorMessage(error)}`)
  }
}

function errorResponse(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } }
}

function dispatchRequest(
  message: Record<string, unknown>,
  id: JsonRpcId,
  devtools: McpDevtools,
): JsonRpcResponse {
  try {
    const method = message.method
    const params = message.params
    switch (method) {
      case "initialize": {
        let version = DEFAULT_PROTOCOL_VERSION
        try {
          version = devtools.snapshot().version
        } catch (error) {
          return errorResponse(id, -32603, `Internal error: ${errorMessage(error)}`)
        }
        const requested = isRecord(params) ? params.protocolVersion : undefined
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: negotiateProtocolVersion(requested),
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: DEVTOOLS_NAME, version },
            instructions:
              "kiko devtools exposes read-only introspection for a kiko app: routes, runtime errors, hydration mismatches, SSR state and health. Dev server only; do not expose publicly.",
          },
        }
      }
      case "ping":
        return { jsonrpc: "2.0", id, result: {} }
      case "notifications/initialized":
        return { jsonrpc: "2.0", id, result: {} }
      case "tools/list": {
        if (params !== undefined && params !== null && !isRecord(params)) {
          return errorResponse(
            id,
            -32602,
            "Invalid params: tools/list expects an object or no params",
          )
        }
        let snapshot: DevtoolsSnapshot
        try {
          snapshot = devtools.snapshot()
        } catch (error) {
          return errorResponse(id, -32603, `Internal error: ${errorMessage(error)}`)
        }
        return {
          jsonrpc: "2.0",
          id,
          result: { tools: buildToolSpecs(snapshot).map(toToolDefinition) },
        }
      }
      case "tools/call": {
        if (!isRecord(params)) {
          return errorResponse(id, -32602, "Invalid params: tools/call requires a params object")
        }
        const name = params.name
        if (typeof name !== "string" || name.length === 0) {
          return errorResponse(id, -32602, "Invalid params: tools/call requires a string 'name'")
        }
        const args = params.arguments
        if (args !== undefined && args !== null && !isRecord(args)) {
          return errorResponse(id, -32602, "Invalid params: 'arguments' must be an object")
        }
        return { jsonrpc: "2.0", id, result: executeTool(name, devtools) }
      }
      default:
        return errorResponse(
          id,
          -32601,
          `Method not found: ${typeof method === "string" ? method : String(method)}`,
        )
    }
  } catch (error) {
    return errorResponse(id, -32603, `Internal error: ${errorMessage(error)}`)
  }
}

interface ProcessedMessage {
  response: JsonRpcResponse | null
  invalid: boolean
}

function processMessage(raw: unknown, devtools: McpDevtools): ProcessedMessage {
  if (!isRecord(raw)) {
    return { response: errorResponse(null, -32600, "Invalid Request"), invalid: true }
  }
  if (raw.jsonrpc !== "2.0" || typeof raw.method !== "string" || raw.method.length === 0) {
    const rawId = raw.id
    const id: JsonRpcId =
      typeof rawId === "string" || typeof rawId === "number" || rawId === null ? rawId : null
    return {
      response: errorResponse(
        id,
        -32600,
        "Invalid Request: expected a JSON-RPC 2.0 request with a method",
      ),
      invalid: true,
    }
  }
  if (!Object.prototype.hasOwnProperty.call(raw, "id")) {
    // JSON-RPC notification（如 notifications/initialized）：无响应体。
    return { response: null, invalid: false }
  }
  const rawId = raw.id
  if (typeof rawId !== "string" && typeof rawId !== "number" && rawId !== null) {
    return {
      response: errorResponse(null, -32600, "Invalid Request: id must be a string, number or null"),
      invalid: true,
    }
  }
  return { response: dispatchRequest(raw, rawId, devtools), invalid: false }
}

/** 处理 MCP 端点上的任意 HTTP 方法：OPTIONS 预检 / POST JSON-RPC / 其它 405。 */
export async function handleMcpHttp(devtools: McpDevtools, request: Request): Promise<Response> {
  const method = (request.method || "GET").toUpperCase()
  if (method === "OPTIONS") return preflightResponse("POST, OPTIONS")
  if (method !== "POST") {
    return jsonResponse(
      { error: "method_not_allowed", method, allowed: ["POST", "OPTIONS"] },
      405,
      { allow: "POST, OPTIONS" },
    )
  }
  let text: string
  try {
    text = await request.text()
  } catch {
    return jsonResponse(errorResponse(null, -32700, "Parse error"), 400)
  }
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    return jsonResponse(errorResponse(null, -32700, "Parse error"), 400)
  }
  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return jsonResponse(errorResponse(null, -32600, "Invalid Request: empty batch"), 400)
    }
    const responses: JsonRpcResponse[] = []
    for (const item of payload) {
      const processed = processMessage(item, devtools)
      if (processed.response !== null) responses.push(processed.response)
    }
    if (responses.length === 0) return emptyResponse(202)
    return jsonResponse(responses, 200)
  }
  if (!isRecord(payload)) {
    return jsonResponse(errorResponse(null, -32600, "Invalid Request"), 400)
  }
  const processed = processMessage(payload, devtools)
  if (processed.response === null) return emptyResponse(202)
  return jsonResponse(processed.response, processed.invalid ? 400 : 200)
}

/**
 * 创建一个只处理指定路径（默认 `/__kiko/mcp`）的 MCP Fetch 处理器；
 * 其它路径返回 null，便于独立挂载或链式分发。
 */
export function createMcpHandler(
  devtools: McpDevtools,
  options: McpHandlerOptions = {},
): McpRequestHandler {
  const targetPath = normalizePathname(options.path ?? MCP_PATH)
  return async function handleMcpRequest(request: Request): Promise<Response | null> {
    const pathname = requestPathname(request)
    if (pathname === null || pathname !== targetPath) return null
    return handleMcpHttp(devtools, request)
  }
}
