---
name: kiko/dom-rendering
description: >-
  @kikojs/dom 的渲染层：JSX 工厂（jsx/jsxs/jsxDEV/Fragment）、信号与响应式节点绑定规则、
  class 数组/对象归一化、可迭代 children、innerHTML 内容槽契约、自定义事件、JSX 类型扩展、
  render / hydrate 挂载与 dispose、onMount / captureOwner 生命周期、惰性物化（realize 按占位缓存、
  children 检查 childrenToArray/childTag/childProps）、createPortal、ReactPortal、
  Style（<style> 作用域 CSS）、类型（Renderable / Component / MaybeSignal / ReactiveAccessor）。
  讲解信号如何绑到文本/属性/事件/结构。
type: sub-skill
library: kiko
requires:
  - kiko
  - kiko/signals
---

# DOM 渲染（@kikojs/dom）

JSX 编译为真实 DOM 节点，无虚拟 DOM。**组件体惰性物化**：`jsx(组件)` 返回待物化占位，组件体在消费点执行（render / 父元素 children / 控制流分支 / 水合采纳）；响应式来自每个信号「读取点」的 watcher。

## 入口与挂载

```tsx
/** @jsxImportSource @kikojs/dom */
import { render, hydrate, onMount, createPortal, Fragment, Style } from "@kikojs/dom"

const dispose = render(<App />, document.getElementById("app")!) // root 可传节点或 thunk
const stop = hydrate(() => <App />, document.getElementById("app")!) // root 同样接受节点或 thunk
const anchor = createPortal(<div class="modal" />, document.body) // 返回锚点 Comment
```

- `jsx`/`jsxs`/`jsxDEV` 由编译器按 `jsxImportSource` 调用，一般无需手写。
- `render(root, container)`：`root` 可以是节点、Fragment、数组、信号、响应式节点或返回它们的 thunk。会先拆除容器内已有的 kiko 树，再清空整个 `container.innerHTML`；返回的 `dispose()` 同样清空容器。重复 render 到同一容器时旧 disposer 变为 no-op，不会清掉新树。
- `hydrate(root, container, opts?)`：采纳 SSR 产出的 DOM，**自动读取容器/文档内的 `<script id="kiko-state">` 恢复信号**；`opts.state` 可显式传入，`opts.strict` 把错位告警升级为 throw，`opts.recover` 选择 `"warn"` / `"client"`（生产默认 `"client"` 静默重建），`opts.onMismatch` 接收结构化诊断。dispose 不会清空 `innerHTML`。
- `createPortal` 客户端专用（SSR 调用抛错）；信号子节点照常响应式，锚点随宿主树一起清理，动态根 / 子节点替换时也会正确移除。
- **类型**：`Component<P>` 返回 `Renderable`（`Node | string | number | boolean | null | undefined | 信号 | 响应式节点 | KikoLazy | 数组`），`JSX.Element` 即 `Renderable`；`MaybeSignal<T>`、`ReactiveAccessor<T>`、`Renderable` 从 `@kikojs/dom` 导出。

## 信号与响应式节点绑定

在 props/children 里直接传 `Signal.State` / `Signal.Computed` / 响应式节点（store 节点、`For` 访问器、路由快照），kiko 自动建 watcher 精准更新：

```tsx
const name = createSignal("kiko")
const count = createSignal(0)

<div title={name}>{name}</div>                       // 属性与文本都响应式
<button onClick={() => count.set(count.get() + 1)}>{count}</button>

<div style={{ color: "red" }} />                     // 对象 style 逐键 setProperty
<div style={styleSignal} />                          // 字符串 / 对象 / 信号均可切换

const view = createSignal(<span>a</span>)
<div>{view}</div> // 值为 Node / 数组 → 锚点标记整棵子树替换并清理旧子树
```

规则与陷阱：

