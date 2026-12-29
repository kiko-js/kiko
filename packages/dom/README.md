# @kikojs/dom

基于 [signal-polyfill](https://github.com/nicolo-ribaudo/signal-polyfill) 的响应式 DOM 库：自定义 JSX 运行时直接编译为真实 DOM 节点（无虚拟 DOM、无 diff），组件体推迟到消费点执行（惰性物化），信号变化只更新被读取到的节点。

## 安装

```bash
bun add @kikojs/dom
# 或
npm install @kikojs/dom
```

`signal-polyfill` 是 peer dependency，安装 `@kikojs/dom` 时会由包管理器自动带上；同一运行时只能有一份实例（入口加载时用 `globalThis[Symbol.for("kiko:signal-polyfill")]` 做单例检查，重复副本会让 watcher 静默失效，检测到即抛错）。`@kikojs/hmr` 是可选 peer，仅在使用 `@kikojs/dom/hmr` 接线层（或 HMR 插件注入的运行时模块）时需要。

## 配置 JSX

在 `tsconfig.json` 中启用自定义 JSX 运行时：

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "@kikojs/dom"
  }
}
```

或在每个 `.tsx` 文件顶部声明：`/** @jsxImportSource @kikojs/dom */`。

## 快速开始

```tsx
import { createSignal, render } from "@kikojs/dom"

function Counter() {
  const count = createSignal(0)
  return <button onClick={() => count.set(count.get() + 1)}>count: {count}</button>
}

render(<Counter />, document.getElementById("app")!)
```

信号可以直接嵌入 children / props / 属性，更新时只重写对应的文本节点或属性；信号值为 `Node` 或数组时会触发 marker 锚定的子树替换（结构化响应式）。store 节点、`For` 的 `item` / `index` 访问器与路由 `ReactiveSnapshot` 也是带 `Symbol.for("kiko.reactive-node")` 品牌的响应式源，`isSignal` 识别它们，可直接用于 JSX / `Show` / `For` / props / `watchValue`。

## 惰性物化（lazy materialization）

`jsx(组件)` 不再立即执行组件体，而是返回一个待物化占位；组件体在消费点执行——父组件体内（`appendChild`/`toNodes`）、`render`/`createPortal` 挂载点、或水合采纳该 children 时。语义变化：

- children 不再先于父组件求值：`<Router><Outlet/></Router>` 等词法写法直接成立（不再需要 thunk children）。SSR 同语义：组件体同样在文档序消费点执行，保证服务端/客户端信号创建顺序一致（信号快照按顺序恢复）。
- 未展示分支的组件体不执行：`<Show when={false}>{<Heavy/>}</Show>` 中 `Heavy` 零成本。
- 水合对齐不受影响：惰性求值发生在游标采纳位置上，保持「采纳顺序 == 求值顺序 == 文档序」。

需要节点对象本身时用 `realize` 显式物化（同步执行组件体，返回的节点身份稳定）；需要在挂载后拿到根元素时用组件级 `ref`（jsx 层属性，不进入组件 props；水合期在元素采纳完成后触发）：

```tsx
import { render, realize } from "@kikojs/dom"

