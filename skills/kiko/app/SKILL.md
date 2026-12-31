---
name: kiko/app
description: >-
  kiko 全栈应用工具链：@kikojs/app（createRequestHandler 的 SSR/路由数据/head/状态码/
  安全头/错误页，prerender / generateStatic 与路径映射）、@kikojs/cli（kiko dev / build /
  start / generate / preview / check 与项目约定 src/app.tsx + src/client.tsx +
  kiko.config.ts）、create-kiko 模板、@kikojs/devtools（/__kiko/* 自省端点、overlay 与
  MCP Streamable HTTP）、devtools 安全边界与开发期能力。含常见坑与命令清单。
type: sub-skill
library: kiko
requires:
  - kiko
  - kiko/ssr
  - kiko/router
---

# 全栈应用与工具链（@kikojs/app + @kikojs/cli + create-kiko + @kikojs/devtools）

kiko 全栈应用 = `@kikojs/router`（路由 / loader / action / head / 错误态）+ `@kikojs/app`
（请求级 SSR / SSG）+ `@kikojs/cli`（`kiko` 命令）+ `@kikojs/devtools`（开发期自省与 MCP）。
静态检查见 `kiko/check`，无头测试见 `kiko/testing`，组件级 HMR 见 `kiko/hmr`。

## 项目约定（CLI 与 app 的共同契约）

```
src/app.tsx      必须导出 routes 与 render(router)；可选 document(ctx) / getStaticPaths() / title / lang
src/client.tsx   水合入口：createRouter({ mode: "path", routes }) + hydrate(() => render(router), root, { onMismatch })
src/style.css    可选；可用 `import css from "./style.css" with { type: "text" }` 内联进 document
kiko.config.ts   可选：{ appEntry, clientEntry, devOutDir, clientOutDir, staticOutDir, port, host }
```

- `src/app.tsx` 的 `routes` 是 `RouteRecord[]`（含 `loader` / `action` / `head` / `errorComponent` / 404 catch-all）；`render(router)` 返回完整 JSX 树（`<Router router={router}><Layout /></Router>`）。
- `src/client.tsx` 用同一份 `routes` / `render` 创建客户端 router 并 `hydrate`；`createRouter` 自动采纳 `#kiko-router-data`，首屏不重复执行 loader；`hydrate` 自动恢复 `#kiko-state`。
- 把 `onMismatch` 转发到 `window.__kikoReportMismatch?.(mismatch)`：dev 下 overlay 会把失配 POST 到 `/__kiko/mismatches`；生产无该全局函数，为空操作。
- CLI 可直接导入 `src/app.tsx`（Bun 运行时）并在 `kiko dev` 中通过代际查询参数让项目内嵌套服务端模块重新求值。

## @kikojs/app

### createRequestHandler

```ts
import * as app from "./src/app"
import { createRequestHandler } from "@kikojs/app"

const handler = createRequestHandler({
  ...app,
  dev: import.meta.env.DEV,
  clientEntry: "/assets/client-ABC.js", // 默认 "/client.js"；false / "" 不注入
  security: {
    nonce: () => crypto.randomUUID().replace(/-/g, ""),
    csp: n => `script-src 'nonce-${n}'`,
  },
  cacheControl: "public, max-age=60", // 生产默认 no-store；dev 恒 no-store
  onError: (error, ctx) => console.error("[ssr]", ctx.path, ctx.phase, error),
})
// handler: (request: Request) => Promise<Response>
```

- 只处理 **GET / HEAD** 页面 SSR；其它方法返回 `405` + `Allow: GET, HEAD`。页面渲染、错误页、安全头、状态与路由脚本全在这里；`/client.js`、静态资源与 `/__kiko/*` 由 CLI / 部署层拦截。
- 每请求：`createMemoryHistory(pathname + search)` → `createRouter({ routes, history })` → `await router.ready` → `withSSRRouter(router, () => renderToPage(() => render(router)))`；路由记录按请求克隆并包装 loader，不修改原对象。
- 主要选项：`routes`（必需）、`render`（必需）、`document(ctx)`、`clientEntry`、`title`、`lang`（默认 `en`）、`dev`、`devtools`、`onError(error, ctx)`、`notFound(ctx)`、`errorPage(ctx)`、`getStaticPaths()`、`headers`、`cacheControl`、`security` / `nonce`、`origin`（prerender 默认 `http://localhost`）。
- 响应语义：守卫 / loader 重定向 → `302 + Location`（`router.ready` 落定 `fullPath` 与请求不同）；未匹配 / `notFound()` → 404（有 `path: "*"` catch-all 时走完整 app 树并返回 404，可水合；否则用 `notFound(ctx)` / 内置 404 页）；loader / 守卫 / 渲染 / 自定义文档抛错 → 500（`dev: true` 展示错误与堆栈）；`notFound` / `errorPage` 返回 Renderable 走 SSR，不包裹 `render(router)`。
- 默认 HTML：`#root` SSR、`#kiko-state`、`#kiko-router-data`、`clientEntry` module script；`document(ctx)` 可自定义整页；`ctx = { html, head, stateScript, routerScript, status, title, nonce, clientEntry, request, url, path, router, dev }`（`head` 可能已含 `<title>`；`stateScript` / `routerScript` 已按 nonce 处理）。
- 请求级 `globalThis.reportError` 调度器：请求内 router/dom 上报的错误（loader/守卫/redirect 抛错 → 500；函数 `head` / ErrorBoundary 上报 → 不改变响应状态）进入 `onError` / `devtools`，不会让 Bun 进程当成未捕获异常退出。
- `devtools` 是结构类型 `{ recordError(error, meta?); recordMismatch?(m); setState?(key, value) }`；app 在 loader / SSR / document / 非致命上报时写 error，页面响应时 `setState("ssr", { path, status, title, head, loaderData, notFound, error? | redirect? })`（不写 `html`）。
- 安全：`security !== false` 默认 `x-content-type-options: nosniff`、`x-frame-options: SAMEORIGIN`、`referrer-policy: strict-origin-when-cross-origin`；`security.csp` / `nonce` 覆盖全部内联脚本与 client module script；用户 `headers` 最后应用（可覆盖）；`dev: true` 会泄漏错误堆栈，仅用于开发。

### SSG：prerender / generateStatic

```ts
import { prerender, generateStatic } from "@kikojs/app"
import * as app from "./src/app"

const pages = await prerender({ ...app, clientEntry: "/assets/client-ABC.js" }, undefined, {
  outDir: "dist/static",
  origin: "https://example.com",
})
// pages: Array<{ path: string; html: string; status: number }>
```

- `generateStatic` 是 `prerender` 的别名；`opts`：`outDir`（存在即默认写盘）、`origin`、`getStaticPaths`（覆盖 app 导出的）、`write`（默认 `Boolean(outDir)`；`write: true` 无 `outDir` 抛 `TypeError`）、`onPage(page, file | null)`。
- 路径选择：显式 `paths` → 只渲染这些路径（规范化前导 `/`、去重、不调用 `getStaticPaths`）；否则静态路由自动枚举 ∪ `getStaticPaths()`（静态在前、额外在后、去重）。自动枚举跳过含 `:param`（含可选）或 `*` 的路由与带 `redirect` 的路由。
- 文件映射 `pageToFilePath`：`/` → `index.html`；`/about`、`/about/` → `about/index.html`；`/a/b` → `a/b/index.html`；`/sitemap.xml`、`/about.html` → 原样文件名；query/hash 忽略；只写 2xx，404/3xx 出现在返回值并触发 `onPage(page, null)` 但不落盘；拒绝 `..` / 反斜杠等不安全路径。
- 每个页面由同一个 request handler 生成（包含 `#kiko-state`、`#kiko-router-data`、`clientEntry`、nonce、headers），客户端 `hydrate` + `createRouter` 可直接采纳、不重复执行初始 loader。
- 其它导出：`staticPathsOf(routes)`、`writePrerenderPages(pages, outDir)` 与 `Kiko*` 类型。

## @kikojs/cli（`kiko`）

`bun add -D @kikojs/cli`，在 `package.json` scripts 中：`"dev": "kiko dev"`、`"build": "kiko build"`、`"start": "kiko start"`、`"generate": "kiko build && kiko generate"`、`"preview": "kiko preview"`、`"check": "kiko check"`。

| 命令                                                      | 行为                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kiko dev [root] [--port] [--host] [--out] [--no-reload]` | 开发服务器：Bun.build 客户端到 `.kiko/dev`（固定 `client.js` + chunk hash）→ `Bun.serve`；`/__kiko/hmr` SSE 整页 reload 优先，其余 `/__kiko/*` 交 devtools；注入 overlay + `window.__kikoReportMismatch`；服务端 `src/app.tsx` 代际缓存击穿重载；构建失败保留旧 bundle 并写 devtools。**整页 reload，不是组件级 HMR。** |
| `kiko build [root] [--out]`                               | 生产客户端构建到 `dist/client`：hash 入口 `client-<hash>.js`、chunk、external sourcemap、`manifest.json`；另写 `dist/server/manifest.json`；先写 `<out>.tmp` 再替换。                                                                                                                                                   |
| `kiko start [root] [--port] [--host] [--devtools]`        | 生产 SSR + `dist/client` 静态资源；需先 `kiko build`；带 hash 入口/chunk/asset `immutable`；`/__kiko/*` 默认 404，`--devtools` 或 `KIKO_DEVTOOLS=1` 才暴露。                                                                                                                                                            |
| `kiko generate [root] [--out]`                            | 调 `@kikojs/app` `prerender`：静态路由 ∪ `getStaticPaths()` → `dist/static`（目录式，仅 2xx），入口取 `dist/client/manifest.json`（缺失时提示先 build）。                                                                                                                                                               |
| `kiko preview [root] [--port] [--host] [--dir]`           | 静态服务 `dist/static`（缺失资源回退 `dist/client`）或 `--dir`；目录索引回退；拒绝路径穿越；`no-cache`。                                                                                                                                                                                                                |
| `kiko check [paths...] [--root] [--json] [--all]`         | 委托 `@kikojs/check`，透传输出与退出码。                                                                                                                                                                                                                                                                                |

- 端口/主机优先级：`--port` / `--host` > `PORT` / `HOST` > `kiko.config.ts` > 默认 `3000` / `localhost`；`--port 0` 随机端口。
- 退出码：`0` 成功；`1` 构建/运行/校验失败；`2` 用法错误（未知命令/选项、非法端口、缺失参数、check 根/路径不存在）。错误统一 `kiko: <message>` 到 stderr，`KIKO_DEBUG=1` 打印 stack。
- `kiko dev` 注入的 overlay 使用 `createOverlayScript({ endpoint: "/__kiko" })`（复用页面 nonce），监听 `window` error / `unhandledrejection`；`window.__kikoReportError` / `__kikoReportMismatch` 可手动上报。
- 编程 API：`runCli(argv, options?)`（返回退出码，不调用 `process.exit`；`options` 可注入 `cwd / env / stdout / stderr / signal`）、`parseCli`、`helpText`、`CliError`、`UsageError` 与 `runDev / runBuild / runStart / runGenerate / runPreview / runCheck`。

## create-kiko

```bash
bun create kiko my-app                 # 等价 create-kiko my-app，默认 ssr 模板
bun create kiko my-app --template spa  # 单页模板（信号 + 路由水合，无 loader/action）
bun create kiko existing-dir --force   # 非空目录：只覆盖模板文件，保留其它文件
```

- 模板：`ssr`（首页 loader、`/notes` loader + 表单 action + redirect、`/notes/:id` + `notFound()`、`*` 404、`document(ctx)` 内联 CSS、`client.tsx` 水合 + mismatch 上报）与 `spa`（`/`、`/about`、`*` 404，signal / computed 状态）。
- 生成文件：`.gitignore`、`README.md`、`package.json`（依赖 @kikojs/app/cli/dom/router/signal + signal-polyfill，语义化版本不写 `workspace:*`）、`tsconfig.json`、`src/{app.tsx,client.tsx,style.css,style.d.ts}`。
- 非空目录默认拒绝（退出 1）并提示 `--force`；`--force` 只写/覆盖模板文件；目标为文件报 `target exists and is not a directory`。
- 编程 API：`scaffoldProject(options)`（返回 `{ dir, relativeDir, template, files }`；非空且未 force 抛 `ScaffoldError`，`code: "TARGET_NOT_EMPTY" | "NOT_A_DIRECTORY" | "INVALID_TEMPLATE" | "TEMPLATE_MISSING" | "WRITE_FAILED"`）、`runCli`、`TEMPLATES`、`DEFAULT_TEMPLATE`、`DEFAULT_DIR`、`isTemplateName`、`resolveTemplatesDir`、`packageNameFor`。

## @kikojs/devtools（仅开发 / 测试）

```ts
import { createDevtools } from "@kikojs/devtools"
const devtools = createDevtools({ routes: () => routes, version: "0.1.0" })
// Bun.serve / Fetch handler: const res = await devtools.handle(request); if (res) return res
```

- `handle(request)` 只处理 `/__kiko` 与 `/__kiko/*`（近似前缀返回 `null`）；未知端点 404、方法不符 405、非法 JSON 400、>64 KiB 413。所有 JSON 响应带 `no-store` 与 `access-control-allow-origin: *`。
- 端点：`GET /__kiko/inspect`（`{ name, version, health, routes, errors, mismatches, state }`）、`/routes`、`/errors`、`/mismatches`、`/state`、`/health`、`/overlay.js`；`POST /__kiko/errors`、`/__kiko/mismatches`（接受对象 / 信封 / 字符串 / 数组批量，返回 `{ ok: true, accepted }`）、`POST /__kiko/mcp`；`OPTIONS` 204。
- MCP：无状态 JSON-RPC 2.0（单请求 / 批量）；`initialize` 支持 `2025-06-18` / `2025-03-26` / `2024-11-05`，`notifications/initialized` → 202，`ping` → `{}`，`tools/list` / `tools/call`。工具：`get_routes`、`get_errors`、`get_hydration_mismatches`、`get_ssr_state`、`get_health`，以及 state 非 null 时出现的 `get_component_tree`（`state.componentTree`）与 `get_signal_graph`（`state.signalGraph`）。
- `.mcp.json` 示例：`{ "mcpServers": { "kiko": { "type": "http", "url": "http://localhost:3000/__kiko/mcp" } } }`。不是 stdio，也不是旧 SSE 双端点（`GET /__kiko/mcp` 405）。
- `createMcpHandler(devtools, { path? })` 可单独挂 MCP；`createOverlayScript({ endpoint? })` 生成 dev overlay 脚本文本（不含 `<script>` 标签；含 `window.__kikoReportError` / `__kikoReportMismatch`、`window.__kikoDevtoolsOverlay`、最多 6 条浮层、去重、`keepalive` 上报、文本只用 `textContent`）。
- 错误/失配清洗：`recordError(error, meta?)` 接收任意值（循环引用 / **proto** / DOM 节点 / Map 等安全化），堆栈最多 12 行且 ≤2000 字符，`maxErrors` / `maxMismatches` 默认 50；`recordMismatch` 保留结构化 `HydrateMismatch` 字段并压缩 `node`。`health.status`：有 error 或 `state.buildErrors` 非空 → `error`；仅有 mismatch → `degraded`；否则 `ok`。
- **安全边界**：仅本地开发/测试；无任何鉴权 + 宽松 CORS；切勿暴露公网；`POST /errors`、`/mismatches` 可被任意来源写入；overlay 会读取并上报页面错误（可能含用户数据/URL）；不要在 `state` / `meta` 写密钥或 token；生产构建不要注入 overlay。

## 参考与排错

- 示例：`examples/fullstack`（`kiko dev / build / start / generate / preview / check`；`/`、`/notes` 搜索 action + redirect、`/notes/:id` notFound、`*` 404、`document(ctx)`、`client.tsx` mismatch 上报）；`examples/ssr`、`examples/hmr-fullstack`。
- 详细契约：`packages/app/README.md`、`packages/cli/README.md`、`packages/create-kiko/README.md`、`packages/devtools/README.md`；设计记录 `docs/design/productivity-loop.md`。
- 排错：`kiko build` 失败先看 `file:line:col` 与 app 模块校验（缺 `routes`/`render` / 路由项非法 / loader/action/component 类型）；`kiko dev` 修改 `kiko.config.ts` 或依赖包后需重启；`kiko start` 需先 `kiko build`；devtools 的 `/__kiko/health`、`/__kiko/errors`、`/__kiko/mismatches` 可定位构建/运行/水合问题。
- 常见坑：`@kikojs/app` handler 不服务静态资源 / `/client.js` / `/__kiko/*`；`notFound` / `errorPage` 是服务端独立页（要可水合 404 用 catch-all `*`）；`document` 是同步函数；SSR 中 `window.__kikoReportMismatch` 不存在（用 `globalThis` 可选链）；不要依赖 `kiko dev` 保留客户端组件状态。
