# @kikojs/testing

kiko 的无头测试套件：自动安装 happy-dom、客户端 `mount`、SSR 渲染、严格水合断言、
微任务/轮询等待与按类型派发事件。适用于 `bun:test`，不依赖真实浏览器。

```ts
import { mount, fireEvent, tick, hydrateStrict, renderHTML } from "@kikojs/testing"
```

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

SSR + 严格水合：

```tsx
const page = await renderHTML(() => <App />)
const result = await hydrateStrict(page, () => <App />, { stateScript: page.stateScript })
fireEvent(result.query("button")!, "click")
await tick()
result.dispose()
```

## 测试 DOM：`createTestDOM` / `installTestDOM`

用 happy-dom v20 安装全局 `window`、`document`、`location`、`history`、`Node`、`Element`、
`HTMLElement`、`SVGElement`、`Document`、`DocumentFragment`、`Text`、`Comment`、`Event`、
`MouseEvent`、`KeyboardEvent`、`InputEvent`、`CustomEvent`、`FocusEvent`、
`HTMLInputElement`、`HTMLTemplateElement`、`MutationObserver`、`requestAnimationFrame`、
`cancelAnimationFrame`、`getComputedStyle`。happy-dom 设置与 `packages/dom/test/setup.ts`
一致：`enableJavaScriptEvaluation: true`、`suppressInsecureJavaScriptEnvironmentWarning: true`。

```ts
import { createTestDOM, installTestDOM, cleanupTestDOM, isTestDOMInstalled } from "@kikojs/testing"

const dom = installTestDOM() // 幂等；返回 { window, document, owned, cleanup }
// ... tests ...
dom.cleanup()
```

- `installTestDOM(options?)` / `createTestDOM(options?)` 等价、幂等：已安装时复用同一 Window；
  `{ force: true }` 先清理旧安装再新建。
- `cleanup()` 幂等：恢复安装前的全局并关闭 happy-dom Window。若全局已由外部安装
  （如 `packages/dom/test/setup.ts`），只摘除本包登记，**不会**拆除外部 DOM。
- **自动安装**：导入 `@kikojs/testing` 入口即幂等安装一次（因此模块顶层的急切 JSX
  `mount(<div />)` 也能直接使用，因为测试模块体在导入求值之后才执行）；`mount` /
  `hydrateStrict` 每次调用还会 `ensureTestDOM()`（例如 `cleanupTestDOM()` 之后再次挂载会自动
  重装）。若全局随后被外部 setup 覆盖，下一次 `ensureTestDOM()` 会采纳当前外部 DOM 而不是
  用旧 Window 覆盖它。
- `cleanupTestDOM()`：清理自动/显式安装的测试 DOM，建议放 `afterAll`。
- `isTestDOMInstalled()`：当前是否已安装（本包或外部）。

### bun:test preload

如果测试/工具代码在导入 `@kikojs/testing` 之前就要用 DOM（或想显式控制安装时机），可把
安装放进 bun 的 preload：

```toml
# bunfig.toml
[test]
preload = ["./test/setup.ts"]
```

```ts
// test/setup.ts —— 任选其一
import "@kikojs/testing/setup"
// 或：
// import { installTestDOM } from "@kikojs/testing"
// installTestDOM()
```

也可以命令行 `bun test --preload ./test/setup.ts`。`@kikojs/testing/setup` 入口只在导入时
调用一次 `installTestDOM()`；包入口 `@kikojs/testing` 同样会在导入时安装一次。两个副作用
入口都已在 `package.json` 的 `sideEffects` 中声明。

## 客户端：`mount(renderable, options?)`

调用 `@kikojs/dom` 的 `render(renderable, container)`，返回句柄：

```ts
interface TestHandle {
  container: Element // 容器元素
  root: Node | null // 容器内首个节点（通常是根元素）
  dispose(): void // 卸载并清空容器（自动容器同时从文档移除）；幂等
  html(): string // container.innerHTML
  text(): string // container.textContent
  query<T extends Element>(selector: string): T | null
  queryAll<T extends Element>(selector: string): T[]
}
```