- **要响应式就把信号 / 响应式节点传进 JSX**：`when={count.get() > 0}` 只是快照；应传 `count` 或 `computed`。
- 文本/属性/事件按值更新；值解析为 `Node` 或 `Node[]` 用锚点 Comment 做结构替换。
- **普通函数不是值**：普通元素 / Fragment / `<style>` 的 children 槽位传普通函数会抛 `TypeError`（避免把函数源码渲染成文本）；只有控制流组件接受渲染 thunk。事件处理器、`ref`、`getKey` 等 prop 仍接受函数；带品牌的可调用响应式访问器按值处理。
- `onXxx` 传函数，按需重建；冒泡事件走挂载点级委托，`onXxxCapture` 与不冒泡事件用直接监听。委托 handler 的 `e.currentTarget` 是持有该 handler 的元素；直接监听器随节点清理一并移除。
- `style`：字符串 → `setAttribute`；对象 → 逐 key `setProperty`（支持 camelCase 与 `--custom-properties`），更新时移除旧 key；`dataset` 映射 `data-*` 并移除消失的 key；`checked` / `selected` 走 IDL 属性并同步属性；SSR 输出一致。
- **`key` 已从 JSX 类型移除**：kiko 不做 reconciliation，运行时同样忽略 `key`（不会落到 DOM）。列表复用请用 `For` 的 `getKey`。
- `children` 仍是保留键，不会落到 DOM。

### Props / children / 事件 / 类型补充

- **class / className**：接受字符串、数字、嵌套数组、以 truthy 值为准的对象（`{ active: true, off: false }`）以及 `null` / `undefined` / `false`；归一化为单个空格分隔字符串并折叠空白，空结果省略/移除 `class` 属性。客户端、字符串 SSR、SVG、流式 SSR 与 signal 绑定输出一致。
- **children 与可迭代对象**：除数组外，`Set`、Generator 及其他可迭代对象（字符串除外）递归展开为子节点/值，客户端与 SSR 一致；`null` / `undefined` / 布尔值跳过；**普通对象 child 抛 `TypeError`**（不再输出 `[object Object]`），带自定义 `toString()` 的对象仍按文本渲染；控制流 thunk 只由 `Show`/`For`/`ErrorBoundary`/`NoSSR`/`Suspend` 接受。`childrenToArray` 同样展平数组与可迭代对象，信号/占位保持不透明。
- **innerHTML 契约**：`innerHTML` 是**原始 HTML 内容槽**而不是属性——SSR 不输出属性、把值原样作为元素内容；客户端用 IDL `innerHTML` 赋值。只要声明了该 prop（即使值为 `null` / `undefined` / `false`，此时内容为空），元素就由它接管内容槽并**忽略 `children`**。signal 形式客户端响应式重写、SSR 取当前快照且不加 marker；raw-text 元素（`script` 等）仍按 raw text 处理并防 `</script` 注入；水合时声明了 `innerHTML` 的元素跳过 children 采纳与多余节点判定。**XSS 边界**：内容不转义（等同 `el.innerHTML = value`），绝不传未净化用户输入；普通 children 文本仍自动转义。
- **自定义事件**：内置事件名归一化为小写并可走委托（`onClick` → `click`、`onDblClick` → `dblclick`）；其余 `on*` 保留大小写并始终直连监听（`onMyEvent` 监听 `"MyEvent"`，可用 `CustomEvent` 触发，裸 `jsx` 元素也生效）；`onMyEventCapture` 保留大小写并走捕获阶段。
- **JSX 类型扩展**：`form` / `input` / `textarea` / `select` / `option` / `button` / `img` 与常见全局属性（`inert` / `slot` / `part` / `accessKey` / `autoCapitalize` / `enterKeyHint` / `inputMode` / `translate` / `spellCheck` 等）已补全；**没有**宽泛 `[key: string]: unknown` 索引签名（`key` 仍被拒绝）。自定义标签/属性用模块声明合并扩展 `HTMLAttributes` / `HTMLIntrinsicElements`；自定义 `onMyEvent` 由受约束的 `on*` 索引接受，已知事件签名保持严格；`Renderable` 包含可迭代对象。

## ref

函数式 ref（可返回 cleanup）或对象 `{ current }` 形式：

```tsx
<div
  ref={el => {
    const obs = new ResizeObserver(() => {})
    obs.observe(el)
    return () => obs.disconnect() // 卸载 / 分支切换 / 结构替换时自动调用
  }}
/>
```

