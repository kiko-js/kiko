# @kikojs/app

kiko 的全栈请求运行时与 SSG 预渲染：Fetch 风格的 `createRequestHandler(options)` 把
`@kikojs/router` 的路由数据层 / head / 状态码与 `@kikojs/dom/server` 的请求隔离 SSR
串起来，并附带 `prerender` / `generateStatic` 生成可水合的静态页面。

`@kikojs/app` **面向服务端**（Node ≥ 18 / Bun）；客户端水合入口仍使用
`@kikojs/dom` 的 `hydrate` 与 `@kikojs/router` 的 `createRouter`。

## 安装

```bash
bun add @kikojs/app
# 或 npm install @kikojs/app
```

`signal-polyfill` 是 peer dependency，需与 `@kikojs/dom` / `@kikojs/signal` 共享同一份实例。

## 应用约定（与 CLI 配合）

一个 kiko 全栈应用通常有两个入口，由 `@kikojs/cli` 构建与托管：

```tsx
// src/app.tsx —— 服务端与客户端共用的应用模块
/** @jsxImportSource @kikojs/dom */
import { Outlet, Router, defineRoutes, type RouterInstance } from "@kikojs/router"
import { AppShell } from "./app-shell"

export const routes = defineRoutes([
  { path: "/", component: Home, head: { title: "Home" } },
  { path: "/posts/:slug", loader: loadPost, component: Post },
])

// render(router) 必须返回完整 JSX 树（含 <Router>），SSR 与客户端水合共用。
export function render(router: RouterInstance) {
  return (
    <Router router={router}>
      <AppShell>
        <Outlet />
      </AppShell>
    </Router>
  )
}

// 可选：覆盖整页 HTML（见下方 document(ctx)）
// export function document(ctx) { ... }

// 可选：SSG 额外路径（动态路由实例）
// export function getStaticPaths() { return ["/posts/hello"] }
```

```tsx
// src/client.tsx —— 浏览器水合入口（CLI 打包为 clientEntry）
/** @jsxImportSource @kikojs/dom */
import { hydrate } from "@kikojs/dom"
import { createRouter } from "@kikojs/router"
import { render, routes } from "./app"

const router = createRouter({ routes, mode: "path" })
hydrate(() => render(router), document.getElementById("root")!)
```

CLI 侧直接把模块展开传入（`KikoAppOptions` 是结构类型）：

```tsx
import * as app from "./src/app"
import { createRequestHandler, prerender } from "@kikojs/app"
import { createDevtools } from "@kikojs/devtools"

const devtools = createDevtools({ routes: app.routes })
const handler = createRequestHandler({
  ...app,
  dev: import.meta.env.DEV,
  devtools,
  onError: (error, ctx) => console.error("[ssr]", ctx.path, error),
})
```

app handler **只处理页面 SSR（GET/HEAD）**：

- `/client.js`、静态资源、`/__kiko/*`（devtools）由 CLI / 部署层在转发前拦截；
- `clientEntry` 默认 `"/client.js"`，只负责在 HTML 中注入
  `<script type="module" src="...">`；生产构建可传带 hash 的路径；
- dev 模式下错误页会展示错误信息与堆栈，且强制 `cache-control: no-store`。

## createRequestHandler(options)

```ts
import { createRequestHandler } from "@kikojs/app"

const handler: (request: Request) => Promise<Response> = createRequestHandler({
  routes, // RouteRecord[]（defineRoutes 的 readonly 数组也可）
  render, // (router) => unknown，返回完整 JSX 树
})
```

### 选项

