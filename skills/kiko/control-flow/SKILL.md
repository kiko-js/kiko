---
name: kiko/control-flow
description: >-
  @kikojs/dom 的控制流组件：Show（条件渲染，静态/函数分支与 fallback thunk）、
  For（列表——默认按条目身份复用，keyed 的 item/index 都是响应式访问器）、
  ErrorBoundary（捕获渲染同步错误与 Suspend / 异步路径错误、可 reset）、
  Suspend（异步挂起、嵌套异步组件锚点替换、序列超车、reject 路由到 ErrorBoundary）、
  NoSSR（SSR 抠洞、客户端水合后填充）、lazy（懒加载模块）。
  含 fail-fast 诊断（重复 key、getter 函数、普通函数 children）。SSR 与水合路径自动切换。
type: sub-skill
library: kiko
requires:
  - kiko
  - kiko/dom-rendering
---

# 控制流（@kikojs/dom）

`Show`/`For`/`ErrorBoundary`/`Suspend`/`NoSSR`/`lazy` 构建在信号 + 标记锚点上。组件函数只执行一次，切换由内部信号驱动，SSR/水合路径自动选择。

## Show：条件渲染

```tsx
import { Show } from "@kikojs/dom"

<Show when={user} fallback={<p>loading</p>}>
  <h1>已登录</h1>
</Show>

<Show when={user}>{u => <h1>{u.name}</h1>}</Show> // 需要 when 的值时用函数 children
<Show when={error} fallback={e => <p>出错了: {String(e)}</p>}>…</Show> // 函数 fallback 收到假值
```

- `when` 可为值或信号 / 响应式节点（store 节点、`For` 访问器、路由快照）；**只有响应式源才订阅更新**（`when={count.get() > 0}` 是快照）。传普通 getter 函数会抛 `TypeError`。
- 真值按 JS `Boolean()` 判断：`false` / `null` / `undefined` / `""` / `0` / `0n` / `NaN` 渲染 `fallback`。
- **静态 children / fallback** 缓存同一批节点：换出期间保留 watcher 与副作用，换回复用；真值不变时跳过 DOM 重插。
- **函数 children / fallback** 是渲染 thunk，每次 `when` 通知都重跑（不短路），各自获得独立 owner；换出时释放本次节点与 owner。函数 children 收到真值，函数 fallback 收到当前假值。

## For：列表渲染

```tsx
import { For } from "@kikojs/dom"

// 默认（无 getKey）：按条目身份（SameValueZero）复用——对象移动/重排不重建
<For each={items}>
  {(item, index) => <li>{item.name}: {index()}</li>}
</For>

// 显式 keyed：children 收到 item 访问器，原位更新不重跑
<For each={items} getKey={i => i.id}>
  {(item, index) => <li>{item().name}: {index()}</li>}
</For>

// 访问器可直接绑定：{item} / {index} 与 item() / .get() 等价
<For each={items} getKey={i => i.id}>
  {(item, index) => <li>{item} #{index}</li>}
</For>
```

- **默认（无 `getKey`）**：同一对象/原始值换位 → DOM 节点被移动、children 不重跑；children 收到**条目值**，`index` 是响应式 `ReactiveAccessor<number>`（重排时就地更新）。重复身份（同一引用出现两次，或重复原始值如 `["a","a"]`）会回退整表重建（正确但无复用）。需要避免时用 `getKey`。
- **显式 `getKey`**：同 key 节点复用，children 至多执行一次；children 收到 `item: ReactiveAccessor<T>` 与 `index: ReactiveAccessor<number>`。访问器可调用（`item()`）、可 `.get()`，也可直接 `{item}` / `{index}` 绑定；读取才追踪，原位替换 item 时节点不重建、绑定就地更新。对象字段用 `computed(() => item().field)` 保持响应式。
- `each` 可以是任意响应式源（信号、store 节点、访问器、路由快照）或普通数组；传 getter 函数会抛 `TypeError`。
- **keyed 重复 key 抛 `TypeError`**（客户端、水合、SSR 一致，错误含重复 key 与首末下标）；非 keyed 重复条目回退整表重建。

## ErrorBoundary：错误边界

```tsx
import { ErrorBoundary } from "@kikojs/dom"

const view = (
  <ErrorBoundary fallback={e => <p>{String(e)}</p>} onError={console.error}>
    <Expensive />
  </ErrorBoundary>
)
```

- children 可直接写组件（惰性占位），也可传 `() => node` thunk：**thunk 形态在 reset 后会重跑组件体**，裸形态复用同一批节点。
- **捕获范围**：渲染路径的同步错误（初始挂载 + 信号驱动重渲染，包括组件体同步抛错）以及**异步路径错误**——`Suspend` / 嵌套异步组件 promise reject、解析出的内容求值抛错，都会沿 owner 链交给最近的 `ErrorBoundary`（设置 `errorSignal` / `onError` / fallback），并由 `reset` 重试异步 children。事件处理器 / 普通异步回调中抛出的错误仍不捕获，走宿主 `reportError`。
- **边界失效**：边界已卸载或已处于错误态（`errorSignal !== null`）时不再接管异步错误，调用方（如 `Suspend`）退回 `reportError` 并保留 fallback；嵌套边界按最近者隔离。
- 出错后 `errorSignal` 记录错误、`onError` 被调用并渲染 `fallback`；写入 `resetSignal`（需是**不同**的值，如计数器）触发重试。
- `fallback` 为函数时每次按错误重建；静态 fallback 缓存复用。

