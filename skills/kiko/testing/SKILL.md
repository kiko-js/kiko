---
name: kiko/testing
description: >-
  @kikojs/testing 无头测试套件：自动安装 happy-dom（createTestDOM / installTestDOM /
  cleanupTestDOM / ./setup preload）、mount 句柄与查询、renderHTML（renderToPage /
  renderToFragment、marker 归一化、SSR 运行时隔离）、hydrateStrict（onMismatch /
  console.error / reportError / 信号数量与类型失配的结构化断言）、tick / flush、
  waitFor / waitForText、fireEvent。含 bun:test 用法与陷阱。
type: sub-skill
library: kiko
requires:
  - kiko
  - kiko/ssr
---

# 测试（@kikojs/testing）

`@kikojs/testing` 是 kiko 的无头测试套件，适用于 `bun:test`，不依赖真实浏览器。完整 API 与取舍见 `packages/testing/README.md`。

## 快速开始

```tsx
/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, afterAll } from "bun:test"
import { createSignal } from "@kikojs/dom"
import { mount, fireEvent, tick, cleanupTestDOM } from "@kikojs/testing"

afterAll(() => cleanupTestDOM())

it("increments", async () => {
  const handle = mount(() => {
    const count = createSignal(0)
    return <button onClick={() => count.set(count.get() + 1)}>count: {count}</button>
  })
  expect(handle.text()).toBe("count: 0")
  fireEvent(handle.query("button")!, "click")
  await tick()
  expect(handle.text()).toBe("count: 1")
  handle.dispose()
})
```

## 自动 DOM（happy-dom）

- **导入即安装**：导入 `@kikojs/testing` 入口会幂等安装一次 happy-dom（`enableJavaScriptEvaluation: true`、`suppressInsecureJavaScriptEnvironmentWarning: true`），所以模块顶层的急切 JSX（`mount(<div />)`）也能直接用。
- **显式 API**：`createTestDOM()` / `installTestDOM()`（等价、幂等；`{ force: true }` 重建）、`ensureTestDOM()`、`cleanupTestDOM()`、`isTestDOMInstalled()`；`mount` / `hydrateStrict` 调用时会再次 `ensureTestDOM()`（cleanup 之后自动重装）。
- **preload**：`@kikojs/testing/setup` 或 `bunfig.toml`：`[test] preload = ["./test/setup.ts"]`（`test/setup.ts` 里 `import "@kikojs/testing/setup"` 或 `installTestDOM()`）。适合在导入测试前就要 DOM 的环境。
- **与外部 setup 共存**：若全局已由 `packages/dom/test/setup.ts` 等安装，本包会采纳它；对其 `cleanup` 只摘除登记，不拆除外部全局。全局被外部覆盖后，下一次 `ensureTestDOM()` 会采纳新 DOM。
- 自动安装的 DOM 建议在 `afterAll` 用 `cleanupTestDOM()` 收尾（幂等；owned Window 会被关闭并恢复安装前全局）。

## mount(renderable, options?)

调用 `@kikojs/dom` 的 `render`，返回 `TestHandle`：

```ts
interface TestHandle {
  container: Element // 容器元素
  root: Node | null // 容器内首个节点（通常是根元素）
  dispose(): void // 卸载并清空容器；自动容器同时从文档移除；幂等
  html(): string // container.innerHTML
  text(): string // container.textContent
  query<T extends Element>(selector: string): T | null
  queryAll<T extends Element>(selector: string): T[]
}
```

- `options = { container?: Element | string, document?: Document, tagName?: string }`。不传 `container` 时自动创建 `<div>` 挂到 `document.body`；传入已有容器（元素或选择器）时 `dispose` 后保留在文档中但清空。
- `root` 是 getter，取 `container.firstChild`。
- `mount` 的 renderable 可以是节点 / 信号 / 数组 / 组件 thunk（`() => <App />`）；需要响应式更新时记得 `await tick()` 再断言。

## renderHTML(renderable, options?) — SSR 输出

懒加载 `@kikojs/dom/server`：

- `mode: "page"`（默认）→ `renderToPage`，返回 `{ html, stateScript }`（`stateScript` 是 `<script id="kiko-state">` 块，可直接传给 `hydrateStrict` 或拼在 html 后）；
- `mode: "fragment"` → `renderToFragment`，`stateScript` 为 `""`；
- `normalizeMarkers: false`（默认）保留 kiko 注释标记（`<!---->`、`<!--show-->` 等）——SSR 输出可直接回灌水合、可精确断言 marker；传 `true`（或 `normalizeMarkers(html)`）剥离已知 kiko 标记，得到可读快照；**归一化后的 HTML 不能再用于水合**。普通用户注释保留；标记镜像自 `packages/dom/src/markers.ts`，dom 改协议时需同步。
- 传 thunk / 组件（`renderHTML(() => <App />)`、`renderHTML(App)`）；不要传已求值过的 intrinsic JSX（`<div>` 在客户端模式会生成真实 DOM 节点；直接传节点会得到明确报错）。
- **SSR 运行时隔离**：`@kikojs/dom/server` 导入时会注册 SSR 运行时；`renderHTML` 在渲染窗口内临时换入并随后还原，所以在同一测试进程里 `renderHTML` 之后 `mount` 客户端树仍走 DOM 路径。

