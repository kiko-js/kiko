---
name: kiko/ssr
description: >-
  @kikojs/dom/server 服务端渲染与水合：renderToPage（一句话：HTML + 信号状态脚本）、
  renderToStreamPage（流式整页 + 状态脚本）、renderToFragment / renderToStream（流式、
  AbortSignal）、withSSRScope（并发请求隔离）、信号捕获/序列化/恢复与 codec、
  客户端 hydrate 的自动状态恢复与对齐规则、SSR 跳过副作用、NoSSR、Style 的 SSR 限制；
  全栈请求运行时 @kikojs/app（createRequestHandler、SSR/SSG 语义、prerender/generateStatic）
  与 @kikojs/testing 的 renderHTML / hydrateStrict（marker 归一化、结构化失配断言）。
  参考全栈示例 examples/ssr 与 examples/fullstack。
type: sub-skill
library: kiko
requires:
  - kiko
  - kiko/dom-rendering
  - kiko/control-flow
---

# SSR 与水合（@kikojs/dom/server）

`@kikojs/dom/server` 是服务端渲染入口：**导入本模块即注册 SSR 字符串运行时**（显式副作用 `setSSRRuntime`）。组件代码仍从 `@kikojs/dom` 导入 `jsx`/控制流组件，运行时自动把它们切到字符串模式；客户端 bundle 不导入本模块，SSR 代码可 tree-shake 剔除。

## 推荐入口：renderToPage / renderToStreamPage

把「请求作用域 + 信号捕获 + 渲染 + 序列化状态」收进一次调用，顺序错一步就会静默丢状态，默认走它：

```tsx
/** @jsxImportSource @kikojs/dom */
import { renderToPage } from "@kikojs/dom/server"

const { html, stateScript } = await renderToPage(() => (
  <main>
    <p>{count}</p>
    <Show when={visible} fallback="empty">
      <For each={items}>{item => <li>{item}</li>}</For>
    </Show>
    <Suspend fallback={<p>加载中…</p>}>
      <Card />
    </Suspend>
  </main>
))

return new Response(`<div id="root">${html}</div>${stateScript}`, {
  headers: { "content-type": "text/html; charset=utf-8" },
})
```

需要片段或流式时才用底层原语：

```tsx
import {
  renderToFragment,
  renderToStream,
  renderToStreamPage,
  withSSRScope,
} from "@kikojs/dom/server"

const fragment = await renderToFragment(() => <App />) // Promise<string>，整棵树 resolve

const stream = renderToStream(() => <App />, { signal: req.signal }) // ReadableStream<string>
return new Response(stream, { headers: { "content-type": "text/html" } })

// 流式整页：同步骨架立即 flush，流末尾追加 kiko-state 状态脚本供 hydrate 自动恢复
const page = renderToStreamPage(() => <App />, { signal: req.signal })
```

- 渲染函数必须接收 **thunk**（`() => <App/>`）：SSR 要先装好当前请求作用域再执行组件。
- `renderToStream` / `renderToStreamPage` 的 TTFB 更低（同步骨架立即 flush，异步叶 resolve 后补发）；`options.signal` abort 后在下一个 await 边界停止并以 `signal.reason` 报错，不静默截断；`options.nonce` 传给替换脚本。
- 流式 `Suspend` 先输出 fallback 区段，迟到内容以 `<template data-kiko-suspend>` + 内联替换脚本在流末尾原位替换；水合端采纳 fallback 并剥离传输标记，再走客户端换入逻辑。
- **流式模式下 scoped `<Style>` 被丢弃并告警**（scope 属性无法回溯；不降级为全局以免泄漏）——需要 scoped CSS 请用 `renderToFragment`/`renderToPage` 或 `<Style global>`。

## 并发安全：withSSRScope

SSR 运行时与信号捕获/恢复槽位是进程级单实例。**并发 SSR（HTTP 服务每请求一段）必须各自包进 `withSSRScope`**，否则请求 A 的信号值会串进请求 B 的序列化载荷。可嵌套，内层继承外层。

```ts
import { withSSRScope, renderToFragment, startSignalCapture, serializeSignals } from "@kikojs/dom/server"

app.get("/", () =>
  withSSRScope(async () => {
    startSignalCapture()
    const html = await renderToFragment(() => <App />)
    const signals = serializeSignals()
    return page(html, signals)
  }),
)
```

`renderToPage` / `renderToStreamPage` 已内含 `withSSRScope` + 捕获，直接调用 `renderToFragment`/`renderToStream` 时需自行包裹。串行使用无需包裹。

## 全栈：@kikojs/app 与 prerender / SSG

`@kikojs/app` 的 `createRequestHandler(options)` 只处理 GET/HEAD 页面 SSR，把路由数据层 / head / 状态码与 `@kikojs/dom/server` 串起来（见 `kiko/app`）：

