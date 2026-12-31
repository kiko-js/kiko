---
name: kiko
description: >-
  kiko 是一个构建于 signal-polyfill（TC39 Signals）之上的细粒度响应式 DOM 库：
  无虚拟 DOM、无 diff，JSX 编译为真实 DOM 节点，组件函数只执行一次（惰性物化），
  信号变化只更新被读取到的节点。提供 @kikojs/signal（信号 / store / resource / emitter）、
  @kikojs/dom（JSX / 渲染 / 控制流 / SSR 与水合 / 生命周期）、@kikojs/router（路由 /
  loader / action / head / 守卫 / 错误态 / invalidate / prefetch）、@kikojs/hmr（独立 /hmr
  端点 + Bun/Vite/Node 接入的热更新），以及全栈工具链 @kikojs/app（SSR / SSG）、
  @kikojs/cli（kiko 命令）、create-kiko、@kikojs/devtools（/__kiko/* 自省 + MCP）、
  @kikojs/check（静态检查）与 @kikojs/testing（无头测试）。
  本技能是所有 kiko 技能的入口，先读本文件，再按需进入子技能。
type: core
library: kiko
library_version: monorepo (packages/signal, packages/dom, packages/router, packages/hmr, packages/app, packages/cli, packages/create-kiko, packages/devtools, packages/check, packages/testing)
---

# Kiko

kiko 把响应式状态（signal）直接绑到真实 DOM 节点上：没有虚拟 DOM 与协调过程，组件函数只执行一次，信号变化时只更新被读取到的那个节点。核心库 + 全栈工具链共同构成使用面：

| 包                 | 入口                                                                                    | 作用                                                                                                                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@kikojs/signal`   | `@kikojs/signal`                                                                        | `createSignal` / `computed` / `effect` / `batch` / `untrack` / `on` / `onCleanup` / `watchValue` / `createStore` / `ref` / `createResource` / `createEmitter` / `createWatcher`      |
| `@kikojs/dom`      | `@kikojs/dom`、`/server`、`/hmr`、`/hydrate`、`/jsx-runtime`、`/react-portal`           | JSX 工厂、`render` / `hydrate`、`onMount`、`captureOwner`、控制流 `Show`/`For`/`ErrorBoundary`/`Suspend`/`NoSSR`、`lazy`/`realize`、`Style`、`createPortal`、`ReactPortal`、SSR 入口 |
| `@kikojs/router`   | `@kikojs/router`、`/server`                                                             | `createRouter`、`Router`/`Link`/`Outlet`/`Navigate`、hooks、loader / action / errorComponent、head、守卫、invalidate / prefetch、`withSSRRouter`                                     |
| `@kikojs/hmr`      | `@kikojs/hmr`、`/client`、`/server`、`/transform`、`/watcher`、`/bun`、`/vite`、`/node` | HMR 运行时 + 独立 `/hmr` 端点（SSE / WebSocket，纯 Fetch API）+ 通用改写 / watcher + Bun、Vite 与 Node 接入入口（`@kikojs/dom/hmr` 为 DOM 接线层）                                   |
| `@kikojs/app`      | `@kikojs/app`                                                                           | `createRequestHandler`（SSR + 路由数据 / head / 状态码 / 安全头 / 错误页 / devtools 接线）+ `prerender` / `generateStatic`（SSG）                                                    |
| `@kikojs/cli`      | 可执行文件 `kiko`、`@kikojs/cli`                                                        | `kiko dev/build/start/generate/preview/check`；项目约定 `src/app.tsx` / `src/client.tsx` / `kiko.config.ts`                                                                          |
| `create-kiko`      | 可执行文件 `create-kiko`（`bun create kiko`）                                           | 脚手架：`ssr`（路由 + loader / action + 水合）与 `spa` 模板                                                                                                                          |
| `@kikojs/devtools` | `@kikojs/devtools`                                                                      | 开发期 `/__kiko/*` 端点（inspect/routes/errors/mismatches/state/health/overlay）+ MCP（Streamable HTTP）                                                                             |
| `@kikojs/check`    | `@kikojs/check`、可执行文件 `kiko-check`                                                | 基于 oxc-parser 的 kiko 静态检查（React 习惯反例 / 信号 / 控制流 / store / 路由快照 / JSX 条件表达式）                                                                               |
| `@kikojs/testing`  | `@kikojs/testing`、`@kikojs/testing/setup`                                              | 无头测试：自动 happy-dom、`mount`、`renderHTML`、`hydrateStrict`、`tick` / `waitFor`、`fireEvent`                                                                                    |

`@kikojs/dom` **不依赖** `@kikojs/signal`——它自带一份薄薄的 signal-polyfill 封装（只导出 `createSignal` / `isSignal` / `createWatcher`）。信号统一为标准 TC39 `Signal.State` / `Signal.Computed`，任何消费该接口的库都可直接使用。

**统一响应式节点**：除标准信号外，`createStore` 节点、`For` 的 `item`/`index` 访问器与路由 `ReactiveSnapshot` 都带 `Symbol.for("kiko.reactive-node")` 品牌，`isSignal` 识别它们，可直接用于 JSX / `Show` / `For` / props / `watchValue`。`MaybeSignal<T>`、`ReactiveAccessor<T>`、`Renderable` 等类型从 `@kikojs/dom` 导出。

## 安装与 JSX 配置

```bash
bun add @kikojs/signal @kikojs/dom
```

TSX 文件顶部加 pragma（或项目 tsconfig 设 `jsxImportSource`）：

```tsx
/** @jsxImportSource @kikojs/dom */
import { createSignal } from "@kikojs/dom"
import { render } from "@kikojs/dom"