## hydrateStrict(html, renderable, options?) — 严格水合

`html` 可为 HTML 字符串或 `renderHTML` 返回的 `{ html, stateScript }` 对象。把 SSR HTML 放进容器，执行 `hydrate(..., { strict: true })`，收集：

1. DOM `onMismatch`（`tag` / `node-type` / `text` / `marker` / `exhausted` / `extra` / `unsupported`）；
2. `console.error` / `reportError` 中带 `[kiko hydrate]` 的诊断；
3. 信号恢复数量 / 类型（顺序）失配（`signal-count` / `signal-type` / `signal-lossy` / `signal-state`）。

同步水合后 `await tick()`，让 `onMount` / Suspend 迟到内容进入捕获窗口；默认任何诊断都抛 `HydrateStrictError`：

```ts
const page = await renderHTML(() => <App />)
const result = await hydrateStrict(page, () => <App />, { stateScript: page.stateScript })
fireEvent(result.query("button")!, "click")
await tick()
result.dispose()
```

- `options`：`container?`、`state?`（JSON / envelope / 状态脚本 HTML）、`stateScript?`、`strict?`（默认 `true`）、`throwOnMismatch?`（默认 `true`；`false` 仅收集）、`onMismatch?`（结构化观察回调）、`recover?`、`tickRounds?`（默认 4）、`tagName?`、`document?`。
- 返回 `{ container, root, html, text, mismatches, query(), queryAll(), dispose() }`；`html` / `text` 是 getter，`dispose` 停止监听并清空容器（自动容器移除）。
- 失败时先清理容器再抛 `HydrateStrictError`：`error.mismatches` 是结构化列表（`kind` / `source` / `message` / `path` / `position` / `expected` / `found` / `node` / `recovered` / `strict` / `raw` / `error`），`error.html` 是清理前快照。
- 全量收集 DOM 失配：传 `strict: false`（`recover` 默认 `"warn"`，不中止）；只想断言不抛错用 `throwOnMismatch: false`。
- 非 `[kiko hydrate]` 的应用错误会原样 rethrow，不会进失配列表；非 kiko 的 `console.error` / `reportError` 会照常转发。
- 限制：`strict: true` 在首条 DOM 失配中止；同一 realm 不要并发调用 `hydrateStrict`（临时接管 `console.error` / `reportError`）；真实异步 I/O 之后才出现的迟到失配不在本次 `tick()` 捕获窗口。

## tick / flush / waitFor / waitForText

- `tick(rounds = 4)`：多轮 `Promise.resolve` + 一次 `setTimeout(0)`，刷新 kiko watcher（`Signal.subtle.Watcher` 回调 + `queueMicrotask`）、`onMount` 与异步后续；`flush` 为别名。
- `waitFor(fn, { timeout = 1000, interval = 10, message })`：轮询直到 `fn()` 返回真值并返回该值；`fn` 抛错会重试，超时抛 `Error`（最后一次错误为 `cause`）；`message` 可为字符串或惰性函数。
- `waitForText(target, expected, { exact?, ... })`：目标可为句柄、`Element`、`Document`、`DocumentFragment` 或 `() => string`；字符串按包含匹配（`exact: true` 严格相等）或 `RegExp`；返回匹配时完整文本。

## fireEvent(el, type, init?)

在 `el` 上 `dispatchEvent` 并返回事件对象（可检查 `defaultPrevented` / `detail`）。按 `type` 选构造器：

- mouse / click / dblclick / contextmenu / mousedown / mouseup / mousemove / mouseover / mouseout → `MouseEvent`（`mouseenter` / `mouseleave` 不冒泡）；
- keydown / keyup / keypress → `KeyboardEvent`；input → `InputEvent`（`beforeinput` 可取消）；
- focus / blur / focusin / focusout → `FocusEvent`；change / select / submit / reset / invalid / toggle / load / error / scroll / abort / slotchange → `Event`；
- 其余（含 `custom`、`app:ready`）→ `CustomEvent`，`detail` 默认 `null`。

`init` 可覆盖 `bubbles` / `cancelable` 以及对应事件字段（`button`、`key`、`code`、`data`、`inputType`、`detail`、修饰键、坐标等）；未提供时填充合理默认值。

## 陷阱

- **组件 / 信号更新后必须等待**：`await tick()`（或 `waitFor`）再断言 DOM；`.set()` 是同步的但 watcher 写入是微任务。
- **急切 JSX 依赖 DOM 已安装**：直接写 `mount(<div />)` 时 JSX 在调用前求值；本包导入时已安装 DOM，但若在测试文件里先 `cleanupTestDOM()` 再写急切 JSX 需重新 `installTestDOM()` 或用 thunk `() => <div />`。
- **不要用 `normalizeMarkers` 后的 HTML 做水合**；marker 是水合对齐协议的一部分。
- **`renderHTML` 默认 page 模式**会捕获信号状态；fragment 模式不捕获状态（`stateScript` 为空）。
- SSR 并发请求在生产代码中仍应各自包 `withSSRScope`（`renderToPage` 已内含）；测试套件只保证测试内串行渲染的运行时隔离。
- 详细规则与实现取舍以 `packages/testing/README.md` 为准。