| 选项             | 类型                                                                                  | 说明                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routes`         | `readonly RouteRecord[]`                                                              | **必需**。路由表；每请求克隆路由记录并包装 loader（不修改原对象）。                                                                                 |
| `render`         | `(router: RouterInstance) => unknown`                                                 | **必需**。返回整棵树，例如 `<Router router={router}><App/></Router>`。                                                                              |
| `document`       | `(ctx: KikoDocumentContext) => string`                                                | 可选。覆盖默认整页 HTML；必须返回字符串，抛错/非字符串会转为 500。                                                                                  |
| `clientEntry`    | `string \| false`                                                                     | 默认 `"/client.js"`；`false` 或 `""` 时不注入 module script。                                                                                       |
| `title`          | `string`                                                                              | 路由 head 没有 `title` 时的 `<title>` 回退，也用于 404 / 500 页。                                                                                   |
| `lang`           | `string`                                                                              | 默认文档的 `<html lang>`，默认 `"en"`。                                                                                                             |
| `dev`            | `boolean`                                                                             | 开发模式：强制 `cache-control: no-store`，500 页展示错误信息/堆栈。                                                                                 |
| `devtools`       | `{ recordError(error, meta?); recordMismatch?(m); setState?(key, value) }`            | 可选结构接线（不 import `@kikojs/devtools` 运行时代码）。                                                                                           |
| `onError`        | `(error, ctx: KikoErrorContext) => void \| Promise<void>`                             | 错误回调：致命错误（loader / 守卫 / 渲染 / 错误页 / 自定义文档抛错）及 router 上报的非致命错误（如函数 `head` 抛错，`ctx.status` 为实际响应状态）。 |
| `notFound`       | `(ctx: KikoPageContext) => unknown`                                                   | 404 页面工厂，返回 Renderable（JSX）；见下方说明。                                                                                                  |
| `errorPage`      | `(ctx: KikoPageContext) => unknown`                                                   | 500 页面工厂，返回 Renderable。                                                                                                                     |
| `getStaticPaths` | `() => readonly string[] \| Promise<readonly string[]>`                               | SSG 额外/覆盖路径；`prerender` 使用。                                                                                                               |
| `headers`        | `Record<string, string \| undefined>` 或 `(ctx) => Record \| Headers \| Promise<...>` | 额外响应头，在安全头与 cache-control 之后应用（可覆盖）。函数收到与 `document` 相同的 ctx。                                                         |
| `cacheControl`   | `string \| false \| (ctx) => string \| false \| undefined`                            | 生产环境 `cache-control`；未配置默认 `no-store`，`false` 关闭该头。`dev` 恒为 `no-store`。                                                          |
| `security`       | `KikoSecurityOptions \| false`                                                        | 安全头与 nonce/CSP；`false` 关闭全部默认安全头。                                                                                                    |
| `nonce`          | `string \| (() => string)`                                                            | `security.nonce` 的顶层便捷写法。                                                                                                                   |
| `origin`         | `string`                                                                              | `prerender` 构造 Request 的源站默认值（默认 `"http://localhost"`）。                                                                                |

### 请求生命周期

1. 只接受 **GET / HEAD**；其它方法返回 `405`，`Allow: GET, HEAD`，`content-type: text/plain`。
2. 每请求 `createMemoryHistory(pathname + search)` → `createRouter({ routes, history })`，
   然后 `await router.ready`（初始守卫、重定向链、loader、head 全部落定）。
3. loader 抛错（非 `redirect()` / `notFound()` 控制流）→ 渲染 500 错误页并调用
   `onError` / `devtools.recordError(..., { phase: "loader" })`；守卫 / 路由 redirect 函数
   抛错同样转 500（`phase: "ssr"`）。
4. **重定向**：`router.ready` 落定后的 `fullPath` 与请求的 `pathname + search` 不同，说明
   发生了守卫/路由/loader 重定向 → 返回 `302` + `Location: <落定后的 fullPath>`，空 body。
5. 状态码取 `router.ready` 的 `status`（未匹配 / catch-all / `notFound()` → 404；路由
   `status` 字段可自定义，如 418）。
6. 用 `withSSRRouter(router, () => renderToPage(() => render(router)))` 渲染（请求级
   AsyncLocalStorage + SSR scope 隔离，并发请求不串扰）；渲染抛错 → 500。
7. head 用 `renderHead(router)` 渲染（父→子合并的 title/meta/link）；信号状态脚本来自
   `renderToPage` 的 `stateScript`（`#kiko-state`）；路由数据脚本用
   `renderRouterDataScript(router)`（`#kiko-router-data`）。
8. 组装 `document(ctx)`（或默认文档）与响应头；`HEAD` 走同样的渲染/状态判定，但 body 为空。
9. 无论成功失败都 `router.dispose()` + `history.dispose()`。

**404 语义**：路由表有 `path: "*"` catch-all 时，catch-all 正常渲染并返回 404（走完整 app
树，可水合）。没有任何匹配（且无 catch-all）时，使用 `options.notFound(ctx)`；未配置则用
内置 404 页（`data-kiko-status="404"`）。`notFound` 是服务端独立页面（返回 Renderable 走
SSR），不包裹 `render(router)`；若需要 404 页可客户端水合，请使用路由 catch-all `*`。

