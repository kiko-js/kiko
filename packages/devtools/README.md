# @kikojs/devtools

`@kikojs/devtools` 是 kiko 的开发期自省层：收集路由、运行时错误、水合失配、自由 state 与健康状态，通过纯 Fetch API 暴露 `/__kiko/*` JSON 端点与一个 MCP（JSON-RPC 2.0）端点，供 dev server、浏览器调试脚本、CLI 与 AI agent 读取。

- **运行时零框架依赖**：只使用全局 `Request` / `Response` / `URL` / `Headers` 与 JSON，不导入 `@kikojs/dom`、`@kikojs/router`、`@kikojs/signal`；可在 Bun 与 Node 18+ 运行，也可嵌入任何 Fetch handler。
- **只用于开发/测试**：不是生产中间件。默认对 `/__kiko/*` 返回宽松 CORS（`access-control-allow-origin: *`）且无鉴权，请务必阅读文末的安全提醒。
- **浏览器端诊断闭环**：`POST /__kiko/errors` / `POST /__kiko/mismatches` 接收客户端上报，`createOverlayScript()` 生成可内联的 dev overlay 脚本（`window` error / `unhandledrejection` 自动上报 + 固定浮层），也可用 `GET /__kiko/overlay.js`。

## 安装

```bash
bun add -D @kikojs/devtools
# 或
npm install -D @kikojs/devtools
```

## 快速开始

```ts
import { createDevtools } from "@kikojs/devtools"
import { routes } from "./src/routes"

const devtools = createDevtools({
  // 函数形式每次读取时求值，可反映 HMR / 动态路由变化
  routes: () => routes,
  version: "0.1.0",
})

// Bun.serve（或任意 Fetch handler）
Bun.serve({
  port: 3000,
  async fetch(request) {
    const inspected = await devtools.handle(request)
    if (inspected) return inspected // 仅 /__kiko 与 /__kiko/* 被接管
    return app.fetch(request) // 其余请求原样交还应用
  },
})
```

`handle(request)` 只处理 pathname 为 `/__kiko` 或 `/__kiko/*` 的请求，其余（包括 `/__kiko-other` 这类近似前缀）返回 `null`，不会抛错、不会消费应用响应；未知端点返回 404，方法不符返回 405。Node 18+ 下把请求转成 Fetch `Request`、返回 `Response` 的任意适配层都可以同样链式调用。

应用侧接线示例：

```ts
// loader / action / SSR / client 错误
devtools.recordError(error, { request: url, path: route.path, phase: "loader" })

// SSR 成功后写入快照（不含 html，避免大对象）
devtools.setState("ssr", { path, status, title, head, loaderData, notFound })

// 水合失配（结构化 HydrateMismatch 或任意值）
hydrate(App, root, {
  onMismatch: mismatch => devtools.recordMismatch(mismatch),
})
```

## 选项与返回值

### `createDevtools(options?)`

| 选项            | 类型                                     | 默认      | 说明                                                                         |
| --------------- | ---------------------------------------- | --------- | ---------------------------------------------------------------------------- |
| `routes`        | `RouteRecord[] \| (() => RouteRecord[])` | `[]`      | 路由来源；函数每次读取时重新求值，抛错时记录错误并回退到最近一次成功的路由表 |
| `maxErrors`     | `number`                                 | `50`      | 错误环形缓冲上限；`0` 表示不保留错误                                         |
| `maxMismatches` | `number`                                 | `50`      | 水合失配环形缓冲上限；`0` 表示不保留失配                                     |
| `version`       | `string`                                 | `"0.1.0"` | `inspect` 与 MCP `serverInfo.version` 报告的版本号                           |

`RouteRecord` 是 devtools 本地的结构化类型（`path`、`id?`、`component?`、`loader?`、`action?`、`head?`、`errorComponent?`、`keepAlive?`、`status?`、`meta?`、`children?`、`beforeEnter?`、`beforeLeave?`、`redirect?`），与 `@kikojs/router` 的 `RouteRecord` 结构兼容，但不导入其运行时。

