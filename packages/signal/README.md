# @kikojs/signal

基于 [signal-polyfill](https://github.com/nicolo-ribaudo/signal-polyfill)（TC39 Signals 提案 polyfill）的信号原语工具集。`createSignal` 返回标准的 `Signal.State<T>`，任何消费标准 TC39 Signals 接口的库都可以直接使用；`batch`、`untrack`、`on`、`createStore` 等辅助能力纯粹是增量扩展，不会改变信号本身的行为。

加载 `@kikojs/dom` 后，本包的 `createSignal` 会通过共享的 `kiko:signal-hooks` 全局钩子接入 SSR 信号捕获/恢复与 HMR 状态复用，行为与 `@kikojs/dom` 的 `createSignal` 一致；单独使用时就是普通的 `Signal.State`。传 `createSignal(initial, { key: "name" })` 可为信号指定稳定的 SSR 恢复身份：服务端把 key 随值写入状态信封，客户端按 key 恢复（创建顺序不同或 `await` 之后创建也能取回服务端值）。

## 安装

```bash
bun add @kikojs/signal
# 或
npm install @kikojs/signal
```

`signal-polyfill` 是 peer dependency（安装时由包管理器自动带上）；同一运行时只能有一份实例——重复副本会让 watcher/effect 静默失效，入口加载时用 `globalThis[Symbol.for("kiko:signal-polyfill")]` 做单例检查，检测到重复即抛错。

## 快速开始

```ts
import { createSignal, computed, effect } from "@kikojs/signal"

const count = createSignal(0)
const doubled = computed(() => count.get() * 2)

effect(() => {
  console.log(`count = ${count.get()}, doubled = ${doubled.get()}`)
})

count.set(1) // count = 1, doubled = 2
```

## API

- **信号**：`createSignal(initial, { key?: string })`、`isSignal`、`createWatcher`。可选 `key` 提供跨 SSR 水合的稳定恢复身份（唯一、重复 key 在捕获序列化/恢复时 fail-fast；不传 key 时保持原有按位置恢复语义，旧信封无 `k` 仍兼容）；`createSignal` 仍返回标准 `Signal.State`。`Signal.State.set(value)` **直接存储传入的值，不支持函数式更新**——`sig.set(v => v + 1)` 会把函数本身存进信号（之后 `sig.get()` 返回该函数，不会算出新值）；需要基于旧值更新时请先读取再写入：`count.set(count.get() + 1)`，或把派生值放进 `computed`。`isSignal` 识别标准 `Signal.State` / `Signal.Computed`、带 `Symbol.for("kiko.reactive-node")` 品牌的响应式节点（store 节点、`For` 访问器、路由快照）以及 get+set 鸭子类型对象；`Map` / `Set` / `Headers` / `URLSearchParams` 等集合对象被排除。
- **派生**：`computed`、`toSignalValue`、`watchValue`。`computed` 返回只读 `Signal.Computed`，在函数体内写信号会抛错；旧的 `derived` 别名已移除。`watchValue` 接受普通值或响应式节点，返回可 `dispose()` / `unwatch(...)` 的 watcher。
- **副作用**：`effect`（批处理、错误隔离、清理作用域、嵌套 effect 归外层所有、SSR 渲染窗口内跳过）、`onCleanup`、`on`（显式依赖）。在组件体（不在 effect 内）直接调用 `onCleanup` / `effect` / `createResource` 时，由渲染层建立的组件 owner 持有，组件卸载、节点回收（For 条目移除、Show 函数 children 换出）或路由切换时自动释放；`await` 之后或事件处理器里创建的副作用需自行 `dispose()`。
- **调度**：`batch`（合并写入，刷新仍在微任务中，`batch()` 返回时副作用尚未同步执行）、`untrack`（不订阅读取）
- **Store**：`createStore`（代理式细粒度状态）、`ref` / `isRef` / `REF` / `STORE_RAW`。store 节点本身带响应式节点品牌，可直接用于 JSX / `Show` / `For` / props / `watchValue`（`.signal` 仍可用）。
  初始普通对象/数组会被深克隆（不会冻结调用方对象）；读取返回深冻结快照（保留对象身份并缓存，重复读取不重走子树）；
  store 不可变：`store.a.set(...)` / `store.a.b.c.set(...)` 或 `store.items.set([...])`。数组支持索引写入与
  `store.items.length.set(n)`（截断/扩展并联动 `length` 与索引信号）；非索引 key、`push()` 等原生 mutator 会明确抛错。
  `computed` 内写 store 会在提交 root 前被拒绝（冷热路径一致）。
  不透明终结点（Map / Set / Date / 类实例，以及 `ref()` 之下）：整值 `.get()` 返回原始快照（按引用、不冻结、内部变更不追踪），
  整体替换用 `.set(next)`。`store.m.get(key)` 这类带参 `.get()` 不再静默返回整个对象，而是抛 `TypeError`——先
  `store.m.get()` 取快照再调用集合自身方法（如 `store.m.get().get(key)`），或整体 `store.m.set(new Map(...))`；
  `store.m.set(key, value)` 这类多参 `.set()` 同样抛 `TypeError`（只接受单参整体替换）。普通容器上的带参 `.get()` /
  多参 `.set()` 也按同一原则拒绝。`delete store.o.x` 不再静默 no-op：代理的 `deleteProperty` 统一抛 `TypeError`，
  请用不可变替换（如 `store.o.set({ ...store.o.get(), ... })` 去掉 key，数组用 `store.items.set(...)`）。
  不提供 draft / `produce` 批量写 API；批量更新请对快照做不可变修改后整体 `.set()`，或按路径多次单值 `.set()`（同步读取按最新值生效）。
- **资源**：`createResource`（异步数据加载）。`fetcher(source, { signal })` 收到 `AbortSignal`：新请求 / `refetch()` / `dispose()`
  会中止在途请求；`source` getter 的依赖会被追踪，而 fetcher 内部的信号读取不会成为重新拉取的依赖（fetcher 在 `untrack` 内调用）。
  `manual: true` 只关闭自动监听与自动拉取，改由调用方 `load(source?)` / `refetch()` 显式驱动；它**不**关闭 owner 归属，默认仍随 effect scope / 组件 owner 自动释放（`autoDispose` 默认 `true`，要完全手动管理生命周期请传 `autoDispose: false`）。`resource.ready` 是最近一次
  拉取的完成承诺，resolve 为数据（错误仍经 `error` 信号暴露）。SSR 渲染窗口内不会自动拉取。
- **事件**：`createEmitter`（类型化事件管道）

## 文档

- 官网：<https://kiko-js.github.io/kiko/>
- 源码：<https://github.com/kiko-js/kiko>