**500 语义**：`options.errorPage(ctx)` 返回 Renderable 走 SSR；未配置用内置 500 页。
生产模式不泄露错误详情，`dev: true` 时展示 `error.message` / `stack`。错误页的渲染
自身失败时回退到静态转义 HTML；自定义 `document` 在错误页上抛错时回退到默认文档。
loader 抛错统一走 500 错误页（路由级 `errorComponent` 是客户端导航/路由渲染层的能力，
不改变本 handler 对 loader 失败的 500 响应）。

### 默认 HTML 结构

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>…</title>
    <!-- 路由 head title 优先；否则 options.title；无则空 title -->
    …renderHead(router)…
    <!-- <title>/<meta>/<link>；若 head 已有 title 则不重复 -->
  </head>
  <body>
    <div id="root">…render(router) SSR…</div>
    <script id="kiko-state" type="application/json">
      …
    </script>
    <script id="kiko-router-data" type="application/json">
      …
    </script>
    <script type="module" src="/client.js"></script>
  </body>
</html>
```

配置 nonce 后，三个 `<script>` 标签都会带上 `nonce="..."`（`stateScript` /
`routerScript` 片段在 ctx 里也已经带 nonce）。`clientEntry: false` 时省略最后的 module
script；状态/路由数据脚本仍会输出。

### document(ctx)

```ts
document: ctx => `<!doctype html>
<html lang="zh-CN">
<head>
${ctx.head}${ctx.head.includes("<title") ? "" : `<title>${ctx.title}</title>`}
</head>
<body data-status="${ctx.status}">
<div id="root">${ctx.html}</div>
${ctx.stateScript}${ctx.routerScript}
<script nonce="${ctx.nonce ?? ""}">/* boot data */</script>
${ctx.clientEntry ? `<script type="module" src="${ctx.clientEntry}" nonce="${ctx.nonce ?? ""}"></script>` : ""}
</body></html>`
```

`KikoDocumentContext` 字段：

- `html`：根 HTML（放 `<div id="root">`）；
- `head`：`renderHead(router)` 产物（**可能已包含 `<title>`**）；
- `stateScript` / `routerScript`：完整 `<script>` 片段，已按 nonce 处理；
- `status`：响应状态码；`title`：有效标题；`nonce`：本次 nonce（未配置为 undefined）；
- `clientEntry`：生效的客户端入口（`string | false`，默认 `"/client.js"`）——生产/SSG
  可用它引用带 hash 的入口，避免硬编码 `/client.js`；
- `request` / `url` / `path`（pathname + search）/ `router`（405 时为 undefined）/ `dev`。

自定义文档返回非字符串或抛错时，该请求转为 500（错误页使用默认文档兜底）。

### 404 / 500 页面 ctx

```ts
interface KikoPageContext {
  request: Request
  url: URL
  path: string // pathname + search
  status: number // 404 / 500
  title: string // options.title ?? ""
  dev: boolean
  router: RouterInstance
  error?: unknown // 仅 500
}
```

`notFound` / `errorPage` 返回 kiko Renderable（JSX 节点/片段/数组/字符串）而不是整页
HTML；整页外壳仍由 `document(ctx)`（或默认文档）生成。返回值里不要直接拼未转义的用户
输入。

### 错误与 devtools 接线

```ts
onError(error, ctx) {
  // ctx: { request, url, path, status, phase: "loader" | "ssr" | "document", router?, dev }
}
```

app 在创建 handler 时安装请求级 `globalThis.reportError` 调度器：请求内（AsyncLocalStorage）
由 router / dom 上报的错误被收集到本请求（避免 Bun 原生 `reportError` 把 loader / 守卫错误
当未捕获异常终止进程），请求外原样委托给安装前的宿主实现。请求内的上报分两类：

- loader / 守卫 / redirect 函数抛错 → 500 错误页；
- 函数 `head` 抛错、组件 `ErrorBoundary` 捕获并上报的错误 → 不改变成功响应
  （`head` 退回 `options.title`），但仍回调 `onError` / devtools，并在 `ctx.status` 给出实际
  响应状态。

`devtools` 采用结构类型：至少 `recordError(error, meta)`，可选 `recordMismatch`（本包
不产生水合失配，保留给客户端/CLI 使用）与 `setState(key, value)`。app 在以下时机调用：

- loader 抛错：`recordError(err, { request: request.url, path, phase: "loader" })`；
- 渲染 / 守卫 / 错误页 / 自定义文档 / 非致命上报：`recordError(err, { request, path, phase: "ssr" | "document" })`；
- 页面响应（含 404 / 500 / 302）：若存在 `setState`，写入
  `setState("ssr", { path, status, title, head, loaderData, notFound, error? | redirect? })`
  （不写 `html`，避免大对象）。

`onError` 自身抛错会被吞掉，不会递归触发新的 500。

### 响应头与安全

默认响应头：

- `content-type: text/html; charset=utf-8`（405 为 `text/plain; charset=utf-8`）；
- 安全基础（`security !== false`）：
  - `x-content-type-options: nosniff`
  - `x-frame-options: SAMEORIGIN`
  - `referrer-policy: strict-origin-when-cross-origin`
  - 可选 `permissions-policy`、`content-security-policy`（默认不发 CSP）；
- `cache-control`：dev 恒 `no-store`；生产 `cacheControl` 或默认 `no-store`；
- 用户 `headers` 最后应用（可覆盖以上任意头；值为 `undefined` 的键忽略）。

```ts
createRequestHandler({
  ...app,
  security: {
    nonce: () => crypto.randomUUID().replace(/-/g, ""),
    csp: nonce => `default-src 'self'; script-src 'nonce-${nonce}'; object-src 'none'`,
    xFrameOptions: "DENY",
  },
  cacheControl: "public, max-age=60, s-maxage=300", // 仅在内容可公开缓存时使用
})
```

## 部署

### Bun.serve

```ts
const handler = createRequestHandler({ ...app, dev: process.env.NODE_ENV !== "production" })