返回对象：

| 成员                                      | 签名                                                            | 说明                                   |
| ----------------------------------------- | --------------------------------------------------------------- | -------------------------------------- |
| `handle`                                  | `(request: Request) => Promise<Response \| null>`               | 处理 `/__kiko/*`；其它请求返回 `null`  |
| `recordError`                             | `(error: unknown, meta?: ErrorMeta) => void`                    | 记录一条错误（环形缓冲，永不抛错）     |
| `recordMismatch`                          | `(mismatch: unknown) => void`                                   | 记录一条水合失配（环形缓冲，永不抛错） |
| `setState` / `getState`                   | `(key: string, value: unknown) => void` / `() => DevtoolsState` | 写入 / 读取 JSON 安全化的 state 快照   |
| `setRoutes` / `getRoutes`                 | `(routes: RoutesSource) => void` / `() => SerializedRoute[]`    | 覆盖 / 读取序列化路由表                |
| `getErrors` / `getMismatches`             | `() => ErrorEntry[]` / `() => MismatchRecord[]`                 | 当前环形缓冲副本（旧 → 新）            |
| `getHealth`                               | `() => HealthSnapshot`                                          | 健康摘要                               |
| `snapshot`                                | `() => DevtoolsSnapshot`                                        | `inspect` 返回的完整汇总               |
| `version` / `maxErrors` / `maxMismatches` | 只读属性                                                        | 生效的配置值                           |

### `createMcpHandler(devtools, options?)`

可选辅助：返回一个只处理指定路径（默认 `/__kiko/mcp`）的 Fetch 处理器，其它路径返回 `null`。适合把 MCP 单独挂到自定义路径或与其他处理器组合。

```ts
import { createDevtools, createMcpHandler } from "@kikojs/devtools"

const devtools = createDevtools({ routes: () => routes })
const mcp = createMcpHandler(devtools, { path: "/__kiko/mcp" })
```

### `createOverlayScript(options?)`

返回可直接内联进 dev HTML `<script>...</script>` 的浏览器脚本文本（不含 `<script>` 标签本身；输出中不会出现 `</script`，`endpoint` 里的 `<` 会转义，避免截断内联脚本）。

```ts
import { createOverlayScript } from "@kikojs/devtools"

// 内联注入（dev HTML，例如放在 </body> 前）
const scriptTag = `<script>${createOverlayScript()}</script>`
// 或外部脚本（默认同源 /__kiko 端点）
// <script src="/__kiko/overlay.js" defer></script>
```

| 选项       | 类型     | 默认        | 说明                                                                                                                                                    |
| ---------- | -------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `endpoint` | `string` | `"/__kiko"` | devtools 基础前缀（可带 origin），或直接给以 `/errors` 结尾的上报地址；失配地址由 `/errors` → `/mismatches` 推导，其它前缀追加 `/errors`、`/mismatches` |

脚本行为、暴露的全局函数与注入方式见下文「客户端上报与 dev overlay」。

## HTTP 端点

所有 `/__kiko/*` JSON 响应都带：

- `content-type: application/json; charset=utf-8`
- `cache-control: no-store`
- `access-control-allow-origin: *`（本地开发用；见安全提醒）