const el = realize(<Card />) // 同步物化，el 是真实节点
render(<Card ref={node => console.log(node)} />, container)
```

## 控制流与扩展

- `Show`：条件渲染。`when` 必须是值或信号 / 响应式节点（传 getter 函数抛 `TypeError`）；静态 children / fallback 换出期间保留绑定、换回复用，函数 children / fallback 是渲染 thunk，每次通知重跑并在换出时释放（函数 fallback 收到当前假值）。
- `For`：列表渲染。无 `getKey` 时按条目身份（SameValueZero）复用节点，`index` 是响应式访问器、重排时就地更新；重复条目回退整表重建。显式 `getKey` 时按 key 复用，`item` 与 `index` 都是响应式访问器（可调用 / `.get()` / 直接 `{item}` 绑定），重复 key 在客户端、水合与 SSR 均抛 `TypeError`。
- `ErrorBoundary`：渲染错误隔离。`children` 传函数是渲染 thunk，会被放进 `Signal.Computed`：thunk 内读取的 signal 是依赖，变化时 thunk 重跑并重建子树（因此直接传组件函数 `children: Comp` 且组件体读取 signal 时，组件函数也会重跑）。要保持「组件只执行一次」，用 JSX 占位写法 `<ErrorBoundary><Comp /></ErrorBoundary>`——组件体在 computed 之外物化并缓存，signal 只驱动其内部绑定；重试时也默认只重新挂载缓存节点。需要「重试即重新创建」时才把 `children` 写成函数。
- `Suspend` / `lazy`：异步组件与代码分割；`children` / `fallback` 都支持渲染 thunk，信号值变化时重新挂起并丢弃迟到的旧结果。
- `Style`：作用域 CSS
- `hydrate`：服务端 HTML 水合（配合 `@kikojs/dom/server` 的 `renderToFragment`）
- `createPortal`：渲染到其他容器

## 行为语义与前提

- **真值判定（JS 真值）**：`false`、`null`、`undefined`、`""`、`0`、`0n`、`NaN` 均为 falsy——`<Show when={0}>` 走 fallback；`when` 传 getter 函数会抛 `TypeError`，请传信号 / 响应式节点 / `computed`。
- **`For` 的条目复用**：无 `getKey` 时按条目身份（SameValueZero）复用——对象/函数按引用、原始值按值，移动不重建、children 不重跑，`index` 是响应式访问器；重复条目（同一引用或相同原始值出现两次）回退整表重建（children 全部重跑）。`getKey` 模式下 children 收到 `ReactiveAccessor<T>` item 与 `ReactiveAccessor<number>` index：存活的 key 原地更新绑定，children 函数每个 key 生命周期内至多跑一次；重复 key 抛 `TypeError`。对象字段用 `computed(() => item().field)` 保持响应式。
- **`Show` 的 children**：函数 children / fallback 是渲染 thunk，在每次 `when` 通知时重跑（函数 fallback 收到当前假值）；静态 children / fallback 是同一批节点，切换分支时保留内部绑定与副作用，换回时复用，真值不变时不重插 DOM。
- **函数不是普通值**：普通元素 / Fragment / `<style>` 的 children 槽位传普通函数会抛 `TypeError`；只有控制流组件接受渲染 thunk，事件处理器 / `ref` / `getKey` 等 prop 仍接受函数。
- **props 与 `key`**：`style` 支持 camelCase 与 `--custom-properties` 并在更新时移除旧键；`dataset` 映射 `data-*` 并移除消失的键；`checked` / `selected` 走 IDL 属性并同步属性；`key` 已从 JSX 类型移除（kiko 不做 reconciliation，运行时忽略），列表复用请用 `For` 的 `getKey`。
- **生命周期归属**：组件体内直接创建的 `effect` / `createResource` / `onCleanup` 归当前组件 owner，`render` / `hydrate` 卸载、For 条目移除、Show 函数分支换出或路由切换时自动释放；`onMount(fn)` 在渲染/插入栈之后的微任务运行，回调重新进入所属 owner；`ref` 在子节点追加后、文档连接前触发，对象 ref 卸载时清回 `null`。
- **根与挂载**：`render(root, container)` / `hydrate(root, container, opts?)` 的 `root` 可传节点、片段、数组、信号、响应式节点或 thunk（`() => <App />`）；`render` 会清空容器，`hydrate` 不清空；SSR 渲染窗口内 `effect`、`createResource` 自动拉取与 `onMount` 不执行。
- **`Suspend` 的 SSR 产物结构**：字符串模式（`renderToFragment` / `renderToPage`）等待整棵树后输出 `<!--suspend-->…<!--/suspend-->`，未决 promise 时中间是 fallback 内容。流式模式（`renderToStream` / `renderToStreamPage`）的 pending 边界先输出 fallback 区段 `<!--suspend--><!--suspend-fallback[:id]-->…fallback…<!--/suspend-fallback--><!--/suspend-->`（骨架立即可见、不阻塞后续同步内容），迟到内容在流末尾以 `<template data-kiko-suspend="id">…</template>` + 内联替换脚本追加，浏览器按 id 原位替换 fallback；reject 时同样落入 fallback。水合端采纳 fallback 区段内容（剥离区段标记，传输模板与替换脚本不计为多余节点），随后由客户端 `Suspend` 逻辑换入真实内容。
- **`hydrate()` 的前提**：两端组件树一致、`createSignal` 创建顺序一致（数量失配会 `console.error` 报出两端计数）。服务端嵌入了信号状态（`script#kiko-state`，`renderToPage` 默认嵌入）会被自动恢复；也可以显式传 `hydrate(root, el, { state })`。
- **水合失配与恢复**：错位（tag/节点类型/文本/注释标记/多余节点）默认 `console.error`（带采纳路径与位置）；`opts.onMismatch(mismatch)` 每次失配都会收到结构化诊断（`kind` / `message` / `path` / `position` / `expected` / `found` / `recovered` / `strict`）。`opts.recover` 选择策略：`"warn"` 只报告并保持既有对齐行为，`"client"` 用客户端重建/回填替换错位节点（DOM 以客户端为准），`true`/`false` 是 `"client"`/`"warn"` 的别名。默认开发/测试为 `"warn"`，**生产环境默认 `"client"` 且已恢复的失配静默**（`onMismatch` 仍会调用，便于埋点）；显式 `recover: "warn"` 可在生产保留告警。`opts.strict: true` 始终优先抛错（`onMismatch` 先于 throw 调用）。
- **多根 / 嵌套水合**：每个 `hydrate()` 根持有独立的 `HydrateContext`——游标、`onHydrateCleanup` 登记、`strict`/`recover`/`onMismatch` 都按根归属，顺序水合多个 Islands 不会互相串扰，disposer 只清理自己根。根内再调用 `hydrate()` 时复用什么由内层 `state` 决定：不传 `state` 复用外层恢复窗口，显式传 `state` 则用独立槽位。每次 `hydrate()` 仍必须在单个同步栈内完成，不能并发（异步边界后的恢复见 `docs/design/signal-restore-async.md`）。
- **scoped CSS 的 scope ID 对齐**：`hydrate()` 会先扫描容器（含祖先）里已有的 `data-kiko-vN` 属性与 `<style>` 文本中的选择器，把计数器推进到已占用的最大值，因此客户端后续新建的 `<Style>` 不会复用服务端 `data-kiko-v1`。
- **SSR 信号状态的 JSON 契约**（`serializeSignals` / `restoreSignals` / `signalStateScript`）：默认只做 `JSON.stringify` / `JSON.parse` 往返，零逐值校验、零报错——信号值只承诺 **JSON 语义等价**（有限数 / string / boolean / null / 纯对象 / 数组），其余类型（Date / Map / Set / 类实例 / undefined / NaN…）由 JSON 静默降级。排查类型降级时让**服务端以开发模式运行**（`NODE_ENV=development`，由 Node 环境变量判定、无独立开关）：服务端跑无损 gate，无法完美转换的值记录错误并在 envelope `l` 字段标记位置；客户端恢复逻辑**常驻且数据驱动**（不读 env、无开关），无条件兑现 `l` 标记并在命中处直接 throw（fail-fast）——生产不报错只因生产服务端从不产出 `l`。类型保真用**依赖注入 codec** `setSignalStateCodec({ encode, decode })`——`encode` 在服务端把值转成可往返的 tag（如 `Date → { $date: iso }`），`decode` 在客户端还原；两端需共享同一份对称实现。
- **dispose 必须调用**：`render` / `hydrate` 返回的 disposer 负责拆除 watcher 与委托根；不调用则根级 cleanup（如 Router dispose）与节点 watcher 永久驻留。