- 每请求 `createMemoryHistory` + `createRouter` + `await router.ready`，再 `withSSRRouter(router, () => renderToPage(() => render(router)))`；并发请求各自隔离。
- 响应语义：守卫 / loader 重定向 → `302 + Location`；未匹配 / `notFound()` → 404（路由 catch-all 走完整 app 树；无 catch-all 时用 `notFound(ctx)` / 内置 404 页）；loader / 守卫 / 渲染 / 自定义 `document` 抛错 → 500 错误页；其它方法 → 405 `Allow: GET, HEAD`。
- 默认 HTML 输出 `#root`、`#kiko-state`、`#kiko-router-data` 与 `clientEntry` module script；`document(ctx)` 可覆盖整页，`ctx` 提供 `html / head / stateScript / routerScript / status / title / clientEntry / nonce / request / url / path / router / dev`。
- `onError(error, ctx)` 覆盖 loader / 守卫 / 渲染 / 文档 / 非致命 `head` 上报；`devtools` 结构接线记录 error / state；`security` / `nonce` 生成安全头与严格 CSP；`headers` 最后应用。
- 服务端可在 `await router.ready` 后显式 `await router.submit(to, options)` 执行 action，再渲染页面（`useActionData()` 可取到数据）。

**SSG**：`prerender(options, paths?, opts?)` / `generateStatic` 对每条路径构造 `new Request(new URL(path, origin))` 交给同一个 request handler，因此静态产物与线上响应完全一致（状态、head、状态/路由脚本、`clientEntry`、nonce、headers）。自动枚举静态路由（跳过 `:param` / `*` / redirect）∪ `getStaticPaths()`；仅写 2xx 页面，目录式路径映射（`/` → `index.html`、`/about` → `about/index.html`、末段带扩展名原样）；`kiko generate` 即调用它。

## 测试：renderHTML / hydrateStrict（@kikojs/testing）

`@kikojs/testing` 用 happy-dom 跑无头测试（导入即幂等安装，或 `@kikojs/testing/setup` preload），SSR / 水合断言：

```ts
import { renderHTML, hydrateStrict, fireEvent, tick } from "@kikojs/testing"

const page = await renderHTML(() => <App />) // { html, stateScript }；默认 mode "page"
const result = await hydrateStrict(page, () => <App />, { stateScript: page.stateScript })
```

- `renderHTML(renderable, { mode?: "page" | "fragment", normalizeMarkers? })`：page 走 `renderToPage`（含 `stateScript`），fragment 走 `renderToFragment`（`stateScript` 为空）；**默认保留 kiko 注释 marker**，`normalizeMarkers: true` 仅用于可读快照，归一化后的 HTML 不可回灌水合。渲染窗口内临时换入/还原 SSR 运行时，避免污染同进程客户端渲染。
- `hydrateStrict(html | page, renderable, { state?, stateScript?, strict?, throwOnMismatch?, onMismatch?, tickRounds?, container? })`：`strict: true` 水合，收集 DOM `onMismatch`、`console.error` / `reportError` 中的 `[kiko hydrate]` 与信号恢复的数量 / 类型（顺序）失配；默认任何诊断都抛 `HydrateStrictError`（`mismatches` 结构化列表 + `html` 快照）。`throwOnMismatch: false` 仅收集不抛；`strict: false` 可继续收集全部 DOM 失配（默认 `recover: "warn"`）。同步水合后 `await tick()` 捕获 `onMount` / Suspend 迟到内容的失配。
- `mount` / `fireEvent` / `tick` / `flush` / `waitFor` / `waitForText` 见 `kiko/testing`。

## 信号序列化（SSR → 水合状态传递）

```tsx
// 服务端
import { renderToPage } from "@kikojs/dom/server" // stateScript 即 <script id="kiko-state" type="application/json">…</script>

// 客户端：hydrate 自动读取页面内 <script id="kiko-state"> 并恢复，无需额外调用
import { hydrate } from "@kikojs/dom"
hydrate(() => <App />, document.getElementById("root")!)
```

按端拆分的底层 API：

- server 入口：`startSignalCapture()` / `stopSignalCapture()` / `serializeSignals()`（envelope `{"v":1,"s":[...],"k"?:[...],"l"?:[...]}`；`k` 仅在有 keyed 信号时输出）/ `signalStateScript()` / `setSignalStateCodec()`
- 主入口（客户端）：`restoreSignals(state)` / `stopSignalRestore()` / `setSignalStateCodec()`；`hydrate(root, el, { state })` 可显式传入 envelope 或 JSON 字符串

限制与注意：

- 仅捕获**捕获窗口内**经 `createSignal` 创建的信号（下标 = 创建顺序）；`@kikojs/signal` 与 `@kikojs/dom` 的 `createSignal` **都**参与（`@kikojs/signal` 通过 `kiko:signal-hooks` 全局钩子接入，需在渲染前加载 `@kikojs/dom` 或其 server 入口）。`computed` 不捕获；模块级 signal（窗口外）不捕获；`createStore` 不参与信号捕获。
- **异步/乱序恢复用 key**：两端 `createSignal(initial, { key: "unique-key" })`——服务端把 key 写入 envelope 的 `k` 表，客户端按 key 优先恢复，未 key 信号仍按位置恢复并跳过已消费槽位；`await` 之后创建的 keyed 信号可在同步窗口关闭后迟到恢复。key 必须在一次捕获/页面内唯一；重复 key、重复消费 fail-fast；旧载荷（无 `k`）行为不变。未 key 的 async 信号仍无法恢复。
- **SSR 渲染窗口内 `effect`、`createResource` 自动拉取与 `onMount` 不执行**（`effect` 返回 no-op disposer）。需要服务端数据时在渲染前用 `createResource({ manual: true })` 显式 `load()` 并等待 `ready`，或使用路由 loader。
- 默认 JSON 语义：不支持 undefined/Date/Map/Set/类实例/循环引用（开发模式会 `console.error` 并在 envelope 标记）。需要类型保真时两端各注册一半 codec：