| 方法      | 路径                 | 响应（200）                                                    |
| --------- | -------------------- | -------------------------------------------------------------- |
| `GET`     | `/__kiko/inspect`    | `{ name, version, health, routes, errors, mismatches, state }` |
| `GET`     | `/__kiko/routes`     | `{ routes }`                                                   |
| `GET`     | `/__kiko/errors`     | `{ errors }`                                                   |
| `GET`     | `/__kiko/mismatches` | `{ mismatches }`                                               |
| `GET`     | `/__kiko/state`      | `{ state }`                                                    |
| `GET`     | `/__kiko/health`     | `{ health }`                                                   |
| `GET`     | `/__kiko/overlay.js` | JS 源文本（`text/javascript; charset=utf-8`，可内联/外链）     |
| `POST`    | `/__kiko/mcp`        | JSON-RPC 2.0 响应（见 MCP 章节）                               |
| `POST`    | `/__kiko/errors`     | `{ ok: true, accepted }`（JSON body → `recordError`）          |
| `POST`    | `/__kiko/mismatches` | `{ ok: true, accepted }`（JSON body → `recordMismatch`）       |
| `OPTIONS` | 任意 `/__kiko/*`     | 204，带 CORS 允许方法与允许头；MCP 路径为 `POST, OPTIONS`      |

`inspect` 的顶层键固定为 `name`、`version`、`health`、`routes`、`errors`、`mismatches`、`state`。错误与失配端点、`inspect` 与 MCP 工具返回同一份数据。

状态码：

- 未知端点（含裸 `/__kiko`）→ `404 { error: "not_found", path }`；
- 仅支持 `GET` 的端点（inspect / routes / state / health / overlay.js）收到其它方法 → `405 { error: "method_not_allowed", method, allowed: ["GET", "OPTIONS"] }`，并带 `allow: GET, OPTIONS`；
- `errors` / `mismatches` 支持 `GET` 与 `POST`，其它方法 → `405 { error: "method_not_allowed", method, allowed: ["GET", "POST", "OPTIONS"] }`，并带 `allow: GET, POST, OPTIONS`；
- 客户端上报请求体为空或非法 JSON → `400 { error: "invalid_json", message }`；超过 64 KiB → `413 { error: "payload_too_large", limit }`；
- MCP 路径收到非 `POST`/`OPTIONS` 方法 → `405 { error: "method_not_allowed", method, allowed: ["POST", "OPTIONS"] }`，并带 `allow: POST, OPTIONS`；
- MCP 请求体不是合法 JSON → `400` + JSON-RPC `-32700`；非法 JSON-RPC 请求 → `400` + `-32600`；
- 端点内部意外错误 → `500 { error: "internal_error", message }`，不影响应用本身；路由来源抛错不会让端点失败（会记录一条 `phase: "devtools"` 错误并回退）。

## 路由序列化

`getRoutes()` / `GET /__kiko/routes` 只输出结构，不包含任何函数体：

```ts
interface SerializedRoute {
  id: string // 显式 route.id，否则为 fullPath
  path: string // 原始 path（子路由可能是相对路径）
  fullPath: string // 相对路径按父级拼接并归一化；"*" 保持 "*" 或 "/父/*"
  status?: number
  meta?: unknown // 清洗后的 JSON 安全值；函数 → "[Function]"
  flags: {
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
  children: SerializedRoute[]
}
```

- `fullPath` 拼接：相对子路径接在父路径后并折叠重复/末尾斜杠；以 `/` 开头的子路径视为绝对路径；`*` 作为 catch-all 保留。
- 缺少字符串 `path` 的非对象条目会被跳过。
- `routes` 为函数时每次 `getRoutes()` / 端点 / 工具调用都会重新求值；求值抛错时记录错误（`phase: "devtools"`）并用最近一次成功结果兜底，保证自省端点仍可用。

## 错误收集

`recordError(error: unknown, meta?: { request?: string; phase?: "ssr" | "client" | "action" | "loader" | "build" | string; [key: string]: unknown })`：

- 接受 `Error`、字符串、`{ message, stack?, name?, kind? }` 以及任意其它值（对象/数字/Symbol/重复引用/循环引用等）；
- 每条记录包含 `id`（递增序号）、`timestamp`（ISO 字符串）、`name`、`message`、`stack?`、`kind?`、`meta?`，并把 `meta.request` / `meta.phase` 提升到条目顶层；
- 堆栈自动裁剪：最多保留 12 行（含首行），总长不超过 2000 字符；超出时追加 `... (N more frames)` 或 `…`；
- `meta` 与任意值经过 JSON 安全化：函数只留 `"[Function]"`（绝不输出函数体），循环引用 → `"[Circular]"`，超过深度 → `"[MaxDepth]"`，读取抛错 → `"[Unreadable]"`，DOM 节点只保留 `{ nodeName, tagName?, textContent? }`（文本最多 200 字符），Map/Set 转数组，BigInt/Symbol 转字符串；
- 环形缓冲默认上限 50（`maxErrors`），超出时丢弃最旧条目；`recordError` 永不抛错。

