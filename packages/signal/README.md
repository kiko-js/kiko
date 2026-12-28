# @kikojs/signal

基于 [signal-polyfill](https://github.com/nicolo-ribaudo/signal-polyfill)（TC39 Signals 提案 polyfill）的信号原语工具集。`createSignal` 返回标准的 `Signal.State<T>`，任何消费标准 TC39 Signals 接口的库都可以直接使用；`batch`、`untrack`、`on`、`createStore` 等辅助能力纯粹是增量扩展，不会改变信号本身的行为。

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

- **信号**：`createSignal`、`isSignal`、`createWatcher`
- **派生**：`computed`、`toSignalValue`、`watchValue`
- **副作用**：`effect`（批处理、错误隔离、清理作用域）、`onCleanup`、`on`（显式依赖）。在组件体（不在 effect 内）直接调用 `onCleanup` / `effect` / `createResource` 时，由渲染层建立的组件 owner 持有，组件卸载、节点回收（For 条目移除、Show 函数 children 换出）或路由切换时自动释放
- **调度**：`batch`（合并写入）、`untrack`（不订阅读取）
- **Store**：`createStore`（代理式细粒度状态）、`ref` / `isRef` / `REF`。读取返回深冻结快照（保留对象身份并缓存，重复读取不重走子树）；
  store 不可变：`store.a.set(...)` / `store.a.b.c.set(...)` 或 `store.items.set([...])`。数组支持索引写入与
  `store.items.length.set(n)`（截断/扩展并联动 `length` 与索引信号）；非索引 key、`push()` 等原生 mutator 会明确抛错。
  `computed` 内写 store 会在提交 root 前被拒绝（冷热路径一致）。
- **资源**：`createResource`（异步数据加载）。`fetcher(source, { signal })` 收到 `AbortSignal`：新请求 / `refetch()` / `dispose()`
  会中止在途请求；`source` getter 的依赖会被追踪，而 fetcher 内部的信号读取不会成为重新拉取的依赖。
  `manual: true` 时不自动拉取、也不随组件 owner 释放：由调用方 `load(source?)` / `refetch()`
  显式驱动并负责 `dispose()`（路由 loader 等需要阻塞导航的场景）；`resource.ready` 是最近一次
  拉取的完成承诺，resolve 为数据（错误仍经 `error` 信号暴露）。
- **事件**：`createEmitter`（类型化事件管道）

## 文档

- 官网：<https://kiko-js.github.io/kiko/>
- 源码：<https://github.com/kiko-js/kiko>
