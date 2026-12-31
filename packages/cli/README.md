# @kikojs/cli

`kiko`：kiko 全栈应用的命令行工具。用一个进程完成开发服务器（SSR + 客户端打包 + SSE 整页刷新 + devtools）、生产构建、生产服务、SSG 预渲染、静态预览与静态检查。

底层能力来自 `@kikojs/app`（请求处理器与 prerender）、`@kikojs/devtools`（`/__kiko/*` 自省端点与 MCP）、`@kikojs/check`（诊断）与 `@kikojs/hmr`（文件监听），CLI 只负责编排与打包/服务。

## 安装

```bash
bun add -D @kikojs/cli
```

`package.json`：

```json
{
  "scripts": {
    "dev": "kiko dev",
    "build": "kiko build",
    "start": "kiko start",
    "generate": "kiko build && kiko generate",
    "preview": "kiko preview",
    "check": "kiko check"
  }
}
```

## 项目约定

```
src/app.tsx      路由表 + 页面 + render(router)（必需）
src/client.tsx   水合入口（dev/build/start 必需）
src/style.css    可选；可 import 为文本（with { type: "text" }）
kiko.config.ts   可选配置
```

### src/app.tsx

必须导出：

- `routes`：`RouteRecord[]`（`@kikojs/router`；含 `loader` / `action` / `head` / 404 catch-all）；
- `render(router)`：返回完整 JSX 树（`<Router router={router}><Layout /></Router>`）。

可选导出（CLI 原样转发给 `@kikojs/app`）：

- `document(ctx)`：返回整页 HTML 字符串。`ctx` 提供 `html / head / stateScript / routerScript / status / title / clientEntry / nonce / request / url / path / router / dev`；
- `getStaticPaths()`：返回额外要预渲染的路径（与静态路由并集、去重）；
- `title` / `lang`：默认标题与 `<html lang>`。

`src/app.tsx` 在 `kiko dev` 下由 Bun 直接导入执行（无需先编译）；导入或校验失败会输出带文件名的可读错误（缺少 `routes`/`render`、路由项非法、loader/action/component 类型错误等）。

### src/client.tsx

水合入口：用同一份 `routes` / `render` 创建客户端 router 并 `hydrate`：

```tsx
import { hydrate } from "@kikojs/dom"
import { createRouter } from "@kikojs/router"
import { render, routes } from "./app"

const router = createRouter({ mode: "path", routes })
const root = document.getElementById("root")
if (root) {
  hydrate(() => render(router), root, {
    onMismatch: mismatch =>
      (globalThis as { __kikoReportMismatch?: (m: unknown) => void }).__kikoReportMismatch?.(
        mismatch,
      ),
  })
}
```

`createRouter` 会自动采纳服务端注入的 `#kiko-router-data`，首屏不重复执行 loader；`hydrate` 自动恢复 `#kiko-state`。`onMismatch` 转发到 `window.__kikoReportMismatch` 后，开发模式下失配会上报到 `/__kiko/mismatches` 并出现在 overlay/自省里（生产环境无该全局函数，为空操作）。

### kiko.config.ts（可选）

```ts
export default {
  appEntry: "src/app.tsx",
  clientEntry: "src/client.tsx",
  devOutDir: ".kiko/dev",
  clientOutDir: "dist/client",
  staticOutDir: "dist/static",
  port: 3000,
  host: "localhost",
}
```

所有路径相对项目根解析；命令行参数与环境变量优先于配置（`--port` / `--host` > `PORT` / `HOST` > config > 默认值）。配置修改后需重启命令。

## 命令

| 命令                                          | 说明                                                             |
| --------------------------------------------- | ---------------------------------------------------------------- |
| `kiko dev [root]`                             | 开发服务器                                                       |
| `kiko build [root]`                           | 构建客户端到 `dist/client`                                       |
| `kiko start [root]`                           | 生产服务（SSR + `dist/client` 静态资源）                         |
| `kiko generate [root]`                        | SSG 预渲染到 `dist/static`                                       |
| `kiko preview [root]`                         | 静态服务 `dist/static`（资源回退 `dist/client`）或 `dist/client` |
| `kiko check [paths...]`                       | 调用 `@kikojs/check`                                             |
| `kiko --help` / `-h`, `kiko --version` / `-v` | 帮助 / 版本                                                      |