`options`：

- `container?: Element | string`：传入已有容器（元素或选择器）；不传则自动创建 `<div>` 并挂到
  `document.body`（`dispose` 时移除）。传入的容器 `dispose` 后保留在文档中但被清空。
- `document?: Document`：自动创建容器时使用的 document，默认测试 DOM 的 document。
- `tagName?: string`：自动容器 tag，默认 `div`。

## SSR：`renderHTML(renderable, options?)`

懒加载 `@kikojs/dom/server` 并调用 `renderToPage`（默认）或 `renderToFragment`，返回
`{ html, stateScript }`。

```ts
interface RenderHTMLOptions {
  mode?: "page" | "fragment" // 默认 "page"
  normalizeMarkers?: boolean // 默认 false（保留 kiko 注释标记）
}
```

- `mode: "page"`（默认）：`renderToPage`，`stateScript` 是 `<script id="kiko-state" ...>` 状态脚本块，
  可直接交给 `hydrateStrict(..., { stateScript })`，或拼在 `html` 后面让 `hydrate` 自动发现。
- `mode: "fragment"`：`renderToFragment`，只返回片段 HTML，`stateScript` 为 `""`（不捕获信号）。
- **传入 thunk / 组件**：`renderHTML(() => <App />)` 或 `renderHTML(App)`。不要传已经在客户端
  模式求值过的 intrinsic JSX（如 `<div>hi</div>`）：那会生成真实 DOM 节点而不是 SSR 字符串；
  直接传 DOM 节点会得到明确的报错。
- **SSR 运行时隔离**：`@kikojs/dom/server` 在导入时向进程级槽注册 SSR 运行时。`renderHTML` 会
  捕获该运行时，仅在本次渲染窗口内换入（`withSSRScope`），随后还原调用方的槽位；因此在同一
  测试进程里先 `renderHTML` 再 `mount` 客户端树不会把客户端渲染误切成 SSR 模式。

### marker 归一化

`renderHTML` 默认**保留** marker（`<!---->`、`<!--show-->`、`<!--for-->` 等）：

- 保留时输出可直接回灌 `hydrateStrict`，也能精确断言 SSR 注释协议；
- 传 `normalizeMarkers: true`（或调用导出的 `normalizeMarkers(html)`）会剥离 kiko 内部注释标记，
  适合人类可读的快照/`toMatchInlineSnapshot`；**归一化后的 HTML 不能再用于水合**。

归一化只移除已知 kiko 标记拼写的注释（含 `suspend-fallback:<id>`、`kiko-scope:*`），不会误删
用户自己输出的普通 HTML 注释。标记列表镜像自 `packages/dom/src/markers.ts`（该模块不是 dom 的
公共导出）；dom 新增/改名标记时需同步 `packages/testing/src/markers.ts`。

## 严格水合：`hydrateStrict(html, renderable, options?)`

把 SSR HTML 放进容器，执行 `hydrate(..., { strict: true })`，收集：

1. `hydrate` 的 `onMismatch` 结构化失配（tag / node-type / text / marker / exhausted / extra / ...）；
2. 水合期间 `console.error` 与 `reportError` 中带 `[kiko hydrate]` 前缀的诊断；
3. 信号恢复的数量 / 类型（顺序）失配（`stopSignalRestore` 输出：`signal state mismatch`、
   `signal state type mismatch`、降级信号、状态载荷格式错误等）。

同步 `hydrate` 结束后会 `await tick()`，让 `onMount`、Suspend 迟到内容与延迟 watcher 的诊断也
进入捕获窗口，然后默认**任何一条诊断都抛 `HydrateStrictError`**。

```ts
const result = await hydrateStrict(page, () => <App />, { stateScript: page.stateScript })
// result: { container, root, html, text, mismatches, query(), queryAll(), dispose() }
```