Bun.serve({
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/client.js") {
      return new Response(Bun.file("./dist/client.js"), {
        headers: { "content-type": "text/javascript" },
      })
    }
    // 静态资源 / /__kiko/*（devtools）在这里优先拦截
    return handler(request)
  },
})
```

### Node（http.createServer 适配）

```ts
import { createServer } from "node:http"
import { Readable } from "node:stream"

const handler = createRequestHandler({ ...app })

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://" + (req.headers.host ?? "localhost"))
  const request = new Request(url, { method: req.method, headers: req.headers as HeadersInit })
  const response = await handler(request)
  res.writeHead(response.status, Object.fromEntries(response.headers))
  if (!response.body) {
    res.end()
    return
  }
  Readable.fromWeb(response.body as never).pipe(res)
}).listen(3000)
```

生产部署时建议在其前面放置反向代理/静态服务器处理带 hash 的客户端资源与缓存策略；
本 handler 不服务静态文件（`/client.js` 需要部署层提供）。

## SSG：prerender / generateStatic

```ts
import { generateStatic, prerender } from "@kikojs/app"
import * as app from "./src/app"

const pages = await prerender({ ...app, clientEntry: "/assets/client-ABC.js" }, undefined, {
  outDir: "dist/static",
  origin: "https://example.com",
})
// pages: Array<{ path: string; html: string; status: number }>
```

签名：

```ts
function prerender(
  options: KikoAppOptions,
  paths?: readonly string[],
  opts?: KikoPrerenderOptions,
): Promise<KikoPrerenderPage[]>
const generateStatic: typeof prerender // 同签名别名
```

`opts: KikoPrerenderOptions`：

- `outDir?: string`：输出目录；存在即默认写盘。
- `origin?: string`：构造 `Request` 的源站，默认 `options.origin ?? "http://localhost"`。
  每条路径构造 `new Request(new URL(path, origin))` 后交给同一 `createRequestHandler`，
  因此产物与线上响应完全一致（状态、head、状态脚本、路由数据脚本、clientEntry、nonce、
  headers 等）。
- `getStaticPaths?: () => readonly string[] | Promise<readonly string[]>`：覆盖
  `options.getStaticPaths`。
- `write?: boolean`：默认 `Boolean(outDir)`；`write: true` 时必须提供 `outDir`，否则抛
  `TypeError`；`write: false` 时即使给了 `outDir` 也不写盘。
- `onPage?: (page, file: string | null) => void | Promise<void>`：每页渲染完回调；
  `file` 是实际写入的绝对路径，未写（非 2xx 或 `write: false`）时为 `null`。

**路径选择**：

1. 显式传 `paths` → 只渲染这些路径（规范化前导 `/`、去重；不做自动枚举/合并且
   `getStaticPaths` 不会被调用）；
2. 未传 `paths` → 自动枚举的静态路由 ∪ `getStaticPaths()`（`opts.getStaticPaths` 优先于
   `options.getStaticPaths`），去重并保持顺序（静态路由在前，额外路径在后）。

自动枚举（`staticPathsOf(routes)`）递归拼接父子路径，**跳过**含 `:param`（含可选
`:param?`）或 `*` 的路由，以及带 `redirect` 的路由；动态路由实例请用 `getStaticPaths`
提供（如 `["/posts/hello", "/posts/world"]`）。

**文件映射（`pageToFilePath(path)`）**：

| 路径                                          | 输出文件                                             |
| --------------------------------------------- | ---------------------------------------------------- |
| `/`                                           | `index.html`                                         |
| `/about`、`/about/`                           | `about/index.html`（目录式，常见静态服务器直接托管） |
| `/a/b`                                        | `a/b/index.html`                                     |
| `/sitemap.xml`、`/about.html`（末段含扩展名） | `sitemap.xml` / `about.html`                         |
| `/posts/hello?ref=1`                          | `posts/hello/index.html`（query/hash 忽略）          |

只写入 **2xx** 页面；404 / 3xx 仍出现在返回值里并触发 `onPage`（`file: null`），但不落盘。
输出路径禁止 `.` / `..` / 反斜杠等不安全段，遇到即抛错。`writePrerenderPages(pages, outDir)`
可单独使用，返回实际写入的绝对路径数组。

每个 SSG 页面都包含可水合的 `#kiko-state` / `#kiko-router-data` 脚本与
`<script type="module" src={clientEntry}>`（受 nonce / clientEntry 配置影响），客户端
`hydrate` + `createRouter` 可采纳服务端 DOM 与 loader 数据，不重复执行初始 loader。