const count = createSignal(0)
const app = <button onClick={() => count.set(count.get() + 1)}>{count}</button>

render(app, document.getElementById("app")!)
```

`{count}` 直接把 `Signal.State` 放进子节点：kiko 为这个绑定建 watcher，信号变化只更新该文本节点。

## Sub-Skills

| 任务                                                                                                        | 子技能               |
| ----------------------------------------------------------------------------------------------------------- | -------------------- |
| 信号基础：createSignal / computed / effect / batch / untrack / on / onCleanup / watchValue / createWatcher  | `kiko/signals`       |
| 细粒度响应式对象：createStore / ref / 代理读写 / .signal 桥接                                               | `kiko/store`         |
| 异步与事件：createResource / createEmitter                                                                  | `kiko/async`         |
| JSX 渲染：jsx 工厂 / render / hydrate / createPortal / ReactPortal / ref / onMount / Style / children 检查  | `kiko/dom-rendering` |
| 控制流：Show / For / ErrorBoundary / Suspend / NoSSR / lazy                                                 | `kiko/control-flow`  |
| SSR 与水合：@kikojs/dom/server / renderToPage / renderToStreamPage / withSSRScope / hydrateStrict / app     | `kiko/ssr`           |
| 路由：createRouter / Router / Link / Outlet / hooks / loader / action / head / 守卫 / 错误态 / keepAlive    | `kiko/router`        |
| 热更新：@kikojs/hmr / 独立端点 / Bun、Vite 与 Node 接入 / 状态保留                                          | `kiko/hmr`           |
| 测试：@kikojs/testing / mount / renderHTML / hydrateStrict / tick / waitFor / fireEvent / happy-dom preload | `kiko/testing`       |
| 全栈：@kikojs/app / @kikojs/cli / create-kiko / devtools(MCP) / SSG / 项目约定                              | `kiko/app`           |
| 静态检查：kiko-check / 规则表 / React 习惯反例 / --json / 退出码                                            | `kiko/check`         |

## Quick Decision Tree

```
需要响应式状态（变量、派生、副作用、批量、依赖辅助）？
  → kiko/signals

需要一个深层嵌套、按属性响应式的状态对象？
  → kiko/store

需要异步拉取数据（loading/error/data）或类型化事件总线？
  → kiko/async

需要把 JSX 挂到 DOM、处理属性/事件/ref/onMount、门户、样式、React 桥接？
  → kiko/dom-rendering

需要条件渲染、列表、错误边界、异步组件/懒加载、SSR 抠洞？
  → kiko/control-flow

需要服务端渲染字符串/流 + 客户端水合 + 信号状态下发？
  → kiko/ssr

需要声明式路由 / 导航 / loader / head / 守卫 / 离屏保留 / URL 状态？
  → kiko/router

需要开发期热更新（组件原位替换、状态保留）？
  → kiko/hmr

需要搭建/运行全栈应用（CLI dev/build/start/generate/preview、SSR/SSG、devtools、MCP）？
  → kiko/app

需要写测试（mount / SSR 快照 / 严格水合断言 / 事件与等待）？
  → kiko/testing

需要静态检查 React 习惯反例 / 用 kiko-check 做 CI 门禁？
  → kiko/check
