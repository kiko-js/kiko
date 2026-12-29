---
name: kiko/async
description: >-
  @kikojs/signal 的异步与事件工具：createResource 把异步拉取映射为
  data/loading/error 三个标准 Signal.State，支持依赖驱动重拉、并发安全、
  AbortSignal、manual/load()/ready 与自动释放；createEmitter 提供类型化事件总线
  （on/once/off/emit/hasListeners/clear）。
type: sub-skill
library: kiko
requires:
  - kiko
  - kiko/signals
---

# Async（@kikojs/signal）

## createResource：异步数据

把一次（或依赖驱动的多次）异步拉取映射为三个信号，返回 `{ data, loading, error, load, refetch, dispose, ready }`。

```ts
import { createResource, createSignal } from "@kikojs/signal"

const userId = createSignal(1)

const user = createResource(
  async (id, { signal }) => {
    const res = await fetch(`/api/users/${id}`, { signal })
    return res.json()
  },
  {
    initial: null,
    source: () => userId.get(),
  },
)

// data / loading / error 本身就是 Signal.State（没有 .signal 子对象）
user.data.get() // 当前数据（加载中为 initial / undefined）
user.loading.get() // 是否有请求在途
user.error.get() // 最近一次错误；无错误为 null
user.load() // 显式拉取一次（可选传入 source 值），返回本次结果 Promise
user.refetch() // 用当前 source 值手动重拉
user.dispose() // 停止监听与在途请求
await user.ready // 最近一次拉取的完成 Promise（resolve 为数据，错误仍经 error 暴露）
```

行为：

- `source` 为 getter，其内读取的信号依赖变化时**自动重新拉取**；`fetcher(source, { signal })` 收到当前 source 值与 `AbortSignal`（新请求 / `refetch()` / `dispose()` 时 abort）。`source` 在拉取内求值，抛错进入 `error` 态并结束 loading。
- **并发安全**：序号守卫保证旧请求的迟到结果不会覆盖新请求；`fetcher` 在 `untrack` 内调用，fetcher 内部的同步读取不会成为重新拉取的依赖。
- **生命周期**：在 effect 内创建时随作用域自动 `dispose`；在组件体（含 Show / For / 路由组件等）内直接创建时随组件 owner 自动 `dispose`，组件卸载 / 节点回收（For 条目移除、Show 函数 children 换出）/ 路由切换时释放。模块顶层或纯 signal 环境创建仍需手动 `dispose()`，否则请求与监听泄漏。
- **`manual: true`**：只关闭自动监听 source 的 effect / 自动拉取，改由调用方通过 `load()` / `refetch()` 显式驱动；**不**关闭 owner 归属——默认仍随所在 effect scope / 组件 owner 自动 `dispose()`。需要完全手动管理生命周期时传 `autoDispose: false`。
- **`autoDispose`**：默认 `true`，通过 `onCleanup(dispose)` 登记；`false` 时不登记清理，调用方必须自行 `dispose()`。在 effect / 组件之外创建时 `onCleanup` 是 no-op，此选项无实际影响。
- **SSR**：渲染窗口内 `effect` 不执行，因此默认不会自动拉取；需要服务端数据时在渲染外显式 `load()` 并等待 `ready`（或用路由 loader）。
- `dispose()` 幂等，会把 `loading` 复位为 `false`；dispose 后 `refetch()` / `load()` 不生效。

## createEmitter：类型化事件总线

```ts
import { createEmitter } from "@kikojs/signal"

// 事件名 → 载荷类型（不是函数签名）
const em = createEmitter<{ open: number; close: void }>()
const off = em.on("open", id => console.log("open", id)) // id: number
em.once("open", id => console.log("once", id))

em.emit("open", 1)
off() // 移除该监听（幂等）
em.hasListeners("open") // 事件名可省略：是否有任意监听
em.clear() // 也可只清某个事件：em.clear("open")
```

- 事件名由泛型 `EventMap` 约束，`on`/`emit` 类型安全；`once` 只触发一次（需用其返回的函数取消，`off` 传原 listener 无法移除）。
- `emit` 对监听者做快照，监听者在派发期间增删不影响本轮；无监听时 no-op。
- 监听者抛错会**直接向 `emit` 调用方传播**（需自行 try/catch）。
- 适合轻量发布/订阅，不引入信号依赖。

## 在 JSX 中消费

三个状态信号可直接交给 `Show`/`For` 或放进 JSX：

```tsx
/** @jsxImportSource @kikojs/dom */
import { createResource } from "@kikojs/signal"
import { Show, For } from "@kikojs/dom"

function UserList() {
  const { data, loading, error } = createResource(() => fetchUsers())

  return (
    <div>
      {loading} {/* 布尔信号直接绑定 → 文本节点 */}
      <Show when={error}>{e => <p>出错了: {String(e)}</p>}</Show>
      <Show when={data}>{list => <For each={list}>{u => <li>{u.name}</li>}</For>}</Show>
    </div>
  )
}
```

更结构化的条件/列表渲染见 `kiko/control-flow`。