```ts
import { setSignalStateCodec } from "@kikojs/dom/server" // 客户端从 @kikojs/dom 导入
setSignalStateCodec({ encode: v => /* ... */, decode: v => /* ... */ })
```

- 请求态（cookie / 登录）：在外层读 `req.headers`，以 props 传进组件树；渲染期间创建的 `createSignal(会话初值)` 会被捕获，客户端水合后首帧即登录态。**请求相关状态不要放模块级 signal**（跨请求污染且不会被序列化）。
- 响应式节点（store 节点、`For` 访问器、路由快照）在 SSR 中按当前快照渲染；它们不是 `createSignal`，不进入信号捕获列表。

## 客户端水合

```tsx
import { hydrate } from "@kikojs/dom"

const stop = hydrate(() => <App />, document.getElementById("app")!) // root 可传节点或 thunk
// options.state：显式状态；options.strict：错位从 console.error 升级为 throw（测试/CI）
// options.recover："warn" | "client"（true/false 为别名；生产默认 "client" 静默重建）
// options.onMismatch：结构化失配诊断回调（生产静默回退时仍调用）
```

`hydrate` 需要 SSR 端输出可对齐，已处理的边界：

- **相邻文本合并**：SSR 端 `["count = ", count]` 的相邻文本会被 HTML 解析合并，水合端做前缀匹配 + `splitText` 保证「一个值 = 一个节点」。
- **Show 分支切换**：水合后的 children/fallback 是 PendingNode，信号驱动切换时重建；静态/函数分支语义与客户端一致。
- **For**：初次按游标采纳现有节点，此后与客户端共用同一 ForCore 引擎；keyed 重复 key 在水合端同样抛 `TypeError`；`item`/`index` 访问器与客户端同形。
- **ErrorBoundary**：静态采用；同步渲染错误或异步路径（Suspend reject）由边界接管，`reset` 重试。
- **Suspend / 未决 lazy**：水合端用异步探针遍历元素 / fragment 的 children（执行惰性组件体但**不消费游标**、不建 DOM）收集 promise；全部已 resolve 时直接采纳，未决时先采用既有节点、settle 后替换；迟到结果丢弃；流式 fallback 区段会被采纳。嵌套在元素 / 数组里的异步组件同样原位对齐。
- **innerHTML / 可迭代 children / class**：声明了 `innerHTML` 的元素由该 prop 接管内容槽（跳过 children 采纳与多余节点判定）；可迭代 children 与 class 数组/对象客户端与 SSR 输出一致。
- **信号值失配**：以客户端值回填并 `console.error("[kiko hydrate] text mismatch: ...")` 告警；`recover: "client"` 时用客户端重建/回填替换错位节点，生产环境静默。
- **多根 / 嵌套**：每个 `hydrate()` 根持有独立 `HydrateContext`（游标、`onHydrateCleanup`、严格模式与恢复策略、信号恢复槽位）。顺序水合多个 Islands 不会串扰；根内再调用 `hydrate()` 时，不传 `state` 就复用外层恢复窗口，显式传 `state` 则独立。仍在单个同步栈内完成，不能并发。
- **scoped CSS**：水合先扫描 SSR 已有的 `data-kiko-vN` 并把计数器推进到最大值，客户端后续 `<Style>` 不复用服务端 id；SSR Style 会校验并采纳。
- **生命周期**：组件体 / `onMount` 创建的 `effect` / `createResource` / `onCleanup` 随根 owner 释放；`hydrate` 返回的 disposer 清理本根。

## SSR 端行为速查

- 信号取当前快照（SSR 无响应式）；props / children 中的信号与响应式节点均支持。
- `Suspend` 等待 promise 后再输出；reject 时 `reportError` 并渲染 fallback；`lazy` 模块自然可用。字符串模式下若处于 `ErrorBoundary` 内，Suspend / 异步子组件的 reject 由最近边界接管并输出 boundary fallback；**流式模式下 ErrorBoundary 不包裹异步子树**（已 flush 内容无法撤回），异步 reject 仍回退 fallback + `reportError`。
- scoped `Style` 的 scope 属性挂到最近祖先元素，与客户端语义一致（流式模式例外，见上）。
- **事件处理器被丢弃**（无法序列化）；`ref` / `key` 忽略（`key` 已不在 JSX 类型中）。
- `createPortal` / `render` / `ReactPortal` 在 SSR 不可用。
- `NoSSR` 只输出 fallback 骨架，children 在服务端永不执行（见 `kiko/control-flow`）。