```ts
interface ErrorEntry {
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
```

## 水合失配

`recordMismatch(mismatch: unknown)` 接受结构化的 `HydrateMismatch`（`packages/dom` 的 `onMismatch` 回调参数）或任意值：

- 结构化输入（对象含字符串 `kind` 或 `message`）保留 `kind`、`message`、`path`、`position`（`{ index, total } | null`）、`expected`、`found`、`recovered`、`strict` 以及任意附加字段；`node`（DOM 节点）压缩为 `{ nodeName?, tagName?, textContent? }`（文本最多 200 字符）；
- 字符串输入记为 `{ timestamp, message }`；其它非结构化值（对象/数组/数字/null/undefined）记为 `{ timestamp, value }`；
- 每条记录带 `timestamp`（ISO）；环形缓冲默认上限 50（`maxMismatches`），超出时丢弃最旧条目；清洗规则同错误 meta；永不抛错。

## State 与健康

`setState(key, value)` 写入自由键值表；`getState()` / `GET /__kiko/state` / `inspect.state` 返回清洗后的 JSON 安全副本（函数不泄漏、循环引用安全）。约定键：

| state 键        | 写入方    | 读取处                                                                                           |
| --------------- | --------- | ------------------------------------------------------------------------------------------------ |
| `ssr`           | app / CLI | `GET /__kiko/state`、MCP `get_ssr_state`（返回 `{ ssr }`，未设置时 `{ ssr: null }`）             |
| `componentTree` | app / CLI | MCP `get_component_tree`（`{ componentTree }`；非 null 时才在 `tools/list` 出现）                |
| `signalGraph`   | app / CLI | MCP `get_signal_graph`（`{ signalGraph }`；非 null 时才在 `tools/list` 出现）                    |
| `buildErrors`   | app / CLI | 数组（或 `{ errors, count }` / number）；非空使 health 变为 `error`，并计入 `health.buildErrors` |

任意其它键也会出现在 `/__kiko/state`、`inspect.state` 与 `health.stateKeys`（排序后）中。

健康摘要（`GET /__kiko/health` → `{ health }`；MCP `get_health` 同）：

```ts
interface HealthSnapshot {
  status: "ok" | "degraded" | "error"
  version: string
  startedAt: string
  uptimeMs: number
  errors: number // 环形缓冲中的条数
  mismatches: number // 环形缓冲中的条数
  routes: number // 路由总数（含嵌套子路由）
  buildErrors: number // state.buildErrors 条目数
  stateKeys: string[]
}
```

- 有错误（`errors > 0`）或 `buildErrors > 0` → `"error"`；
- 没有错误但有水合失配（`mismatches > 0`）→ `"degraded"`；
- 否则 → `"ok"`。

## 客户端上报与 dev overlay

### `POST /__kiko/errors`

接收浏览器/客户端错误的 JSON 请求体并交给 `recordError`（环形上限、堆栈裁剪、meta 清洗与 `GET /__kiko/errors` / `inspect` / MCP 完全一致）。`content-type` 建议 `application/json`，但服务端只按 JSON 解析。

支持的 body 形状：