- intrinsic 元素的 `ref` 在元素的子节点追加完成后、文档连接前触发（仍在构造期间同步执行）。
- 对象 ref 的 `.current` 在卸载时会**清回 `null`**（仅当它仍指向该元素）；函数 ref 的 cleanup 会被调用。
- 组件级 `ref` 是 jsx 层属性（不进入 props）：只有组件返回**单个元素**时才触发，多节点只 `console.warn` 并忽略；水合期在元素采纳完成后触发。
- 需要「已连接文档」的初始化请用 `onMount`。

## onMount

`onMount(fn)` 从 `@kikojs/dom` 导出，用于 post-render 初始化：

```tsx
import { onMount } from "@kikojs/dom"

function Chart() {
  let canvas: HTMLCanvasElement | null = null
  onMount(() => {
    if (!canvas) return
    const ro = new ResizeObserver(() => {})
    ro.observe(canvas)
    return () => ro.disconnect() // 随 owner 释放
  })
  return (
    <canvas
      ref={el => {
        canvas = el
      }}
    />
  )
}
```

- 在当前同步渲染/插入栈之后的**微任务**运行；若 owner 已被释放则跳过。
- 回调会重新进入所属 owner，因此其中创建的 `effect` / `createResource` / `onCleanup` 与返回的清理函数都随 owner 释放。
- 错误经 `reportError` 上报；SSR 渲染窗口内是 no-op；没有 owner 上下文时仍运行，但返回的清理没有归属。

### captureOwner（await 后回到原 owner）

浏览器没有 async context：`await` 之后创建的 `effect` / `createResource` / `onCleanup` 不会自动归属组件。用 `captureOwner()` 捕获当前 owner，返回的执行器可在异步续体里重新进入该 owner：

```tsx
import { captureOwner } from "@kikojs/dom"
import { effect } from "@kikojs/signal"

async function AsyncCard() {
  const inOwner = captureOwner()
  const data = await load()
  inOwner(() => effect(() => render(data))) // effect 随组件 / 分支 owner 释放
  return <div>{data.title}</div>
}
```

- 没有活跃 owner（模块顶层）时返回的执行器直接调用 `fn`。
- owner 已释放后重新进入创建的资源会被立即回收（与 `owner.add` 的已释放语义一致）。
- 仅解决副作用归属。信号恢复另由 `createSignal(initial, { key })` 处理：两端传同一 key 时，`await` 之后创建的 signal 也能在同步恢复窗口关闭后按 key 迟到恢复；未 key 的 async 信号仍不恢复。

## 惰性物化与 children 检查

```tsx
import { realize, isLazy, childrenToArray, childTag, childProps } from "@kikojs/dom"

const el = realize(<Card />) // 显式物化：按占位缓存，重复 realize 返回同一批节点
```

- `realize` 结果按占位对象缓存：同一占位反复调用组件体**只执行一次**；`isLazy` 用 `Symbol.for` 品牌识别，跨库副本也认。
- 父组件可在**不执行子组件体**的前提下检查 children：

```tsx
function Tab(props: { name: string }) {
  return <span>{props.name}</span>
}

function Tabs(props: { active: string; children: unknown }) {
  const picked = childrenToArray(props.children).filter(c => {
    const p = childProps(c) // 读占位 props，不触发子组件执行
    return (
      childTag(c) === Tab &&
      typeof p === "object" &&
      p !== null &&
      "name" in p &&
      p.name === props.active
    )
  })
  return <div>{picked}</div> // 只有选中分支会在消费点物化
}
```

- `childrenToArray` 展平数组与可迭代对象（字符串除外）并丢弃 null/undefined/boolean，信号与占位保持不透明（不求值）。

## 父组件按数据选分支 / 费时属性

组件函数只跑一次，写在里面的 `if` 不会跟着数据变：