## 安全注意事项

- **`innerHTML` 是原始 HTML**：kiko JSX 的 `innerHTML` prop 会原样输出（客户端/SSR
  一致），绝不能传入未净化/未转义的用户输入；优先用文本子节点（自动转义）。
- **状态脚本与路由数据脚本对客户端可见**：`#kiko-state`（被捕获的 `createSignal` 值）
  与 `#kiko-router-data`（loader 结果、head、status）都会序列化进 HTML。不要把服务端
  密钥、会话令牌等敏感数据放进 loader 返回值或 SSR 期间创建的 signal；请求态（cookie
  等）在渲染前读取并以 props 传入，避免放进模块级 signal。
- **nonce / CSP**：`security.nonce`（或顶层 `nonce`）会自动加到全部内联脚本与 client
  module script；用 `security.csp` 生成严格 CSP（函数形式可安全拼 `'nonce-...'`）。
  自定义 `document` 中的自写内联脚本请使用 `ctx.nonce`。`stateScript` / `routerScript`
  在 ctx 中已带 nonce，直接嵌入即可。
- **开发模式 500 页会暴露错误信息/堆栈**：`dev: true` 仅用于开发环境；生产默认只输出
  通用文案。
- **自定义 document / notFound / errorPage / headers**：返回值与输出头由你负责；不要在
  `document` 里拼接未转义的用户输入或请求头。
- **loader / 守卫失败 = 500**：app 用包装后的 loader 与请求级 `reportError` 捕获观察异常并返回 500 错误页；如果希望某类
  数据失败以页面内错误态展示，请在 loader 内自行捕获并返回可渲染的数据，或在客户端
  导航中使用路由 `errorComponent`。
- **`headers` 可覆盖安全头**：若传入 `headers` 覆盖 `content-type` / `cache-control` /
  `content-security-policy`，请确保值安全；`security: false` 会关闭默认安全头。

## 限制

- 只支持 GET / HEAD；表单 action 提交（POST）目前返回 405，不处理 `router.submit`。
- 使用字符串模式 `renderToPage`（非流式 `renderToStreamPage`）；适合大多数 SSR 场景，
  需要流式 Suspense 的骨架/迟到内容时可直接用 `@kikojs/dom/server` 自行组装。
- `document` 为同步函数（不支持返回 Promise）。
- 未匹配的 404 自定义页与 500 页是服务端独立页面，不包裹 `render(router)`；需要可水合
  404 请用路由 catch-all `path: "*"`。
- app handler 不服务静态资源 / `/client.js` / `/__kiko/*`。

## API

- `createRequestHandler(options): (request: Request) => Promise<Response>`
- `prerender(options, paths?, opts?): Promise<{ path, html, status }[]>`
- `generateStatic`（`prerender` 别名）
- `staticPathsOf(routes): string[]`
- `pageToFilePath(path): string`
- `writePrerenderPages(pages, outDir): Promise<string[]>`
- 类型：`KikoAppOptions`、`KikoRequestHandler`、`KikoDocumentContext`、`KikoPageContext`、
  `KikoErrorContext`、`KikoSecurityOptions`、`KikoDevtools`、`KikoHeadersInput`、
  `KikoCacheControl`、`KikoPrerenderOptions`、`KikoPrerenderPage`、`KikoRouter`