- **单个错误对象**：`{ name?, message, stack?, kind?, phase?, request?, source?, lineno?, colno?, meta?, ... }`。`name/message/stack/kind` 作为错误字段；`phase` / `request` 提升到条目顶层（缺省 `phase` 为 `"client"`）；其余字段（`source`、`lineno`、`colno` 等）与 `meta` 合并进 `meta`。
- **信封**：`{ error: { name?, message, stack?, kind? } | string, meta?, request?, phase?, kind?, ... }`；顶层 `kind` 会补到缺少 `kind` 的错误上。
- **字符串 / 任意 JSON 值**：`"oops"`、`42`、`null` 等同样会记录（默认 `phase: "client"`）。
- **数组批量**：`[ { ... }, { ... } ]` 按项处理；空数组返回 `{ ok: true, accepted: 0 }`。

成功响应 `200 { ok: true, accepted: <n> }`；`accepted` 为本次接收的条目数（是否进入缓冲仍受 `maxErrors` 限制）。失败：空 body/非法 JSON → `400 { error: "invalid_json", message }`；超过 64 KiB（`MAX_REPORT_BODY_BYTES`，流式计数） → `413 { error: "payload_too_large", limit }`。

### `POST /__kiko/mismatches`

接收水合失配 JSON 并交给 `recordMismatch`：body 可以是结构化 `HydrateMismatch` 对象（`kind` / `message` / `path` / `position` / `expected` / `found` / `node` / `recovered` / `strict` / 附加字段）、字符串、任意 JSON 值或数组批量。成功同样返回 `200 { ok: true, accepted: <n> }`；错误/限长规则同上。

```bash
# 客户端上报示例（overlay 脚本内部即使用同样的请求）
curl -s http://localhost:3000/__kiko/errors \
  -H 'content-type: application/json' \
  -d '{"name":"TypeError","message":"boom","stack":"TypeError: boom","phase":"client","request":"/page"}'
```

### 注入 overlay 脚本

`kiko dev` 的 dev server 已自动采用下面的内联方式注入 `createOverlayScript({ endpoint: "/__kiko" })`（复用页面已有的 CSP nonce），无需手动接线；自己搭 dev server 时按以下方式之一接入。

三种方式任选其一（仅在 dev HTML 注入）：

1. **内联脚本**：由 app/CLI 生成 dev HTML 时插入 `<script>${createOverlayScript()}</script>`（通常放在 `</body>` 前；`createOverlayScript` 从 `@kikojs/devtools` 导入）。
2. **外部脚本**：`<script src="/__kiko/overlay.js" defer></script>`（`GET /__kiko/overlay.js` 返回同一份脚本，默认同源 `/__kiko` 端点）。适合不希望在 HTML 中内联大段脚本的场景。
3. **自定义地址**：devtools 挂在其它前缀或代理/跨源地址时，用内联方式并传 `endpoint`，例如 `createOverlayScript({ endpoint: "https://dev.example/__kiko" })` 或 `createOverlayScript({ endpoint: "/custom/errors" })`。

脚本加载后：

- 自动监听 `window` 的 `error` 与 `unhandledrejection`：
  - `error` → POST 到 errors 端点，`kind: "window-error"`，`meta: { source: "<filename>:<line>:<col>", filename, lineno, colno }`，`request` 为 `location.href`；
  - `unhandledrejection` → POST 到 errors 端点，`kind: "unhandledrejection"`，`meta.source: "unhandledrejection"`；
- 暴露全局函数（app 可直接调用）：

  ```ts
  window.__kikoReportError(error, meta?)
  // error: Error | string | { name?, message?, stack?, kind? }（也接受任意值）
  // meta: { phase?, request?, source?, ... }（可选；request 缺省用 location.href，phase 缺省 "client"）
  // 同时 POST 到 errors 端点并显示在浮层

  window.__kikoReportMismatch(mismatch)
  // mismatch: HydrateMismatch | string | 任意值；DOM node 压缩为 { nodeName, tagName?, textContent? }
  // POST 到 mismatches 端点并显示在浮层
  ```

  典型接线：`hydrate(App, root, { onMismatch: mismatch => window.__kikoReportMismatch?.(mismatch) })`；客户端错误可调用 `window.__kikoReportError(error, { phase: "client", request: location.href })`。即使客户端上报失败（网络错误），函数也会静默忽略，不影响原错误。

