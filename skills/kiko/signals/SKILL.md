---
name: kiko/signals
description: >-
  kiko 的响应式核心：createSignal、computed（只读、禁止内部写信号）、
  effect（微任务批量、错误隔离、可嵌套、清理作用域、SSR 跳过）、batch、untrack、
  on 依赖辅助、onCleanup、watchValue / toSignalValue / createWatcher。
  处理「如何声明可变状态、如何派生、如何跑副作用」。
type: sub-skill
library: kiko
requires:
  - kiko
---

# Signals（@kikojs/signal）

所有信号都是标准 TC39 `Signal.State<T>` / `Signal.Computed<T>`（基于 signal-polyfill）。读取用 `.get()`，写入用 `.set()`。

## 可变状态：createSignal / isSignal

```ts
import { createSignal, isSignal } from "@kikojs/signal"

const count = createSignal(0) // Signal.State<number>
count.get() // 0
count.set(1)
count.set(count.get() + 1) // Signal.State 不支持函数式更新：set(v => ...) 会把函数当值存进去

isSignal(count) // true；同时识别 State、Computed 与 kiko 响应式节点
```

- `@kikojs/signal` 与 `@kikojs/dom` 的 `createSignal` 行为一致：都返回标准 `Signal.State`，并在加载了 `@kikojs/dom` 运行时后通过 `kiko:signal-hooks` 参与 **SSR 信号捕获/恢复** 与 **HMR 状态复用**；没有这些钩子时就是普通 `State`。
- SSR 恢复到 async / 乱序场景可传 `createSignal(initial, { key: "stable-id" })`（两端同一 key）：服务端记录 key，客户端按键恢复，未 key 信号维持位置恢复；key 在每次捕获/页面内唯一。
- `isSignal` 识别：带 `Symbol.for("kiko.reactive-node")` 品牌的响应式节点（store 节点、`For` 访问器、路由快照）、polyfill 的 `State`/`Computed`、跨副本的同名构造，以及 get+set 鸭子类型对象；`Map` / `Set` / `Headers` / `URLSearchParams` 等集合对象被显式排除。

## 派生：computed

```ts
import { computed } from "@kikojs/signal"

const double = computed(() => count.get() * 2) // Signal.Computed<number>
```

- 惰性、按依赖缓存；依赖不变时重复 `.get()` 不重跑。
- **只读**：在 `computed` 函数体内调用 `set()` 会抛 `Error("Signal writes are not allowed inside a computed")`。
- `computed` 求值期间会清空作用域，`onCleanup` 不会泄漏到外层 effect / 组件 owner。
- `derived` **已移除**（旧别名不再导出），一律用 `computed`。

## 副作用：effect

```ts
import { effect } from "@kikojs/signal"

const stop = effect(() => {
  console.log("count =", count.get())
  return () => console.log("cleanup") // 返回函数即 cleanup，重跑前与 dispose 时执行
})
stop() // 幂等停止
```

- 创建时**同步执行一次**；重跑是微任务批量 + 去重的：同一 flush 内多次写入只触发一次。
- **错误隔离**：`fn` 抛错经宿主 `reportError` 上报，不阻断兄弟 effect 或后续重跑；连续自调度超过上限的 effect 被单独丢弃并报告循环依赖。
- **清理**：返回式 cleanup 与 `onCleanup` 注册项在同一 scope 中按注册逆序执行；cleanup 在 `untrack` 内运行（其中的读取不成为依赖）；单个 cleanup 抛错被吞掉。
- **嵌套 effect 归外层所有**：外层 effect 重跑 / dispose 时，自动 dispose 其上次运行中创建的内层 effect。
- **SSR 跳过**：SSR 渲染窗口内 `effect` 不调用 `fn`、不注册 watcher，返回 no-op disposer。需要服务端数据时用 `createResource({ manual: true })` + `load()` 或路由 loader。

## 批量与不订阅

```ts
import { batch, untrack } from "@kikojs/signal"

batch(() => {
  a.set(1)
  b.set(2) // 只触发一次 flush
})

effect(() => {
  untrack(() => console.log(count.get())) // 读取但不建立依赖
})
```

`batch` 只推迟 effect 运行，不冻结 signal 值；嵌套安全，最外层退出时才 flush。**刷新仍在微任务中**：`batch()` 返回时副作用尚未同步执行。`batch` 只合并同步执行的部分，异步 `fn` 在 `await` 之后的写入不会被等待。

## 依赖辅助：on

`on(deps, fn, { defer? })` 只在 deps 变化时执行 fn，fn 内的其他读取不订阅（SolidJS 风格）。deps 是 getter 或 getter 数组；fn 收到上一次依赖值（首次为 `undefined`）。

```ts
effect(
  on(
    () => source.get(),
    prev => console.log("prev:", prev, "now:", source.get()),
  ),
)
effect(on([() => a.get(), () => b.get()], prev => console.log(prev), { defer: true }))
```

## 清理作用域：onCleanup

在 effect 内调用，注册当前作用域的清理函数；不在 effect 内时，若处于渲染层建立的**组件 owner**（组件体直接调用）则随组件卸载 / 节点回收（For 条目移除、Show 函数 children 换出、路由切换）执行；两者都不在（纯 signal 顶层、`computed` 内）是 **no-op**（`computed` 求值期间显式抑制 owner 登记）。Show 静态 children 在换出期间保留绑定、换回复用。

```ts
effect(() => {
  const sub = someExternal().subscribe(cb)
  onCleanup(() => sub.unsubscribe())
})
```

## 工具：watchValue / toSignalValue

```ts
import { toSignalValue, watchValue } from "@kikojs/signal"

toSignalValue(x) // x 是信号 / 响应式节点则 .get()（建立依赖追踪），否则原样返回

const watcher = watchValue(count, v => console.log("value:", v)) // 变化时回调（微任务）
watcher?.dispose() // 永久停止；也支持 watcher.unwatch(count)
```

- 对普通值立即回调一次并返回 `null`。
- 信号 / 响应式节点（store 节点、`For` 访问器、路由快照）按需归一化为可监听信号后订阅；回调里读取原始源（store 快照保持冻结）。
- 回调在微任务运行；抛错经 `reportError` 上报后仍会重新武装（`watch()` 无参，避免重复追加 source）。
- 返回的 watcher 支持 `dispose()`；`unwatch()` 接受真实信号或原始响应式节点，移除最后一个 source 后 watcher 永久停止（队列中的微任务不会复活它）。

## 底层观察者：createWatcher

`createWatcher(cb)` 封装 `Signal.subtle.Watcher`：`watcher.watch(sig)` 添加、`unwatch(sig)` 移除。注意 polyfill 的 watcher 是**一次性**的——回调触发后需自行重新 `watch`；且回调在通知阶段同步触发，回调内直接读信号会抛 "signal read during notification phase"（用 `watchValue` 或 `queueMicrotask` 规避）。

```ts
const w = createWatcher(() => console.log("dirty"))
w.watch(count)
```

## 陷阱

- 在 effect/computed 之外读取信号不会建立依赖；组件体只执行一次，`.get()` 出现在组件体顶层只是一次快照。
- 信号作为 JSX 子节点 / 属性直接传值即可自动绑定（见 `kiko/dom-rendering`），无需手动 `watchValue`。
- `onCleanup` 与 `computed` 内的清理互不干扰：`computed` 内部会清空作用域，避免清理泄漏到外层 effect。
- 异步回调（`await` 之后、事件处理器）里创建的 `effect` / `createResource` 不在组件 owner 内，需要自行调用返回的 `dispose()`。