第一个参数可以是 `renderHTML` 返回的 `{ html, stateScript }` 对象（自动复用），也可以是纯 HTML
字符串（状态脚本可拼进 HTML，或通过 `state` / `stateScript` 传入）。

`options`：

- `container?: Element | string`：已有容器（不传则自动创建 `<div>` 挂到 body）。
- `state?: string | SerializedSignalState`：显式状态；字符串若是状态脚本 HTML 会自动解析内容。
- `stateScript?: string`：`renderHTML` 的 `stateScript`（也接受裸 envelope JSON）。`state` 优先。
- `strict?: boolean`：透传给 `hydrate` 的 strict，默认 `true`。`strict: true` 遇到首条 DOM 失配即
  中止水合（因此 DOM 失配通常只收集到第一条；信号恢复汇总仍会继续捕获）。
- `throwOnMismatch?: boolean`：默认 `true`。设为 `false` 时返回结果而不抛错，`result.mismatches`
  包含全部诊断（适合想看所有问题或自行断言）。
- `onMismatch?: (m: HydrateStrictMismatch) => void`：每条诊断的结构化观察回调（内部判定抛错前调用）。
- `recover?: HydrateRecover`：透传 `hydrate` 的失配恢复策略；`strict: false` 时尤其有用。
- `tickRounds?: number`：传给 `tick()` 的微任务轮数，默认 4。
- `tagName?: string` / `document?: Document`：自动创建容器时的 tag / document。

返回对象：

- `mismatches: HydrateStrictMismatch[]`：结构化列表（成功时为空）；
- `html` / `text`：getter，读取当前容器内容；
- `dispose()`：停止水合监听（卸载 watcher/effect）并清空容器，自动容器从文档移除；幂等；
- `container`、`root`、`query()`、`queryAll()`：与 `mount` 句柄同义的查询辅助。

失败时 `HydrateStrictError`：

```ts
class HydrateStrictError extends Error {
  mismatches: HydrateStrictMismatch[] // 全部结构化诊断
  html: string // 失败时的容器 HTML 快照（清理前）
}

interface HydrateStrictMismatch {
  kind:
    | "tag"
    | "node-type"
    | "text"
    | "marker"
    | "exhausted"
    | "extra"
    | "unsupported" // DOM 失配
    | "signal-count"
    | "signal-type"
    | "signal-lossy"
    | "signal-state" // 信号恢复
    | "hydrate" // 其他
  source: "dom" | "console" | "reportError" | "throw"
  message: string // 已去除 `[kiko hydrate] ` 前缀的正文
  path?: string // DOM 失配采纳路径，如 "main>ul"
  position?: { index: number; total: number } | null
  expected?: string
  found?: string
  node?: Node
  recovered?: boolean
  strict?: boolean
  raw?: HydrateMismatch // source === "dom" 时的原始诊断
  error?: Error
}
```

失败路径会先清理容器（自动容器移除；传入容器清空）再抛错，快照保存在 `error.html`。
应用代码在组件求值中抛出的非 `[kiko hydrate]` 错误会原样 rethrow（不会被当作失配列表）。

### 注意与限制

- 严格模式默认 `throwOnMismatch: true`；若要完整收集所有 DOM 失配，传 `strict: false`（此时
  `hydrate` 不会在首条失配抛错，默认 `recover: "warn"`；生产环境默认 `"client"` 重建）。
- `hydrateStrict` 的捕获窗口只覆盖同步水合与随后的 `tick()`；若 `<Suspend>` 的内容在真实异步
  I/O 之后才完成，之后才出现的迟到失配不会被本次调用捕获（与 `hydrate` 的同步 strict 窗口一致）。
- 同一 realm 内不要并发调用多个 `hydrateStrict`：它会临时接管 `console.error` / `reportError`
  做诊断捕获。
- `renderHTML` 默认保留 marker；`normalizeMarkers` 后的 HTML 不能用于水合。

## 等待：`tick` / `flush` / `waitFor` / `waitForText`