```tsx
function Parent() {
  const tab = createSignal<"a" | "b">("a")
  const body = computed(() => (tab.get() === "a" ? <A /> : <B />)) // 整块随信号替换
  return <div>{body}</div>
}

// 属性表达式会先算好再传进去；费时计算包一层函数传进去，在组件内调用
const view = <Foo v={() => expensive()} />
```

## Style（`<style>` 作用域 CSS）

`<style>` 内联元素就是 `Style` 组件。默认**作用域**：选择器改写并限定到最近祖先元素（该元素获得 `data-kiko-vN`）；`global` 跳过改写直接注入。

```tsx
const card = (
  <div class="card">
    <style>{`
      .card { border: 1px solid #232838; padding: 16px; }
      & .badge { color: var(--brand); }
      :deep(.x) { color: red; }   /* 穿透作用域 */
      @media (max-width: 600px) { .card { padding: 8px; } }
    `}</style>
    <p class="badge">kiko</p>
  </div>
)

const globalStyle = <style global>{`body { background: #0b0d10; }`}</style>
<Style nonce="abc123">{cssSignal}</Style> // 支持 nonce 与信号化 CSS
```

- 没有祖先元素（fragment 根）时 scoped CSS 不生效并告警——包一层元素或改用 `global`。
- 基于 constructable stylesheets（`adoptedStyleSheets`），不支持的环境回退为真实 `<style>` 元素。
- 水合前会校验并采纳 SSR 的 Style，并把 scope 计数器推进到 SSR 已占用的最大值，避免客户端新建 `<Style>` 复用服务端 id。

## Tailwind CSS

Tailwind v4 可直接配合使用：`class` / `className` 都映射到 `class` 属性（均可绑定 signal / `computed`），静态工具类直接写在 JSX 上，状态类名用 `class={computed(() => ...)}` 绑定，只更新属性、不重跑组件体。

- **内容扫描**：Tailwind 按纯文本扫描源码，只生成完整出现的类名；`` `bg-${tone}-500` `` 这类运行时拼接无效，用完整类名字符串查表或 `@source inline(...)`，扫描范围外用 `@source`。
- **Vite / Bun**：Vite 用 `plugins: [kikoHmr(), tailwindcss()]`（`@kikojs/hmr/vite` + `@tailwindcss/vite`），CSS 入口 `@import "tailwindcss";`；Bun 内置打包器不解析 Tailwind 指令，改用 `@tailwindcss/cli` 或 `bunx --bun vite`。
- **与 `<style>` 共存**：Tailwind 工具类是全局 CSS；kiko `<style>` 是运行时 JS 字符串，不经过 Tailwind，`@apply` 在其中无效（写普通 CSS 或用工具类）。v4 工具类位于 `@layer utilities`，而 kiko `<style>`（`adoptedStyleSheets`）未分层，未分层样式优先于分层样式——同属性上 scoped 样式压过工具类；要让工具类生效，把自定义 CSS 放进 CSS 文件的 `@layer components`，或别在 `<style>` 里声明该属性。
- **SSR / SSG**：`class` 是普通 DOM 属性，服务端序列化与水合一致；引入构建期生成的 Tailwind CSS 即可。

## ReactPortal（React 桥接）

```tsx
import { ReactPortal } from "@kikojs/dom/react-portal"

// signal prop 变化自动重渲染 React root
const view = <ReactPortal component={MyChart} data={data} />
```

`react` / `react-dom` 是可选 peer 依赖，仅在导入该子路径时异步加载。

## 陷阱

- 不要依赖组件函数重跑——要响应式就把值做成信号并放进 JSX。
- `hydrate` 每个根持有独立 `HydrateContext`（游标、清理、`strict`/`recover`/`onMismatch`、恢复槽位）：顺序水合多个根（Islands）互不串扰；根内嵌套 `hydrate()` 不传 `state` 复用外层恢复窗口。但每次调用仍必须是一个同步栈，不能并发。
- SSR 渲染窗口内 `effect`、`createResource` 自动拉取与 `onMount` 不执行。
- `@kikojs/dom` 只自带最小 signal 子集（`createSignal` / `isSignal` / `createWatcher`）；需要 `computed`/`effect`/store 等请从 `@kikojs/signal` 导入，两包信号可互通。
