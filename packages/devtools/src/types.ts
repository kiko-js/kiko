/** 名称：`GET /__kiko/inspect` 的 `name` 与 MCP `serverInfo.name`。 */
export const DEVTOOLS_NAME = "kiko-devtools"

/** `options.version` 未提供时的默认版本号。 */
export const DEVTOOLS_VERSION = "0.1.0"

/** 默认接管的自省 URL 前缀（仅 dev 环境挂载）。 */
export const DEVTOOLS_BASE_PATH = "/__kiko"

/** 默认 MCP JSON-RPC 端点（POST）。 */
export const MCP_PATH = "/__kiko/mcp"

/** 错误端点：GET 列出错误，POST 接收客户端错误上报（JSON body → recordError）。 */
export const ERRORS_PATH = "/__kiko/errors"

/** 水合失配端点：GET 列出失配，POST 接收客户端失配上报（JSON body → recordMismatch）。 */
export const MISMATCHES_PATH = "/__kiko/mismatches"

/** 浏览器 dev overlay 脚本端点（GET，返回可直接内联的 JS 源文本）。 */
export const OVERLAY_SCRIPT_PATH = "/__kiko/overlay.js"

/** 客户端上报请求体最大字节数（默认 64 KiB，超过返回 413）。 */
export const MAX_REPORT_BODY_BYTES = 64 * 1024

/** 默认错误环形缓冲上限。 */
export const DEFAULT_MAX_ERRORS = 50

/** 默认水合失配环形缓冲上限。 */
export const DEFAULT_MAX_MISMATCHES = 50

/**
 * 路由记录的结构化类型（只声明 devtools 序列化所需字段）。
 *
 * 与 `@kikojs/router` 的 `RouteRecord` 结构兼容，但 devtools 不导入 router
 * 运行时，因此可独立在 Node 18+ / Bun 中运行。未列出的字段不会出现在序列化
 * 结果里；函数体（component / loader / action / head / errorComponent /
 * beforeEnter / beforeLeave / redirect）只会被记录为布尔标记。
 */
export interface RouteRecord {
  path: string
  /** 显式路由 id；缺省时由父路径 + 子路径拼出的 fullPath 充当 id。 */
  id?: string
  component?: unknown
  loader?: unknown
  action?: unknown
  head?: unknown
  errorComponent?: unknown
  keepAlive?: unknown
  status?: number
  meta?: unknown
  children?: readonly RouteRecord[]
  beforeEnter?: unknown
  beforeLeave?: unknown
  redirect?: unknown
}

/** 路由来源：数组或每次求值的函数（函数形式可反映 HMR / 动态路由变化）。 */
export type RoutesSource = readonly RouteRecord[] | (() => readonly RouteRecord[])

/** `createDevtools` 的配置项。 */
export interface DevtoolsOptions {
  /** 路由来源；可传数组或函数。缺省为空数组。 */
  routes?: RoutesSource
  /** 错误环形缓冲上限，默认 50；0 表示不保留错误。 */
  maxErrors?: number
  /** 水合失配环形缓冲上限，默认 50；0 表示不保留失配。 */
  maxMismatches?: number
  /** serverInfo / inspect 报告的版本号，默认 `0.1.0`。 */
  version?: string
}

/** 序列化路由上的能力标记（不包含任何函数体）。 */
export interface RouteFlags {
  component: boolean
  loader: boolean
  action: boolean
  head: boolean
  errorComponent: boolean
  keepAlive: boolean
  beforeEnter: boolean
  beforeLeave: boolean
  redirect: boolean
}

/** `getRoutes()` / `GET /__kiko/routes` 返回的单条路由。 */
export interface SerializedRoute {
  id: string
  path: string
  fullPath: string
  status?: number
  meta?: unknown
  flags: RouteFlags
  children: SerializedRoute[]
}

/** 常见错误阶段；允许任意自定义字符串。 */
export type ErrorPhase = "ssr" | "client" | "action" | "loader" | "build" | (string & {})

/** `recordError` 的可选上下文（request / phase / 任意 JSON 安全附加字段）。 */
export interface ErrorMeta {
  request?: string
  phase?: ErrorPhase
  [key: string]: unknown
}

/** 错误环形缓冲中的一条记录（已做 JSON 安全化与堆栈裁剪）。 */
export interface ErrorEntry {
  id: number
  timestamp: string
  name: string
  message: string
  stack?: string
  kind?: string
  request?: string
  phase?: string
  meta?: ErrorMeta
}

