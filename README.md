# kiko

一个基于 [signal-polyfill](https://github.com/nicolo-ribaudo/signal-polyfill)（TC39 Signals 提案的 polyfill）构建的细粒度响应式 DOM 库。JSX 直接编译为真实 DOM 节点，组件函数只执行一次；信号变化只更新被读取到的那个节点。

> **项目状态**：kiko 目前处于**早期开发阶段**（`v0.0.1`），公共 API 尚未稳定，随时可能出现破坏性变更（breaking changes）。请将依赖锁定到具体版本，并在升级时留意变更说明。

> English version: [README.en.md](./README.en.md)

## 特性

- **无虚拟 DOM、无 diff**——JSX 编译为真实节点，响应式来自信号绑定。
- **细粒度响应式**——信号在 props / children 里按「读取点」建 watcher，精准更新对应节点；值解析为节点/数组时整棵子树替换。
- **标准信号接口**——所有信号都是标准 TC39 `Signal.State` / `Signal.Computed`，任何消费该接口的库都能直接使用。
- **SSR + 水合**——`@kikojs/dom/server` 输出字符串，客户端 `hydrate` 对齐既有 DOM。
- **作用域 CSS**——`<style>` 内联元素即作用域样式组件，Vue 风格 scoped css 而无需模板编译器。
- **控制流组件**——`Show` / `For` / `ErrorBoundary` / `Suspend` / `lazy`。
- **React 桥接**——`ReactPortal` 把 React 组件嵌进 kiko 树。
- **HMR 热更新**——React Fast Refresh 语义：组件原位热替换，组件内部与模块级信号状态保留（`@kikojs/hmr/bun` 插件）。

## 包

| 包               | 入口                                                                           | 作用                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@kikojs/signal` | `@kikojs/signal`                                                               | `createSignal` / `computed` / `effect` / `batch` / `untrack` / `on` / `createStore` / `createResource` / `createEmitter`                             |
| `@kikojs/dom`    | `@kikojs/dom`、`@kikojs/dom/jsx-runtime`、`@kikojs/dom/server`                 | JSX 工厂、`render` / `hydrate`、控制流组件、`lazy`、`Style`、`createPortal`、SSR 入口                                                                |
| `@kikojs/router` | `@kikojs/router`                                                               | `createRouter`、`Router` / `Link` / `Outlet` / `Navigate`、hooks、守卫                                                                               |
| `@kikojs/hmr`    | `@kikojs/hmr`、`/client`、`/server`、`/transform`、`/watcher`、`/bun`、`/node` | HMR 运行时 + 独立 `/hmr` 端点（SSE / WebSocket，Fetch API 无关框架）+ 通用改写 / watcher + Bun 与 Node 两个接入入口，`@kikojs/dom/hmr` 为 DOM 接线层 |

`@kikojs/dom` **不依赖** `@kikojs/signal`——它自带一份薄薄的 signal-polyfill 封装，保持自包含。

`signal-polyfill` 是各包的 **peer dependency**（`bun add` / `npm install` 会自动装）；同一运行时里只能有一份实例，包入口加载时会用 `globalThis[Symbol.for("kiko:signal-polyfill")]` 检查，检测到重复副本会直接抛错（重复副本会让 watcher/effect 静默失效）。`@kikojs/hmr` 是 `@kikojs/dom` 的**可选 peer**（只有用 HMR 接线层时才需要）；`@kikojs/hmr` 的 `oxc-parser` 也是可选 peer（仅在 `@kikojs/hmr/transform` / Bun 插件做模块改写时需要，首次调用时懒加载）。

组件体内直接创建的 `effect` / `createResource` / `onCleanup` 归属当前组件 owner：`render` / `hydrate` 卸载、For 条目移除、Show 函数 children 换出或路由切换时自动释放（Show 静态 children 换出期间保留绑定、换回复用）。`hydrate()` 的失配策略、依赖模型等升级注意事项见[更新说明](https://kiko-js.github.io/kiko/changelog.html)。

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

插件把顶层组件改写为注册表包装，注入 `import.meta.hot` 粘合与端点登记（生产构建自动消除）。编辑组件文件：组件用新实现重跑、DOM 原位换入；组件内部信号按创建序恢复旧值，模块级信号直接复用旧信号对象——状态不丢。没有 `import.meta.hot` 的宿主则由端点驱动按模块 URL 重新导入。两个可直接运行的完整演示：纯前端 SPA（`examples/hmr-spa`，`bun run dev`，默认 3003；只有浏览器侧热替换）与全栈（`examples/hmr-fullstack`，`bun run dev`，默认 3004；客户端热替换 + `bun --hot` 服务端软重载 + `/hmr` 广播整页刷新）。API 参考见[文档站 HMR 页](./docs/src/pages/hmr.tsx)。

Node 接入复用同一套通用代码（协议 / Hub / 客户端 / `@kikojs/hmr/transform` / `@kikojs/hmr/watcher`）：

```ts
import { createServer } from "node:http"
import { createNodeHmr, toNodeListener } from "@kikojs/hmr/node"

const hmr = createNodeHmr({ watch: ["src"] })
createServer(toNodeListener(hmr)).listen(3000)
// 可选：wss.on("connection", socket => hmr.bindSocket(socket))
```

## 示例

| 示例                     | 说明                                                            |
| ------------------------ | --------------------------------------------------------------- |
| `examples/basic`         | 计数器，Bun bundler + 开发服务器                                |
| `examples/spa`           | 单页应用：dom + signal + router（含教程）                       |
| `examples/htm`           | `dom` / `htm` 标签模板运行时（无构建 JSX）                      |
| `examples/react-portal`  | ReactPortal 桥接 React 组件                                     |
| `examples/ssr`           | 全栈 Bun 服务端渲染 + 客户端水合                                |
| `examples/hmr-spa`       | 纯前端 SPA 热更新：组件原位替换 + 状态保留，`bun run dev`       |
| `examples/hmr-fullstack` | 全栈热更新：客户端热替换 + 服务端软重载 + `/hmr`，`bun run dev` |

## 文档

访问项目官网：**https://kiko-js.github.io/kiko/**

官网源码位于 `docs/`（静态 HTML，含 `guide.html` / `tutorial.html` / `signal.html` / `dom.html` / `router.html` / `hmr.html` / `changelog.html` / `examples.html` / `api.html`），由 GitHub Actions 构建并部署到 GitHub Pages。更新说明（与上一次发布版本的破坏性变更、新功能与升级步骤）见 [changelog.html](https://kiko-js.github.io/kiko/changelog.html)。

## 开发

```bash
bun install          # 安装依赖（workspaces：packages/*、examples/*、docs）
bun run build        # 构建四个包到 dist/（JS + .d.ts 声明）
bun run test         # 全量测试（先 `bun run build`）
bun run lint         # oxlint
bun run fmt          # oxfmt 格式化
bun run site:build   # 构建文档站（会先自动构建）
```

> 包的入口在发布时指向 `dist/` 打包产物，因此运行测试、示例或文档站前需要先构建：`bun run site:build` 会通过 `presite:build` 钩子自动构建，但 `bun run test` 不会——请先执行 `bun run build`。

## 许可证

MIT