## Suspend：异步挂起

```tsx
import { Suspend, lazy } from "@kikojs/dom"

const view = (
  <Suspend fallback={<p>加载中…</p>}>
    <Card />
  </Suspend>
)
```

- children 可为：零参渲染 thunk / promise / 含 promise 的数组 / 值为 promise 或节点的信号 / 普通节点。带品牌的可调用响应式访问器按值处理，不会被当 thunk 调用。
- `fallback` 可为静态值（缓存保留）或零参渲染 thunk（每次挂起重建，换出释放）。
- 挂起时先渲染 `fallback`，全部 settle 后换入结果；**序列超车**：信号变化时旧请求的迟到结果被丢弃并清理，不覆盖新内容。
- **嵌套异步组件**：`<Suspend><section><AsyncCard /></section></Suspend>`（以及数组 / 嵌套数组里的异步组件 / `lazy`）会被一并收集——每个未决 promise 先在原位放注释占位锚点，全部 settle 后把解析内容按锚点原位替换，再整批换入（期间保留 fallback）；已 resolve 的异步组件按占位缓存复用，不重跑；旧代际的节点与 effect 随代际 owner 释放；`await` 后创建的 effect 可用 `captureOwner()` 归属：见 `kiko/dom-rendering`。
- **reject 处理**：任一 promise 解析失败（顶层 / 嵌套）时，先清理当前代际；若 owner 链上有未失效的 `ErrorBoundary` 则由它接管（fallback / onError / reset），否则 `reportError` 并保持 `fallback`；Suspend 之外的 Promise 仍抛错（嵌套异步组件在 Suspend 外消费同样报错）。
- **SSR 差异**：字符串模式（`renderToFragment` / `renderToPage`）下 `ErrorBoundary` 会捕获 `Suspend` / 异步子组件的 reject 并渲染 boundary fallback（嵌套边界最近者接管）；**流式模式**（`renderToStream` / `renderToStreamPage`）无法撤回已 flush 的内容，`ErrorBoundary` 不包裹异步子树——异步 reject 仍保持 Suspend fallback + `reportError`，不会切到 boundary fallback（需要 boundary fallback 时用字符串 SSR 或客户端水合）。
- 组件只执行一次，Suspend 只适合**一次性初始化**；需要响应式刷新用 `effect` 或 `Show`。

## NoSSR：静态页抠洞

```tsx
import { NoSSR } from "@kikojs/dom"

const view = (
  <NoSSR
    fallback={
      <ul>
        <li class="skeleton">骨架屏…</li>
      </ul>
    }
  >
    <Timeline /> {/* 服务端不执行，水合后客户端填充 */}
  </NoSSR>
)
```

- **SSR**：只输出 `fallback`，children 在服务端永不执行（不占信号槽、不调浏览器 API）。
- **水合**：先采纳骨架，微任务后换入真实 children；宿主在填充前 dispose 会取消填充并保留骨架。
- **纯客户端**：直接渲染 children。children 可直接写组件，也可传 thunk；洞内异步内容自行包 `<Suspend>`。

## lazy：懒加载模块

```tsx
import { lazy } from "@kikojs/dom"

const Card = lazy(() => import("./Card").then(m => m.default))
// 测试：lazy(() => Promise.resolve(() => <div class="card">card</div>))
```

- 返回 `AsyncComponent<P>`：加载中渲染占位，加载完成渲染真实组件；并发调用共享同一次加载，失败会清缓存以便重试。
- 通常与 `Suspend` 组合；SSR 端等待模块解析后再输出。

## SSR / 水合

每个组件在 `isHydrating()` 时走水合路径，服务端走字符串路径，客户端走 DOM 路径（运行时自动路由）：

- `Show`：SSR 输出与客户端首帧一致（falsy → fallback）；静态/函数分支语义一致。
- `For`：按 key 对齐节点；水合采纳的节点同样复用；重复 keyed key 在水合端也抛错。
- `Suspend` / 未决 `lazy`：水合端先用异步探针（按 SSR 文档序执行惰性组件、不消费游标）收集嵌套 promise；全部已 resolve 时直接采纳，未决时先采用既有节点、settle 后替换；迟到结果直接丢弃。
- `ErrorBoundary`：静态采用，同步出错或异步路径 reject 时客户端侧接管（`reset` 后重试）。
- `NoSSR`：SSR 骨架 → 水合后填充。
- 流式 SSR 下 scoped `<Style>` 被丢弃并告警（见 `kiko/ssr`）。

## 陷阱

- 不要依赖组件函数重跑来更新控制流——把条件/数据做成信号。
- `Show` 的 `when` 传 boolean 表达式会失去响应性；传信号、响应式节点或 `computed`。传 getter 函数会直接报错。
- `For` 的 `each` 同理：传 signal / store 节点 / 数组，不要传 `() => list.get()`。
- 控制流组件返回 `DocumentFragment`，锚点为注释标记。
- 普通元素 / Fragment 的 children 槽位不接受普通函数；只有控制流组件接受渲染 thunk。