所有命令都接受可选项目根 `root`（默认当前目录）。`kiko <command> --help` 查看命令参数。

### kiko dev

```bash
kiko dev [root] [--port <n>] [--host <host>] [--out <dir>] [--no-reload]
```

启动流程：

1. 校验 `src/app.tsx` / `src/client.tsx` 与路由表，加载 `@kikojs/app`、`@kikojs/devtools`；
2. 用 Bun.build 把 `src/client.tsx` 打包为浏览器 ESM（JSX automatic + `jsxImportSource: "@kikojs/dom"`、code splitting、external sourcemap、`process.env.NODE_ENV="development"`），输出到 `.kiko/dev`（可用 `--out` 或 `devOutDir` 覆盖）。dev 入口名固定为 `client.js`（chunk 为 `chunk-<hash>.js`）；
3. 启动 `Bun.serve`，请求分发顺序：
   - `GET /__kiko/hmr` → CLI 自己的 SSE 重载流；
   - 其余 `/__kiko/*` → `await devtools.handle(request)`（`/__kiko/inspect`、`/__kiko/errors`、`/__kiko/mismatches`、`/__kiko/state`、`/__kiko/health`、`/__kiko/overlay.js`、`/__kiko/mcp`；未知端点返回 404）；
   - `.kiko/dev` 中的构建产物（`/client.js`、chunk、`.map`）→ 静态返回，`cache-control: no-store`；
   - 其余 → `@kikojs/app` 请求处理器（`dev: true`，每请求独立 router，SSR + 状态/路由脚本）。
4. 注入开发期脚本：HTML 响应在 `</body>` 前插入 `@kikojs/devtools` 的 `createOverlayScript({ endpoint: "/__kiko" })`（浏览器错误浮层 + `window.__kikoReportError` / `window.__kikoReportMismatch` 上报；若页面已有 `nonce` 会复用），并兜底定义 `window.__kikoReportMismatch`。该注入只发生在 dev，且只改 `text/html` 的 GET 响应（HEAD 与非 HTML 原样透传）。
5. 打印监听地址与配置摘要。

**文件监听与整页 reload**：监听 `src/` 下的 `.tsx/.jsx/.ts/.js/.mjs/.css/.html`（去抖 40ms）。一次变化批次会：

- 重新构建客户端（先写入 `<out>.tmp`，成功后才替换旧产物；重建失败保留上一份可用 bundle，并把 Bun.build 错误打印到终端、记录到 devtools）；
- 以新的缓存代际重新导入 `src/app.tsx`（Bun 运行时 import 插件会给项目内相对/别名导入追加代际查询参数，因此路由/loader/actions 等**嵌套服务端模块**也会重新求值；`node_modules` 与 `@kikojs/*` 依赖保持缓存）；
- 成功任一侧后通过 SSE 广播 `event: reload`，开发期客户端 bundle 内置的监听器收到后执行 `location.reload()`（整页刷新）。

> 开发期更新是**整页 reload**，不是组件级状态保留 HMR；需要保留状态的组件级热替换目前请直接用 `@kikojs/hmr` 的接入层（如 `@kikojs/hmr/bun` 或 Vite 插件）。修改 `kiko.config.ts` 或依赖包后请重启 `kiko dev`。

**构建错误**：Bun.build 错误会以 `file:line:col: message` 打印，并同时：

- `devtools.setState("buildErrors", [{ message, file?, line?, column? }])`（非空时 `/__kiko/inspect` 的 `health.status === "error"`）；
- `devtools.recordError({ name: "BuildError", kind: "build", message }, { phase: "build", file?, line?, column? })`（进入 `/__kiko/errors` 环形缓冲）。

