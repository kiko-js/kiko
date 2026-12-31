# kiko

一个基于 [signal-polyfill](https://github.com/nicolo-ribaudo/signal-polyfill)（TC39 Signals 提案的 polyfill）构建的细粒度响应式 DOM 库。JSX 直接编译为真实 DOM 节点，组件函数只执行一次；信号变化只更新被读取到的那个节点。

仓库同时提供全栈工具链：`@kikojs/app`（SSR / SSG 运行时）、`kiko` CLI（`@kikojs/cli`）、脚手架 `create-kiko`、开发期自省与 MCP（`@kikojs/devtools`）、静态检查（`@kikojs/check`）与无头测试套件（`@kikojs/testing`）。

> **项目状态**：kiko 目前处于**早期开发阶段**（`v0.0.1`），公共 API 尚未稳定，随时可能出现破坏性变更（breaking changes）。请将依赖锁定到具体版本，并在升级时留意变更说明。

> English version: [README.en.md](./README.en.md)

## 特性

- **无虚拟 DOM、无 diff**——JSX 编译为真实节点，响应式来自信号绑定。
- **细粒度响应式**——信号在 props / children 里按「读取点」建 watcher，精准更新对应节点；值解析为节点/数组时整棵子树替换。
- **标准信号接口**——所有信号都是标准 TC39 `Signal.State` / `Signal.Computed`，任何消费该接口的库都能直接使用。
- **统一响应式节点**——`createSignal`（`@kikojs/signal` 与 `@kikojs/dom` 行为一致）、`createStore` 节点、`For` 的 `item` / `index` 访问器与路由快照都可直接作为响应式源（`isSignal` 识别），放进 JSX / `Show` / `For` / props。
- **SSR + 水合 + SSG**——`@kikojs/dom/server` 输出字符串，客户端 `hydrate` 对齐既有 DOM；`@kikojs/app` 把路由数据层 / head / 状态码 / 安全头与请求级 SSR 串成 Fetch handler，`prerender` / `generateStatic` 生成可水合静态页。
- **全栈 CLI**——`kiko dev / build / start / generate / preview / check` 驱动 `src/app.tsx` + `src/client.tsx` 约定项目；`create-kiko` 可生成 SSR / SPA 模板（`bun create kiko my-app`）。
- **路由数据闭环**——路由 `loader` / `action`、`useSubmit` / `useNavigation`、`errorComponent` / `route errors`、`invalidate` / `prefetch` 与 hash 自动滚动。
- **作用域 CSS**——`<style>` 内联元素即作用域样式组件，Vue 风格 scoped css 而无需模板编译器。
- **控制流组件**——`Show` / `For` / `ErrorBoundary` / `Suspend` / `NoSSR` / `lazy`；支持嵌套异步组件、异步错误边界与 `captureOwner()`。
- **静态检查**——`@kikojs/check` / `kiko-check` 捕获 React 习惯在 kiko 中静默失效的写法（hook、`key`、函数式 `set`、`when={() => ...}`、JSX 条件表达式、store 直接赋值等）。
- **开发自省与 MCP**——`@kikojs/devtools` 暴露 `/__kiko/*`（inspect / errors / mismatches / state / health / overlay）与无状态 MCP 端点，`kiko dev` 自动接入并注入错误浮层。
- **测试套件**——`@kikojs/testing` 自动安装 happy-dom，提供 `mount` / `renderHTML` / `hydrateStrict`（结构化失配断言）/ `tick` / `waitFor` / `fireEvent`。
- **React 桥接**——`ReactPortal` 把 React 组件嵌进 kiko 树。
- **HMR 热更新**——React Fast Refresh 语义：组件原位热替换，组件内部与模块级信号状态保留（`@kikojs/hmr/bun`、`@kikojs/hmr/vite` 插件）。

## 包

| 包                 | 入口                                                                                    | 作用                                                                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@kikojs/signal`   | `@kikojs/signal`                                                                        | `createSignal` / `computed` / `effect` / `batch` / `untrack` / `on` / `createStore` / `createResource` / `createEmitter`                               |
| `@kikojs/dom`      | `@kikojs/dom`、`/server`、`/hmr`、`/hydrate`、`/jsx-runtime`、`/react-portal`           | JSX 工厂、`render` / `hydrate`、`onMount`、`captureOwner`、控制流组件、`lazy` / `realize`、`Style`、`createPortal`、`ReactPortal`、SSR 与水合入口      |
| `@kikojs/router`   | `@kikojs/router`、`/server`                                                             | `createRouter`、`Router` / `Link` / `Outlet` / `Navigate`、hooks、loader / action / errorComponent、守卫、invalidate / prefetch、SSR 与水合            |
| `@kikojs/hmr`      | `@kikojs/hmr`、`/client`、`/server`、`/transform`、`/watcher`、`/bun`、`/vite`、`/node` | HMR 运行时 + 独立 `/hmr` 端点（SSE / WebSocket，Fetch API 无关框架）+ 通用改写 / watcher + Bun、Vite 与 Node 接入入口，`@kikojs/dom/hmr` 为 DOM 接线层 |
| `@kikojs/app`      | `@kikojs/app`                                                                           | 全栈请求运行时 `createRequestHandler`（SSR + 路由数据 / head / 状态码 / 安全头 / 错误页）+ `prerender` / `generateStatic`（SSG）                       |
| `@kikojs/cli`      | 可执行文件 `kiko`、`@kikojs/cli`                                                        | `kiko dev / build / start / generate / preview / check`；项目约定 `src/app.tsx` / `src/client.tsx` / `kiko.config.ts`                                  |
| `create-kiko`      | 可执行文件 `create-kiko`（`bun create kiko`）                                           | 脚手架：`ssr`（路由 + loader / action + 水合）与 `spa` 模板                                                                                            |
| `@kikojs/check`    | `@kikojs/check`、可执行文件 `kiko-check`                                                | 基于 oxc-parser 的 kiko 静态检查：React 习惯反例、信号 / 控制流 / store / 路由快照 / JSX 条件表达式等规则                                              |
| `@kikojs/devtools` | `@kikojs/devtools`                                                                      | 开发期自省：`/__kiko/*` JSON 端点、错误 / 失配收集、state / health、overlay 脚本与 MCP（Streamable HTTP）                                              |
| `@kikojs/testing`  | `@kikojs/testing`、`@kikojs/testing/setup`                                              | 无头测试：自动安装 happy-dom、`mount`、`renderHTML`、`hydrateStrict`、`tick` / `waitFor`、`fireEvent`                                                  |

`@kikojs/dom` **不依赖** `@kikojs/signal`——它自带一份薄薄的 signal-polyfill 封装，保持自包含。

`signal-polyfill` 是各包的 **peer dependency**（`bun add` / `npm install` 会自动装）；同一运行时里只能有一份实例，包入口加载时会用 `globalThis[Symbol.for("kiko:signal-polyfill")]` 检查，检测到重复副本会直接抛错（重复副本会让 watcher/effect 静默失效）。`@kikojs/hmr` 是 `@kikojs/dom` 的**可选 peer**（只有用 HMR 接线层时才需要）；`@kikojs/hmr` 的 `oxc-parser` 也是可选 peer（仅在 `@kikojs/hmr/transform` / 打包插件做模块改写时需要，首次调用时懒加载），`vite` 同样是可选 peer（仅使用 `@kikojs/hmr/vite` 时需要，`>= 5`）。`@kikojs/devtools` 运行时零框架依赖，`@kikojs/dom` / `@kikojs/router` / `@kikojs/signal` 是其可选 peer；`@kikojs/check` 使用 `oxc-parser`，`@kikojs/testing` 使用 `happy-dom`。

组件体内直接创建的 `effect` / `createResource` / `onCleanup` 归属当前组件 owner：`render` / `hydrate` 卸载、For 条目移除、Show 函数 children 换出或路由切换时自动释放（Show 静态 children / 静态 fallback 换出期间保留绑定、换回复用；函数 children / 函数 fallback 每次 `when` 通知重跑、换出即释放）。`onMount(fn)` 在渲染/插入栈之后的微任务运行，回调会重新进入所属 owner，因此其中创建的 `effect` / `createResource` / `onCleanup` 与返回的清理都随 owner 释放。异步回调（`await` 之后、事件处理器）里创建的 `effect` / `createResource` 不在组件 owner 内，需要自行调用返回的 `dispose()`；需要把 `await` 后的 effect 归属到原组件时，先用 `captureOwner()` 捕获 owner，再在回调里通过返回的执行器运行。SSR 渲染窗口内 `effect`、`createResource` 自动拉取与 `onMount` 均不执行；直接（非委托）事件监听器随节点清理一并移除。

## 行为要点

- **Show**：`when` 按 JS 真值判断（`NaN` / `0n` 为假）；`when` 必须是值或信号/响应式节点，传 getter 函数会报错。静态 children / fallback 换出时保留（绑定与副作用继续存活），换回复用；函数 children 与函数 fallback 在每次 `when` 通知时重跑，换出即释放；函数 fallback 收到当前假值。
- **For**：keyed 模式下 `item` 与 `index` 都是响应式访问器——可调用、可 `.get()`，也可直接 `{item}` / `{index}` 绑定；对象字段用 `computed(() => item().field)` 保持响应式。keyed 重复 key 抛 `TypeError`；非 keyed 的 `index` 在重排时也会响应式更新。
- **Signal / Store**：`Signal.State.set` **不支持函数式更新**——`sig.set(v => v + 1)` 会把函数本身存进信号，基于旧值请写 `sig.set(sig.get() + 1)` 或用 `computed`。store 节点可直接用于 JSX / `Show` / `For` / props（`isSignal` 识别），`.signal` / `.get()` 保留；初始输入会被深克隆（不会冻结调用方对象）；`ref()` 包裹的节点不参与信号追踪。不透明终结点（Map / Set / Date / 类实例、`ref()`）整体 `.get()` / `.set()`，带参 `.get(key)` / 多参 `.set(k, v)` 与 `delete store.x` 均抛 `TypeError`（不提供 `produce`）。
- **事件与 props**：委托 handler 的 `e.currentTarget` 是持有该 handler 的元素；`style` 支持 camelCase 与 `--custom-properties`；`dataset` 映射 `data-*`；`checked` / `selected` 走 IDL 属性并同步属性；`class` / `className` 接受字符串、数字、嵌套数组与 truthy-key 对象并在客户端 / SSR 归一化；`children` 支持 `Set` / Generator 等可迭代对象（普通对象 child 抛 `TypeError`）；`innerHTML` 是原始内容槽（声明即接管并忽略 children，SSR 不输出属性，内容不转义，XSS 责任在调用方）；自定义 `onMyEvent` 保留大小写并走直连监听；JSX 类型已补全表单 / 全局属性、无宽泛索引签名，可用模块增强扩展；`key` 已从 JSX 类型移除（kiko 不做 reconciliation）。
- **异步**：`Suspend` 支持嵌套在元素 / 数组里的异步组件（占位锚点原位替换、全部 settle 后整批换入、旧代际清理），reject 沿 owner 链交给最近的 `ErrorBoundary`（否则 `reportError` 并保留 fallback）；`ErrorBoundary` 捕获异步路径错误并支持 `reset` 重试；`captureOwner()` 用于 `await` 后回到原 owner。
- **路由数据**：路由 `action` 在 `router.submit` / `useSubmit` 时于 leaf 路由运行并重跑 loader；`useNavigation()` 区分 `loading` / `submitting`；`router.errors` + `errorComponent` / `useRouteError` 做错误态；`invalidate()` 原地重验证、`prefetch()` 做 fullPath 预取；未匹配 / `notFound()` 为 404。
- **生命周期**：`ref` 在子节点追加后、文档连接前触发；对象 ref 在卸载时清回 `null`；`onMount` 在微任务（post-render）运行。SSR 窗口内 `effect`、`createResource` 自动拉取与 `onMount` 跳过。
- **batch / createResource**：`batch()` 合并写入，刷新仍在微任务中（`batch()` 返回时副作用尚未同步执行）；`createResource` 的 `manual` 只关闭自动拉取，`autoDispose` 默认 `true`（仍随 owner 释放）。
- **路由快照**：`useParams()` / `useQuery()` 等字段读取是时点快照，需要响应式时用 `computed(() => useParams().id)`；快照本身可作为 `Show` / `For` / 绑定的响应式源。

## 快速开始

```bash
bun add @kikojs/signal @kikojs/dom
```

TSX 文件顶部加 `jsxImportSource` pragma（或在项目 tsconfig 设置）：

```tsx
/** @jsxImportSource @kikojs/dom */
import { createSignal } from "@kikojs/signal"
import { render } from "@kikojs/dom"

function App() {
  const count = createSignal(0)
  return <button onClick={() => count.set(count.get() + 1)}>{count}</button>
}

const dispose = render(<App />, document.getElementById("app")!)
```

`{count}` 直接把 `Signal.State` 放进子节点——kiko 为这个绑定建 watcher，点击后只更新该文本节点。

`@kikojs/signal` 与 `@kikojs/dom` 的 `createSignal` 行为一致：都参与 SSR 信号捕获/恢复与 HMR 复用，所以用 `@kikojs/signal` 创建状态的组件同样能被 SSR 序列化，并在水合时恢复。跨 async / 乱序创建的信号可传 `createSignal(initial, { key })` 获得稳定恢复身份（见[异步恢复设计](./docs/design/signal-restore-async.md)）。

### 全栈应用（CLI + SSR + SSG）

用 `create-kiko` 生成项目，或按约定手写 `src/app.tsx`（导出 `routes` / `render(router)`，可选 `document(ctx)` / `getStaticPaths()`）与 `src/client.tsx`（`createRouter` + `hydrate`）：

```bash
bun create kiko my-app            # ssr 模板（默认）；--template spa 为单页模板
cd my-app
bun install
bun run dev                       # http://localhost:3000；源码变化整页 reload + devtools 自省
bun run build                     # 客户端 -> dist/client（client-<hash>.js + manifest.json）
bun run generate                  # SSG：静态路由 ∪ getStaticPaths() -> dist/static
bun run start                     # 生产 SSR 服务 + dist/client 静态资源
bun run check                     # @kikojs/check 静态检查
```

- `@kikojs/app` 的 `createRequestHandler({ ...app })` 处理 GET/HEAD 页面 SSR：每请求独立 router + `withSSRRouter` + `renderToPage`，输出 `#root`、`#kiko-state`、`#kiko-router-data` 与带 hash 的 `clientEntry`；守卫 / loader 重定向返回 `302`，未匹配 / `notFound()` 返回 404，loader / 守卫 / 渲染错误返回 500，其它方法 405。`prerender` / `generateStatic` 用同一个 handler 生成与线上一致的静态页（仅写 2xx，目录式路径映射）。
- `kiko dev` 是**整页 reload**（SSE `/__kiko/hmr`）；需要组件级状态保留热替换时仍使用 `@kikojs/hmr` 的 Bun / Vite / Node 接入（见下文 HMR 与 `skills/kiko/hmr`）。`kiko dev` 会自动接入 `@kikojs/devtools` 并注入错误浮层 / `window.__kikoReportMismatch`（客户端在 `hydrate` 的 `onMismatch` 里转发即可上报失配）。
- `@kikojs/devtools` 只在开发/测试启用，切勿暴露公网（无鉴权 + 宽松 CORS）：`GET /__kiko/inspect|routes|errors|mismatches|state|health`、`GET /__kiko/overlay.js`、`POST /__kiko/errors|mismatches` 与 `POST /__kiko/mcp`（MCP Streamable HTTP，`.mcp.json` 配 `{ "type": "http", "url": "http://localhost:3000/__kiko/mcp" }`）；工具包括 `get_routes` / `get_errors` / `get_hydration_mismatches` / `get_ssr_state` / `get_health` 及按 state 出现的 `get_component_tree` / `get_signal_graph`。
- 文档：[文档站工具链页](./docs/tooling.html)、[`packages/app/README.md`](./packages/app/README.md)、[`packages/cli/README.md`](./packages/cli/README.md)、[`packages/devtools/README.md`](./packages/devtools/README.md)。

### 测试与静态检查

```bash
bun add -D @kikojs/testing @kikojs/check
bunx kiko-check src                # 或 kiko check（CLI 内已委托 @kikojs/check）
```

```tsx
/** @jsxImportSource @kikojs/dom */
import { createSignal } from "@kikojs/dom"
import { mount, fireEvent, tick, cleanupTestDOM } from "@kikojs/testing"

const handle = mount(() => {
  const count = createSignal(0)
  return <button onClick={() => count.set(count.get() + 1)}>count: {count}</button>
})
fireEvent(handle.query("button")!, "click")
await tick()
handle.dispose()
cleanupTestDOM()
```

`@kikojs/testing` 导入即幂等安装 happy-dom（也可用 `@kikojs/testing/setup` preload），提供 `mount`、`renderHTML`（默认保留 marker，可选 `normalizeMarkers`）、`hydrateStrict`（捕获 `onMismatch` / `console.error` / `reportError` 中的 `[kiko hydrate]` 与信号数量/类型失配，默认抛结构化 `HydrateStrictError`）、`tick` / `flush`、`waitFor` / `waitForText`、`fireEvent`。`@kikojs/check` / `kiko-check` 用 AST 低误报地捕获 React 习惯在 kiko 中的静默失效（hook、`key` prop、函数式 `set`、`when={() => ...}`、JSX 条件表达式、`store.x = v`、路由快照直接取字段等）；`--json` 输出 `{ diagnostics, files, errorCount, warningCount }`，退出码 0 / 1 / 2。详见 [`packages/testing/README.md`](./packages/testing/README.md) 与 [`packages/check/README.md`](./packages/check/README.md)。

### 热更新（HMR）

HMR 的通信层是一个**独立端点**：客户端连到 `/hmr`（路径可配置），通过 **SSE 或 WebSocket** 接收更新。核心 Hub 只依赖 Fetch API（`Request` / `Response` / `ReadableStream`），不解析路由、不依赖框架，Bun / Deno / Cloudflare Workers / Node 18+ 都能接入；更新事件由宿主 `publish()` 推入。

Bun 全栈 dev server（`Bun.serve` + `development: { hmr: true }`）下，先在 `bunfig.toml` 启用打包插件：

```toml
[serve.static]
plugins = ["@kikojs/hmr/bun"]
```

再把 `createBunHmr` 的 fetch / websocket 入口接进 `Bun.serve`（`watch` 打开后自动监听文件变化）：

```ts
import { createBunHmr } from "@kikojs/hmr/bun"

const hmr = createBunHmr({ watch: ["src"] })

Bun.serve({
  fetch: (request, server) =>
    hmr.fetch(request, server) ?? new Response("Not Found", { status: 404 }),
  websocket: hmr.websocket,
})
```

插件把顶层组件改写为注册表包装，注入 `import.meta.hot` 粘合与端点登记（生产构建自动消除）。编辑组件文件：组件用新实现重跑、DOM 原位换入；组件内部信号按创建序恢复旧值，模块级信号直接复用旧信号对象——状态不丢（`@kikojs/signal` 与 `@kikojs/dom` 的 `createSignal` 都参与该机制）。没有 `import.meta.hot` 的宿主则由端点驱动按模块 URL 重新导入。两个可直接运行的完整演示：纯前端 SPA（`examples/hmr-spa`，`bun run dev`，默认 3003；只有浏览器侧热替换）与全栈（`examples/hmr-fullstack`，`bun run dev`，默认 3004；客户端热替换 + `bun --hot` 服务端软重载 + `/hmr` 广播整页刷新）。API 参考见[文档站 HMR 页](./docs/src/pages/hmr.tsx)。

Node 接入复用同一套通用代码（协议 / Hub / 客户端 / `@kikojs/hmr/transform` / `@kikojs/hmr/watcher`）：

```ts
import { createServer } from "node:http"
import { createNodeHmr, toNodeListener } from "@kikojs/hmr/node"

const hmr = createNodeHmr({ watch: ["src"] })
createServer(toNodeListener(hmr)).listen(3000)
// 可选：wss.on("connection", socket => hmr.bindSocket(socket))
```

Vite 开发服务器使用 `@kikojs/hmr/vite` 插件（安装可选 peer `oxc-parser` 与 `vite`）：

```ts
import { defineConfig } from "vite"
import { kikoHmr } from "@kikojs/hmr/vite"

export default defineConfig({
  plugins: [kikoHmr()],
})
```

插件只在 dev server（`apply: "serve"`）生效，在 Vite 内置 TSX 转译之前（`enforce: "pre"`）改写项目根内的顶层组件，注入 `import.meta.hot.accept` 自接受粘合：组件由 Vite 自带 HMR 重新求值后交给 kiko 注册表原位热替换，组件内部与模块级信号状态保留。同时自动把独立 `/hmr` 端点挂到 Vite 中间件（默认 `/hmr`，传 `path: false` 关闭并跳过端点客户端登记）；只改写 Vite `root` 内源码，`node_modules` 与根外的 monorepo 框架源码保持原样。

### 结合 Tailwind CSS 使用

kiko 的 JSX 输出真实 DOM 与原生 `class` 属性，配合 Tailwind CSS v4 不需要适配层：`class` / `className` 等价，既能写静态工具类，也能绑定 signal / `computed`（更新时只改属性，组件体不重跑）。推荐 Vite 接入：

```bash
bun add -D tailwindcss @tailwindcss/vite @kikojs/hmr oxc-parser
```

```ts
import { defineConfig } from "vite"
import tailwindcss from "@tailwindcss/vite"
import { kikoHmr } from "@kikojs/hmr/vite"

export default defineConfig({
  plugins: [kikoHmr(), tailwindcss()],
})
```

CSS 入口写 `@import "tailwindcss";` 并在应用入口 `import "./style.css"`；Tailwind v4 默认自动扫描项目源码，无需 `tailwind.config.js`。几个常见陷阱：

- **动态拼接类名不会被扫描**：`` `bg-${tone}-500` `` 这类运行时拼接不会生成样式；用完整类名字符串的查表映射（在 `computed` 中返回），或用 `@source` 补充扫描目录 / `@source inline("...")` 显式生成类名。
- **`@apply` 不能写进 kiko 的 `<style>`**：kiko 的 `<style>` 内容是运行时 JS 字符串，不经过 Vite / Tailwind 处理；`@apply` 写在 CSS 文件里，`<style>` 中写普通 CSS 或直接用工具类。
- **层叠顺序**：Tailwind v4 工具类位于 `@layer utilities`，kiko `<style>`（`adoptedStyleSheets`）是未分层样式，同属性上未分层规则优先；需要让工具类覆盖自定义样式时，把自定义 CSS 放进 CSS 文件的 `@layer components`，或避免在 `<style>` 中声明同一属性。
- **不用 Vite 时**：Bun 内置打包器不解析 Tailwind 指令，用 `@tailwindcss/cli` 单独编译 CSS（`bunx @tailwindcss/cli -i src/style.css -o dist/style.css --watch`），或以 `bunx --bun vite` 运行 Vite。

SSR / SSG 同样适用：`class` 是普通 DOM 属性，服务端序列化与水合一致，只需在页面中引入编译后的 Tailwind CSS。完整说明与代码片段见[文档站指南「结合 Tailwind CSS」](./docs/src/pages/guide.tsx)。

## 示例

| 示例                     | 说明                                                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `examples/basic`         | 计数器，Bun bundler + 开发服务器                                                                                   |
| `examples/spa`           | 单页应用：dom + signal + router（含教程）                                                                          |
| `examples/htm`           | `dom` / `htm` 标签模板运行时（无构建 JSX）                                                                         |
| `examples/react-portal`  | ReactPortal 桥接 React 组件                                                                                        |
| `examples/ssr`           | 全栈 Bun 服务端渲染 + 客户端水合                                                                                   |
| `examples/hmr-spa`       | 纯前端 SPA 热更新：组件原位替换 + 状态保留，`bun run dev`                                                          |
| `examples/hmr-fullstack` | 全栈热更新：客户端热替换 + 服务端软重载 + `/hmr`，`bun run dev`                                                    |
| `examples/fullstack`     | 全栈应用：`kiko dev / build / start / generate / preview / check`（loader / action / SSR / 水合 / SSG / devtools） |

## 文档

访问项目官网：**https://kiko-js.github.io/kiko/**

官网源码位于 `docs/`（静态 HTML 入口 + `src/pages` 中由 kiko 客户端渲染的页面，含 `guide.html` / `tutorial.html` / `signal.html` / `dom.html` / `router.html` / `hmr.html` / `tooling.html` / `examples.html` / `api.html`），由 GitHub Actions 构建并部署到 GitHub Pages。

设计与实现边界记录在 [`docs/design/`](./docs/design/)（含 [`productivity-loop.md`](./docs/design/productivity-loop.md)：全栈工具链、check / devtools / testing、路由数据闭环与异步正确性）；各包细节以 `packages/*/README.md` 与文档站为准。

## AI Agent 与 Skills

仓库以 [Agent Skills](./skills/kiko/SKILL.md) 格式维护 kiko 的使用技能，供 AI 编程代理在生成或修改 kiko 代码前加载：

- 入口是 [`skills/kiko/SKILL.md`](./skills/kiko/SKILL.md)；先读它，再按其中的 Quick Decision Tree 进入子技能：`signals` / `store` / `async` / `dom-rendering` / `control-flow` / `ssr` / `router` / `hmr` / `testing` / `app` / `check`（路径为 `skills/kiko/<name>/SKILL.md`）。
- 技能内容与当前实现保持同步，覆盖 API 语义、生命周期归属、SSR / 水合边界、路由数据层、React 习惯反例与常见陷阱；改动行为、文档或示例时请同步更新对应 skill。
- 给 agent 的工具入口：静态检查用 `kiko-check` / `kiko check`（`--json` 可机读，规则见 `skills/kiko/check`）；开发期自省与 AI 工具可通过 `kiko dev` 暴露的 `__kiko/*` 端点与 `/__kiko/mcp`（Streamable HTTP）读取路由 / 错误 / 水合失配 / SSR state。

可以直接给 AI agent 这样的提示：

> 修改任何 kiko 相关代码或示例前，先读取 `skills/kiko/SKILL.md`，再按任务加载对应子技能；以 skill 中的语义和陷阱为准，并用 `kiko-check` 与 `@kikojs/testing` 验证。

在其它项目中使用时，可以让 agent 直接读取本仓库的 `skills/kiko/SKILL.md`，或把 `skills/kiko/` 复制 / 链接到 agent 支持的 skills 目录（frontmatter 名称：`kiko` 与 `kiko/<name>`，`requires` 声明前置技能）。

## 开发

```bash
bun install             # 安装依赖（workspaces：packages/*、examples/*、docs）
bun run build           # 构建全部工作区包到 dist/（JS + .d.ts 声明）
bun run typecheck       # 全部包 tsconfig typecheck（含 examples）
bun run docs:typecheck  # 文档站页面与 snippets 类型检查
bun run test            # 全量测试（先 `bun run build`）
bun run lint            # oxlint
bun run check           # kiko 静态检查（kiko-check 规则，诊断 React 惯用写法/静默失效）
bun run fmt             # oxfmt 格式化
bun run site:build      # 构建文档站（会先自动构建）
```

> 包的入口在发布时指向 `dist/` 打包产物，因此运行测试、示例或文档站前需要先构建：`bun run site:build` 会通过 `presite:build` 钩子自动构建，但 `bun run test` 不会——请先执行 `bun run build`。`@kikojs/testing` 可在源码测试中直接使用（`bun test --isolate`）；各新包的构建/测试命令见对应 `packages/*/README.md`。

## 许可证

MIT