```ts
await tick() // 默认 4 轮 Promise.resolve + 一次 setTimeout(0)
await flush() // tick 的别名
await waitFor(() => handle.text() === "done")
await waitForText(handle, "done")
```

- `tick(rounds = 4)`：kiko watcher 经 `Signal.subtle.Watcher` 回调 + `queueMicrotask` 才写入 DOM；
  `tick` 连续让出多轮微任务，再让出一个宏任务，排空 watcher、`onMount` 与异步后续。信号更新后
  断言 DOM 前调用。
- `waitFor(fn, { timeout = 1000, interval = 10, message })`：轮询直到 `fn()` 返回真值并返回该值；
  `fn` 抛错会记录并重试，超时抛 `Error`（最后一次错误作为 `cause`）。`message` 可为字符串或惰性
  函数。
- `waitForText(target, expected, { exact?, ...WaitForOptions })`：`target` 可为 `mount` /
  `hydrateStrict` 句柄、`Element`、`Document`、`DocumentFragment` 或 `() => string`；`expected`
  为字符串（默认包含匹配，`exact: true` 严格相等）或 `RegExp`。返回匹配时的完整文本。

## 事件：`fireEvent(el, type, init?)`

在 `el` 上 `dispatchEvent` 并返回已派发的事件对象（可检查 `defaultPrevented`、`detail` 等）。
按 `type` 选择构造器：

| type                                                                                                                 | 构造器          | 默认 bubbles / cancelable             |
| -------------------------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------- |
| `click` / `dblclick` / `auxclick` / `contextmenu` / `mousedown` / `mouseup` / `mousemove` / `mouseover` / `mouseout` | `MouseEvent`    | `true` / `true`                       |
| `mouseenter` / `mouseleave`                                                                                          | `MouseEvent`    | `false` / `false`                     |
| `keydown` / `keyup` / `keypress`                                                                                     | `KeyboardEvent` | `true` / `true`                       |
| `input`                                                                                                              | `InputEvent`    | `true` / `false`                      |
| `beforeinput`                                                                                                        | `InputEvent`    | `true` / `true`                       |
| `focus` / `blur`                                                                                                     | `FocusEvent`    | `false` / `false`                     |
| `focusin` / `focusout`                                                                                               | `FocusEvent`    | `true` / `false`                      |
| `change` / `select`                                                                                                  | `Event`         | `true` / `false`                      |
| `submit` / `reset` / `invalid` / `toggle` / `slotchange`                                                             | `Event`         | `true` / `true`                       |
| `load` / `error` / `scroll` / `abort`                                                                                | `Event`         | `false` / `false`                     |
| 其他（含 `custom`、`app:ready`）                                                                                     | `CustomEvent`   | `true` / `true`，`detail` 默认 `null` |

`init` 可覆盖任意 `bubbles` / `cancelable` 及对应事件字段（`button`、`key`、`code`、`data`、
`inputType`、`detail`、修饰键、坐标等），未提供时填充合理默认值：mouse 事件 `button: 0`、click
`detail: 1` / dblclick `detail: 2`；keyboard `key: ""`、`code: ""`；input `data: null`、
`inputType: ""`、`isComposing: false`；focus `relatedTarget: null`。

```ts
fireEvent(button, "click")
fireEvent(input, "input", { data: "kiko", inputType: "insertText" })
fireEvent(button, "keydown", { key: "Enter", code: "Enter" })
fireEvent(button, "app:ready", { detail: { id: 7 } })
```

## 与既有测试环境共存

testing 包允许与 `packages/dom/test/setup.ts` 这类外部 happy-dom 安装共存：安装句柄会复用它，
`cleanup` 不会拆除外部全局。它也不依赖 `globalThis.reportError` 的具体实现——水合捕获期间会
临时接管并在结束后还原；非 `[kiko hydrate]` 的 `console.error` / `reportError` 调用会继续转发。

## 开发

```sh
bun run --cwd packages/testing build     # esbuild + tsc 产物到 dist/
bun test --isolate packages/testing/test
tsc --noEmit -p packages/testing/tsconfig.json
```