**应用错误**：`@kikojs/app` 的 `onError` 接到 `devtools.recordError(error, { phase, path, request, status })` 并在终端打印一行 `app error (<phase>): <message>`；dev 的 500 页由 app 输出（含错误详情）。

**devtools 路由**：启动时 `devtools.setRoutes(app.routes)`；每次服务端重载后更新。SSE `/__kiko/hmr` 由 CLI 在 devtools 之前拦截。

### kiko build

```bash
kiko build [root] [--out <dir>]   # 默认 dist/client
```

- 校验 `src/app.tsx`（加载并检查 `routes`/`render` 与路由表）与 `src/client.tsx`；
- 生产构建客户端：JSX automatic + `@kikojs/dom`、ESM、code splitting、external sourcemap、minify、`process.env.NODE_ENV="production"`；
- 入口文件名带内容 hash：`client-<hash>.js`；chunk 为 `chunk-<hash>.js`；资源为 `asset-<hash>`；
- 输出 `<out>/manifest.json`：

  ```json
  {
    "version": 1,
    "entry": "client-abc12345.js",
    "chunks": [],
    "assets": [],
    "files": ["client-abc12345.js", "client-abc12345.js.map"]
  }
  ```

- 额外写出服务端入口信息 `<out 的同级目录>/server/manifest.json`（默认 `dist/server/manifest.json`）：

  ```json
  {
    "version": 1,
    "appEntry": "src/app.tsx",
    "clientEntry": "/client-abc12345.js",
    "clientDir": "dist/client",
    "clientManifest": "dist/client/manifest.json",
    "entry": "client-abc12345.js",
    "chunks": []
  }
  ```

- 构建成功退出 0；客户端构建失败或 app 模块校验失败打印可读错误并以 1 退出；
- 构建先写入 `<out>.tmp`，成功后才替换旧目录。

### kiko start

```bash
kiko start [root] [--port <n>] [--host <host>] [--devtools]
```

生产服务（`Bun.serve`）：

- 需要先 `kiko build`（读取 `dist/client/manifest.json`，缺失时回退 `client.js`；产物不存在会直接报错并提示先 build）；
- 请求分发：`/__kiko*` 默认一律 404（不暴露 devtools；加 `--devtools` 或 `KIKO_DEVTOOLS=1` 时交由 `devtools.handle`）；随后尝试 `dist/client` 静态文件；其余交给 `@kikojs/app` 请求处理器（`dev: false`，`clientEntry` 取 manifest 的 `/client-<hash>.js`）；
- 静态资源缓存头：manifest 指向的入口/chunk/asset 以及 `client-*/chunk-*/asset-*` 形式的带 hash 文件为 `public, max-age=31536000, immutable`；`manifest.json` 与其它文件为 `no-cache`；
- 端口/主机：`--port`/`--host` > `PORT`/`HOST` > `kiko.config` > 默认 `3000`/`localhost`；`--port 0` 使用随机端口并打印实际 URL；
- 支持 `GET`/`HEAD` 页面（app 对其它方法返回 405）。

### kiko generate

```bash
kiko generate [root] [--out <dir>]   # 默认 dist/static
```

- 调用 `@kikojs/app` 的 `prerender`：路径 = 静态路由枚举（递归拼接，跳过 `:param` / `*` / redirect）∪ `getStaticPaths()`（去重）；
- 客户端入口取 `dist/client/manifest.json` 的带 hash 入口；若还没 `kiko build`，页面将引用 `/client.js` 并在 stderr 提示先 build；
- 输出目录映射采用 app 的 `pageToFilePath`：`/` → `index.html`，`/about` → `about/index.html`，末段带扩展名（如 `/sitemap.xml`）原样落盘；仅写入 2xx 页面，非 2xx 打印 `skipped (status N)`；
- 先写入 `<out>.tmp` 再整体替换 `<out>`（清理旧页面），完成后打印页数与逐页映射；
- 无静态页时给出提示（添加静态路由或导出 `getStaticPaths()`）。