## 事件委托与挂载点

冒泡事件（click、input、change、keydown 等）通过**挂载点级委托**分发：`render` / `hydrate` 的容器和 `createPortal` 的目标各自持有一组监听器，document 上没有 kiko 监听器。这意味着：

- 多个挂载点彼此隔离：app A 里的事件永远不会触发 app B 的 handler；外部 DOM 不受影响。
- `dispose()` 后该挂载点彻底停止观测。
- **不要把 `createPortal` 的目标设为另一个 app 的 `render` 容器**：`render` 的清理会清空整个容器（`innerHTML = ""`），寄居其中的 portal 节点会被一并移除，事件随之失效。portal 目标应使用独立容器（如 `document.body`），或由持有它的 app 全权管理其生命周期。
- 未经 `render` / `hydrate` / `createPortal` 挂载的元素（裸 `jsx` 创建后手动插入 DOM）没有委托根，冒泡事件 handler 不会触发；非冒泡事件（focus、blur 等）始终为直连监听，不受影响。

## 子路径导出

- `@kikojs/dom`：客户端运行时（JSX 工厂、render、控制流）
- `@kikojs/dom/hydrate`：水合入口（`hydrate`、`isHydrating` 等）
- `@kikojs/dom/hmr`：HMR 的 DOM 接线层（注入适配器并安装全局注册表）
- `@kikojs/dom/server`：SSR 运行时（`renderToFragment`、`renderToStream`、
  `renderToPage`、`renderToStreamPage`）与请求级作用域 `withSSRScope`。**并发渲染**（HTTP 服务每请求一段）必须把请求
  处理包进 `withSSRScope(async () => { ... })`，SSR 运行时与信号捕获/恢复状态才
  按请求隔离；串行使用无需包裹。
- `@kikojs/dom/jsx-runtime` / `@kikojs/dom/jsx-dev-runtime`：JSX 运行时入口（`jsx`、`jsxs`、`jsxDEV`、`Fragment`）
- `@kikojs/dom/react-portal`：React ↔ kiko 桥接

## 文档

- 官网：<https://kiko-js.github.io/kiko/>
- 源码：<https://github.com/kiko-js/kiko>