```

## 跨包关键概念

- **组件体惰性物化**：无 re-render 循环。`function App() { return <div>{x}</div> }` 只跑一次；`jsx(组件)` 返回待物化占位，组件体在消费点（render / 父元素 children / 控制流分支 / 水合采纳）执行。未展示分支不执行。`realize(lazy)` 显式物化且**按占位对象缓存**（同一占位重复 realize 返回同一批节点，组件体不会跑第二次）。
- **`Signal.State` 是标准接口**：`s.get()` 读、`s.set(v)` 写；**不支持函数式更新**——`s.set(v => v + 1)` 会把函数本身存进信号。基于旧值更新请写 `s.set(s.get() + 1)`，派生值用 `computed`。`computed(fn)` 返回只读 `Signal.Computed`（内部写信号会抛错）。`createSignal` 在 `@kikojs/signal` 与 `@kikojs/dom` 行为一致，都参与 SSR 信号捕获/恢复与 HMR 复用；跨 async / 乱序恢复传 `createSignal(initial, { key })`（key 在一次捕获/页面内唯一）。
- **`render()` / `hydrate()` 返回 `dispose`**：root 可接受节点、片段、数组、信号、响应式节点或 thunk（`() => <App />`）。`render` 卸载时清理 watcher、事件监听与清理回调；重复挂载到同一容器会先拆除旧树；`render` 会清空整个 `container.innerHTML`。`hydrate` 不清空 `innerHTML`。
- **生命周期归属**：组件体内直接创建的 `effect` / `createResource` / `onCleanup` / `onMount` 归当前组件 owner；`render`/`hydrate` 卸载、`For` 条目移除、`Show` 函数分支换出、路由切换时自动释放。异步回调（`await` 之后、事件处理器）里创建的副作用不在 owner 内，需自行 `dispose()`；要在 `await` 后归属原组件，先用 `captureOwner()` 捕获 owner，再在续体里通过返回的执行器运行。
- **一次性取值 vs 响应式绑定**：放进 JSX / 传给 `Show`/`For` / 在 `computed`/`effect` 内读取才建立订阅；`.get()` 出现在组件体顶层、`if` 条件或普通表达式里都只是一次快照（组件不会再跑）。路由快照的字段访问（`useParams().id`）同样是时点快照，需用 `computed(() => useParams().id)` 才响应式。
- **SSR 一句话入口**：`renderToPage(() => <App/>)` 返回 `{ html, stateScript }`（内部含请求作用域 + 信号捕获）；流式整页用 `renderToStreamPage`。客户端 `hydrate(() => <App/>, el)` 自动读取页面内 `<script id="kiko-state">` 恢复信号，无需额外调用。
- **SSR 窗口跳过副作用**：服务端渲染窗口内 `effect`、`createResource` 自动拉取与 `onMount` 不执行；需要服务端数据时用 `createResource({ manual: true })` + `load()` 或路由 loader。
- **SSR / 水合 / JSX 对齐**：`class`/`className` 接受字符串、数字、嵌套数组与 truthy-key 对象并在双端归一化；`children` 支持 `Set`/Generator 等可迭代对象（普通对象 child 抛 `TypeError`）；`innerHTML` 是原始内容槽（声明即接管并忽略 children，SSR 不输出属性、内容不转义，XSS 责任在调用方）；自定义 `onMyEvent` 保留大小写并走直连监听；`key` 仍在 JSX 类型外，扩展自定义标签/属性用模块增强。
- **异步与错误边界**：`Suspend` 支持嵌套在元素/数组里的异步组件（占位锚点原位替换、全部 settle 后整批换入、旧代际清理）；reject 沿 owner 链交给最近 `ErrorBoundary`，否则 `reportError` 并保留 fallback；`ErrorBoundary` 也捕获异步路径错误且可 `reset` 重试；`await` 之后需要回到原 owner 创建 effect 时用 `captureOwner()`。
- **路由数据层**：`loader` / `action` / `head` / `status` / `notFound` / `redirect` 之外，还有 `router.submit` / `useSubmit`、`useNavigation`、`actionData` / `actionError`、按深度记录且可由 `errorComponent` 渲染的 `router.errors`、`router.invalidate()` 与消耗式 `router.prefetch(to)`；`useSubmit`/`router.submit` 在 leaf action 后重跑 loader。
- **全栈与工具链**：`@kikojs/app` 的 `createRequestHandler({ ...app })` 做 GET/HEAD SSR 与响应语义（302/404/500/405），`prerender`/`generateStatic` 复用同一 handler 生成静态页；`kiko dev` 用 SSE 整页 reload（不是组件级 HMR），`kiko build/start/generate/preview/check` 覆盖生产链路；`@kikojs/devtools` 的 `/__kiko/*` 与无状态 MCP 仅在开发期使用；`@kikojs/testing` 提供 `mount` / `renderHTML` / `hydrateStrict` / `tick` / `waitFor` / `fireEvent`；`kiko-check` / `kiko check` 跑 AST 静态检查。

## 约束与陷阱

- `@kikojs/signal` 已**不再导出 `derived`**（旧别名已移除），请用 `computed`。
- **store 写入只能用 `.set()` / `.signal.set()`**：代理的 `set` trap 会抛 `TypeError`；`.get()` 返回 deepFreeze 只读快照。`createStore` 会深克隆初始普通容器（不冻结调用方对象）；数组支持索引与 `length.set(n)`，非索引 key 与 `push()` 等原生 mutator 会抛错。不透明终结点（Map / Set / Date / 类实例、`ref()`）不能按路径下钻：整体 `.get()` / `.set()`，带参 `.get(key)`、多参 `.set(k, v)` 与 `delete store.x` 均抛 `TypeError`；没有 `produce`。
- **`key` 已从 JSX 类型移除**（kiko 不做 reconciliation，运行时忽略）；列表复用请用 `For` 的 `getKey`。keyed `For` 出现重复 key 会在客户端 / 水合 / SSR 抛 `TypeError`。
- **普通函数不是值**：普通元素 / Fragment / `<style>` 的 children 槽位传普通函数会抛 `TypeError`；只有控制流组件接受渲染 thunk。`Show` 的 `when` / `For` 的 `each` 传 getter 函数也会抛错（传 signal / 响应式节点 / `computed`）。
- `<style>` 内联元素就是 `Style` 组件（默认作用域 CSS，`<style global>` 全局），见 `kiko/dom-rendering`。
- `@kikojs/dom/server` 的渲染函数接收 **thunk**：`renderToFragment(() => <App/>)`，不是节点本身。
- **并发 SSR 必须包 `withSSRScope`**（SSR 运行时与信号捕获槽位按请求隔离）；`renderToPage` / `renderToStreamPage` 已内含，直接调用 `renderToFragment`/`renderToStream` 时需自行包裹，否则并发请求的信号值会互相污染。
- **`hydrateWithState` 已移除**：状态恢复能力内置进 `hydrate()`（也接受显式 `options.state`）。
- `Router`/`Link` 的 **path/hash history 是客户端专用**（读取 `window`）。SSR 用 `createMemoryHistory` + `withSSRRouter`（`@kikojs/router/server`），渲染前 `await router.ready`；路由树水合已支持（`hydrate` 直接采纳 SSR 产物，见 `kiko/router`）。
- 守卫执行顺序：全局 `beforeEach` → 离开守卫 `beforeLeave`（子→父）→ 目标 `redirect` → 进入守卫 `beforeEnter`（父→子）。
- **`kiko dev` ≠ 组件级 HMR**：CLI dev 是 SSE 整页 reload；需要状态保留的组件热替换请用 `@kikojs/hmr` 的 Bun/Vite/Node 接入（`skills/kiko/hmr`）。`@kikojs/devtools` 无鉴权 + 宽松 CORS，只用于本地开发，不要把 `/__kiko/*` 暴露生产或写入密钥。
- **严格水合测试用 `hydrateStrict`**：`@kikojs/testing` 同时捕获 DOM `onMismatch` 与 `console.error` / `reportError` 的 `[kiko hydrate]` 及信号数量/类型失配，默认抛结构化 `HydrateStrictError`；全量收集可传 `strict: false`。`renderHTML` 默认保留 marker，归一化后的 HTML 不能回灌水合。

## React 习惯反例（会静默失效）

kiko 没有 re-render 循环，以下 React 习惯写法在 kiko 中通常**不报错但语义错误**，`@kikojs/check` / `kiko-check` 会静态提示（规则 code 见括号）：

| React 写法                                                                           | 在 kiko 中的问题                                                                                                | kiko 写法                                                                                                 |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `useState` / `useEffect` / `useMemo` / `useCallback` / `useRef` 等（`useReactHook`） | 不存在 hook 运行时，组件只执行一次                                                                              | `createSignal` / `computed` / `effect` / `onMount` / `onCleanup` / `createStore` / 模块级 signal          |
| `sig.set(prev => prev + 1)`（`signalSetUpdater`）                                    | `Signal.State.set` 直接存值，函数会被当值存进去                                                                 | `sig.set(sig.get() + 1)` 或 `computed(() => sig.get() + 1)`                                               |
| `<li key={id}>` / 列表 `key` prop（`keyProp`）                                       | kiko 不做 reconciliation，`key` 被忽略                                                                          | `<For each={items} getKey={i => i.id}>`                                                                   |
| `<Show when={cond.get() > 0}>` / `when={() => ...}`（`showForGetter` + 快照）        | getter 函数直接抛 `TypeError`；`.get()` 只是时点快照                                                            | `<Show when={count}>` 或 `when={computed(() => count.get() > 0)}`                                         |
| `<For each={() => items.get()}>`（`showForGetter`）                                  | 传 getter 函数抛 `TypeError`                                                                                    | `<For each={items}>`（signal / store 节点 / 数组）                                                        |
| `{cond && <X/>}` / `cond ? <A/> : <B/>`（`jsxConditional`）                          | 只在首帧求值一次，后续不更新                                                                                    | `<Show when={cond} fallback={<B/>}><A/></Show>`                                                           |
| `{items.get().map(i => <li>{i}</li>)}`                                               | 首帧生成静态节点，列表变化不更新                                                                                | `<For each={items}>{i => <li>{i}</li>}</For>`                                                             |
| `<div>{sig.get()}</div>`（`signalGetInJsx`）                                         | 属性/children 中 `.get()` 只是时点快照                                                                          | `<div>{sig}</div>`，派生逻辑放 `computed`                                                                 |
| 普通元素 children 传函数（`functionChildren`）                                       | 运行时抛 `TypeError`（普通函数不是值）                                                                          | 只有 `Show`/`For`/`ErrorBoundary`/`Suspend`/`NoSSR` 接受渲染 thunk；普通元素直接写 JSX/值                 |
| `useParams().id` / `useQuery().q` 直接读字段（`paramsSnapshot`）                     | 字段读取是时点快照                                                                                              | `computed(() => useParams().id)`，或把整个快照作为响应式源                                                |
| `store.user.name = v`（`storeDirectAssign`）                                         | store 代理不可变；直接赋值抛 `TypeError`；`push()` / `delete store.x` 运行时同样抛错（不保证被 check 静态识别） | `store.user.name.set(v)` / `store.items.set([...])` / 整体 `.set({...})`                                  |
| `useEffect(() => () => cleanup())` / 组件内建订阅                                    | 组件不重跑；卸载清理不归 React                                                                                  | `effect(() => { ...; onCleanup(cleanup) })`、`onMount`、`ref` 返回 cleanup；`await` 后用 `captureOwner()` |

其余陷阱：

- `Show`/`For` 的 `when`/`each` 传 plain function 运行时会抛 `TypeError`；`For` keyed 重复 key 三端（客户端/水合/SSR）都会抛。
- `ErrorBoundary` 的渲染 thunk children 每次依赖变化会重建组件；要保持组件只执行一次，用 JSX 占位 `<ErrorBoundary><Comp/></ErrorBoundary>`。
- `kiko` 没有 `useBlocker` / `router.block`；离开拦截用 `beforeLeave` / `beforeEach` 守卫。

## 参考实现

monorepo 含完整示例与文档：

- `examples/basic`、`examples/spa`（dom + signal + router 单页应用，对应 `docs/tutorial.html`）、`examples/htm`、`examples/react-portal`、`examples/ssr`（全栈 SSR + 水合 + NoSSR）、`examples/hmr-spa`（纯前端 SPA 热更新）、`examples/hmr-fullstack`（客户端热替换 + 服务端软重载）、`examples/fullstack`（CLI + `@kikojs/app` 的 loader / action / SSR / 水合 / SSG / devtools 全链路）
- `docs/` 文档站（`guide.html` / `tutorial.html` / `signal.html` / `dom.html` / `router.html` / `hmr.html` / `tooling.html` / `examples.html` / `api.html`），构建：`bun run docs/build.ts`
- `docs/design/` 设计记录（`client-first-ssr-audit.md`、`ai-ergonomics.md`、`productivity-loop.md`、`signal-state-json-contract.md` 等）
- 各包 README：`packages/{app,check,cli,create-kiko,devtools,dom,router,signal,testing}/README.md`（`hmr` 参考 `docs/src/pages/hmr.tsx` 与 `skills/kiko/hmr`）