### kiko preview

```bash
kiko preview [root] [--port <n>] [--host <host>] [--dir <dir>]
```

静态服务：

- 默认优先 `dist/static`；存在 `dist/client` 时作为缺失资源的回退（因此 `kiko build && kiko generate && kiko preview` 可直接服务带 hash 的 JS 资源）；没有 `dist/static` 时服务 `dist/client`；都没有则报错提示先 build/generate；
- `--dir` 指定目录；`/` → `index.html`；`/about` 依次尝试 `about`、`about/index.html`、`about.html`；
- 拒绝路径穿越（`..`、编码后的 `%2e%2e`、空字节等）；
- 非 `GET`/`HEAD` 返回 405，未命中 404；全部 `cache-control: no-cache`。

### kiko check

```bash
kiko check [paths...] [--root <dir>] [--json] [--all]
```

委托 `@kikojs/check`：

- 无 `paths` 时按 `checkProject` 的默认发现规则检查（`src` 等目录；默认只查 kiko 文件，`--all` 关闭过滤）；
- `paths` 相对 `--root` 解析，`--root` 默认当前目录；
- `--json` 输出完整 `CheckResult`（`diagnostics / files / errorCount / warningCount`），文本模式输出 `formatDiagnostics`（干净时无输出）；
- 退出码与 `kiko-check` 一致：有 error → 1；仅 warning / 干净 → 0；参数或路径错误（未知选项、缺失值、`--root` 或路径不存在）→ 2。

## 退出码与错误

- `0` 成功；`1` 构建/运行/校验失败（如客户端构建失败、app 模块缺少 `routes`/`render`、缺少入口文件、start 前未 build 等）；`2` 用法错误（未知命令/选项、缺参数、非法端口、check 路径不存在）。
- 错误统一以 `kiko: <message>` 写到 stderr；设置 `KIKO_DEBUG=1` 时额外打印 stack。
- `SIGINT`/`SIGTERM` 会优雅停止 server、watcher 与 SSE 连接。

## 环境变量

| 变量              | 作用                                                             |
| ----------------- | ---------------------------------------------------------------- |
| `PORT` / `HOST`   | dev/start/preview 的默认端口/主机（被 `--port`/`--host` 覆盖）   |
| `KIKO_DEVTOOLS=1` | `kiko start` 暴露 `/__kiko/*`（等价 `--devtools`）；dev 始终暴露 |
| `KIKO_DEBUG=1`    | 打印错误 stack                                                   |

## 编程 API

```ts
import { runCli, parseCli, helpText, CliError, UsageError } from "@kikojs/cli"

const code = await runCli(["build", "."], { cwd, env, stdout, stderr, signal })
```

- `runCli(argv, options?)`：返回退出码，不调用 `process.exit`；`options` 可注入 `cwd / env / stdout / stderr / signal`。长运行命令（dev/start/preview）在关闭后 resolve。
- `parseCli(argv)`：纯参数解析，抛出 `UsageError`；`helpText(command?)` 返回帮助文本。
- 也导出各命令执行函数：`runDev / runBuild / runStart / runGenerate / runPreview / runCheck`（第一个参数为对应 options，第二个为 `CommandContext`）。

## 已知边界

- dev 更新是整页 reload，不做组件级 HMR；SSE 端点只支持 GET（其它方法 405）。
- 服务端模块重载的缓存破坏覆盖项目内相对/别名导入；直接改 `node_modules` 依赖或 `kiko.config.ts` 需重启。
- `kiko start` 不加载 `kiko.config.ts` 之外的额外运行时配置；CSP nonce 等 app 级选项通过 `src/app.tsx` 导出或 app 配置决定（dev 注入脚本会复用页面已有 nonce）。
- 构建产物只包含 JS 与 sourcemap；`assets` 预留了 Bun.build 的资源输出（当前模板把样式作为文本内联，不依赖单独 CSS 资源）。