- 渲染固定浮层（右下角、`position:fixed`、`z-index` 最高层）：通常显示类型徽标、source、message 与 stack；失配额外显示 path / expected / found / recovered / position。最多展示最近 6 条记录；所有文本通过 `textContent` 写入，不把错误消息当 HTML 解析。
- 可关闭：右上角 `×` 按钮移除浮层，并抑制本次页面生命周期内后续弹出（仍继续向服务端上报）；也可调用 `window.__kikoDevtoolsOverlay.close()`。关闭后新加载页面会恢复。
- 重复注入同一页面时脚本通过 `window.__kikoDevtoolsOverlayInstalled` 去重（只安装一次、不重复注册监听）。
- 调试辅助：`window.__kikoDevtoolsOverlay = { errorsEndpoint, mismatchesEndpoint, close }`。
- 上报使用 `fetch(..., { keepalive: true })`，body 为 JSON；页面卸载前的错误也尽量发出。

显示截断：message 1000 字符、stack 6000 字符、source 300 字符、detail 500 字符；服务端仍会再次裁剪 stack（12 行 / 2000 字符）并按 `maxErrors` / `maxMismatches` 环形缓存。

## MCP

`POST /__kiko/mcp` 实现 MCP Streamable HTTP 的基本形态：无状态、每个请求独立处理、响应为 `application/json`（不提供 SSE 流；`GET` 返回 405）。语义上兼容 JSON-RPC 2.0 的单请求与批量数组。

### `.mcp.json` 配置示例

```json
{
  "mcpServers": {
    "kiko": {
      "type": "http",
      "url": "http://localhost:3000/__kiko/mcp"
    }
  }
}
```

`.mcp.json` 的 `type` 说明：

- `"http"` 表示 **Streamable HTTP** 传输（直接向 URL `POST` JSON-RPC），本包支持的就是这一种；
- 不是 `"stdio"`：本包不启动独立进程，也没有 stdio 桥接；客户端只支持 `stdio` 时需要额外的 stdio → HTTP 代理；
- 不是旧的 `"sse"`：本端点不提供 SSE 流（`GET /__kiko/mcp` 返回 405），也不使用旧版 `/sse` + `/messages` 双端点协议；
- 部分客户端（如 Cursor 等）省略 `type`、只写 `url` 时按 HTTP 处理；不同客户端的文件键名可能是 `mcpServers` 或 `servers`，请按所用客户端调整；端口按实际 dev server 地址修改（`kiko dev` 的监听端口）。

### 协议方法

- `initialize`：返回 `protocolVersion`、`serverInfo: { name: "kiko-devtools", version }`、`capabilities: { tools: { listChanged: false } }` 与简短 `instructions`。支持协议版本 `2025-06-18`、`2025-03-26`、`2024-11-05`：请求其中之一则原样回显，未提供或不支持时回退到最新支持的 `2025-06-18`。
- `notifications/initialized`（以及任意无 `id` 的通知）：`202`，空响应体；批量中全部为通知时同样返回 `202`。
- `ping`：返回 `{}`。
- `tools/list`：返回 `{ tools: [...] }`，工具无参数（`inputSchema: { type: "object", properties: {}, additionalProperties: false }`）。
- `tools/call`：`params: { name, arguments? }`。成功返回 `{ content: [{ type: "text", text: <pretty JSON> }], structuredContent: <同 payload>, isError: false }`；失败返回 `{ content: [{ type: "text", text }], isError: true }`（`structuredContent` 缺省）。

JSON-RPC 错误码：`-32700` 解析错误（HTTP 400）、`-32600` 非法请求（单请求 HTTP 400；批量中作为对应项错误返回，HTTP 200）、`-32601` 未知 method、`-32602` 非法 params（如 `tools/call` 缺 `name` 或 `arguments` 非对象）、`-32603` 内部错误。未知工具与不可用的可选工具走 `result.isError: true`，不抛 JSON-RPC 错误。