/** 水合失配的游标位置（与 `HydrateMismatch.position` 一致）。 */
export interface MismatchPosition {
  index: number
  total: number
}

/** 失配涉及节点的最小快照（DOM 节点不会原样进入 JSON）。 */
export interface MismatchNode {
  nodeName?: string
  tagName?: string
  textContent?: string
}

/** `recordMismatch` 存入环形缓冲的记录。 */
export interface MismatchRecord {
  timestamp: string
  kind?: string
  message?: string
  path?: string
  position?: MismatchPosition | null
  expected?: string
  found?: string
  node?: MismatchNode
  recovered?: boolean
  strict?: boolean
  /** 非结构化输入（无 kind/message 的任意值）保存在这里。 */
  value?: unknown
  [key: string]: unknown
}

/** 健康状态：有错误 → error；仅有失配 → degraded；否则 ok。 */
export type HealthStatus = "ok" | "degraded" | "error"

/** `GET /__kiko/health` / MCP `get_health` 的健康摘要。 */
export interface HealthSnapshot {
  status: HealthStatus
  version: string
  startedAt: string
  uptimeMs: number
  /** 错误环形缓冲中的条目数。 */
  errors: number
  /** 失配环形缓冲中的条目数。 */
  mismatches: number
  /** 当前路由条数（含嵌套子路由）。 */
  routes: number
  /** state.buildErrors 的条目数（数组 / {errors:[]} / number）。 */
  buildErrors: number
  stateKeys: string[]
}

/** 通过 `setState` 写入的自由键值表（约定键：ssr / componentTree / signalGraph / buildErrors）。 */
export type DevtoolsState = Record<string, unknown>

/** `snapshot()` 与 `GET /__kiko/inspect` 的汇总结构。 */
export interface DevtoolsSnapshot {
  name: typeof DEVTOOLS_NAME
  version: string
  health: HealthSnapshot
  routes: SerializedRoute[]
  errors: ErrorEntry[]
  mismatches: MismatchRecord[]
  state: DevtoolsState
}

/** `createDevtools()` 返回的实例（framework-agnostic、纯 Fetch API）。 */
export interface Devtools {
  readonly version: string
  readonly maxErrors: number
  readonly maxMismatches: number
  /** 只接管 /__kiko 与 /__kiko/*；其它请求返回 null，供链式分发。 */
  handle(request: Request): Promise<Response | null>
  recordError(error: unknown, meta?: ErrorMeta): void
  recordMismatch(mismatch: unknown): void
  setState(key: string, value: unknown): void
  getState(): DevtoolsState
  setRoutes(routes: RoutesSource): void
  getRoutes(): SerializedRoute[]
  getErrors(): ErrorEntry[]
  getMismatches(): MismatchRecord[]
  getHealth(): HealthSnapshot
  snapshot(): DevtoolsSnapshot
}

/** `createMcpHandler` / MCP 实现所需的最小数据源；`Devtools` 满足它。 */
export interface McpDevtools {
  snapshot(): DevtoolsSnapshot
}

/** `createMcpHandler` 的可选配置。 */
export interface McpHandlerOptions {
  /** 监听的路径，默认 `/__kiko/mcp`。 */
  path?: string
}

/** 路径匹配的 MCP 处理器；非目标路径返回 null。 */
export type McpRequestHandler = (request: Request) => Promise<Response | null>

/** MCP 暴露的工具名。 */
export type McpToolName =
  | "get_routes"
  | "get_errors"
  | "get_hydration_mismatches"
  | "get_ssr_state"
  | "get_health"
  | "get_component_tree"
  | "get_signal_graph"

/** `tools/list` 中的工具描述。 */
export interface McpToolDefinition {
  name: McpToolName
  description: string
  inputSchema: {
    type: "object"
    properties: Record<string, unknown>
    additionalProperties: boolean
  }
}

/** `createOverlayScript` 的可选配置。 */
export interface OverlayScriptOptions {
  /**
   * devtools 基础前缀（默认 `/__kiko`，可带 origin），或直接给以 `/errors` 结尾的
   * 错误上报地址；失配端点由 `/errors` → `/mismatches` 推导，其它前缀追加
   * `/errors`、`/mismatches`。
   */
  endpoint?: string
}