### 工具列表

| 工具                       | 出现条件                      | `structuredContent` | 说明                                |
| -------------------------- | ----------------------------- | ------------------- | ----------------------------------- |
| `get_routes`               | 始终                          | `{ routes }`        | 序列化路由表（同 `/__kiko/routes`） |
| `get_errors`               | 始终                          | `{ errors }`        | 错误环形缓冲（旧 → 新）             |
| `get_hydration_mismatches` | 始终                          | `{ mismatches }`    | 水合失配环形缓冲（旧 → 新）         |
| `get_ssr_state`            | 始终                          | `{ ssr }`           | `state.ssr`，未设置时为 `null`      |
| `get_health`               | 始终                          | `{ health }`        | 健康摘要                            |
| `get_component_tree`       | `state.componentTree` 非 null | `{ componentTree }` | 组件树快照                          |
| `get_signal_graph`         | `state.signalGraph` 非 null   | `{ signalGraph }`   | 信号图快照                          |

`tools/list` 在每次调用时按当前 state 动态计算；state 变化后无需重新握手（`listChanged: false`，不推送列表变更通知）。若在可选工具出现前直接 `tools/call` 调用它，会返回 `isError: true` 并说明缺少哪个 state 键。

```bash
# 直接调用工具（无需先 initialize，服务端无状态）
curl -s http://localhost:3000/__kiko/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_health"}}'
```

## 安全提醒

- **仅 dev 启用，切勿暴露公网**：只在本地开发/测试服务器挂载；生产构建、生产服务与共享/公网环境不要接入。若必须远程访问，请放在带认证的反向代理/隧道后面并限制来源。
- 所有响应带 `access-control-allow-origin: *`（本地调试方便），且没有任何鉴权；任意网页/脚本都能读取路由、错误堆栈、meta、SSR state、loaderData、组件/信号快照，并可通过路由函数触发应用代码求值。
- `POST /__kiko/errors`、`POST /__kiko/mismatches` 同样无鉴权且允许跨域：任意来源页面都能向 devtools 注入/污染错误与失配记录（影响 `health`）；仅本地 dev 使用。
- overlay 脚本会读取并上报页面 `window` 错误、未处理 rejection 以及应用传入的错误/失配（可能含用户数据、堆栈与 URL）：不要在生产页面注入，不要向公网暴露；浮层关闭只抑制显示，不会停止上报。
- 自省数据可能包含敏感信息（用户数据、内部路径、环境信息等）：不要向 `state` / `meta` 写入密钥或 token；对外分享日志前先脱敏。
- 建议只在 `127.0.0.1` 监听 dev server，或用 Host/Origin 校验把 `/__kiko/*` 限定在本地请求；MCP 工具虽为只读，但 `state` 内容由应用负责，请勿写入不可信/未清洗的大对象。

## 开发与测试

```bash
bun run --cwd packages/devtools build
bun test --isolate packages/devtools/test
./node_modules/.bin/tsc --noEmit -p packages/devtools/tsconfig.json
```

测试使用标准 `Request` / `Response` 覆盖各端点、路由序列化、错误/失配环形上限与堆栈裁剪、`__proto__` 键防护、健康状态转换、MCP 握手/工具列表/工具调用/未知工具与未知方法/非法 JSON/批量/CORS 与 OPTIONS、`createMcpHandler` 路径匹配；客户端上报覆盖 `POST /__kiko/errors` / `/mismatches`（对象、信封、字符串、批量、环形上限、非法 JSON、空 body、64 KiB 限长、405/OPTIONS/CORS、inspect/MCP 闭环）；overlay 覆盖脚本文本断言、端点解析与转义、`GET /__kiko/overlay.js`，以及用伪 DOM/fetch 实际执行脚本验证 window error/unhandledrejection 上报、浮层展示、条目上限与关闭行为。
