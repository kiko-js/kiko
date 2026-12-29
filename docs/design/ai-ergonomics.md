# 设计记录：AI 易用性审计

- **日期**：2026-12-29
- **状态**：已落地（实现提交 `23b5d69`）
- **范围**：`packages/signal`、`packages/dom`、`packages/router` 的公共语义与诊断；
  `docs/`、`README`、`skills/` 同步更新
- **原则**：同一概念在客户端、SSR 与水合中保持同一语义；错误尽早、带位置地暴露；
  文档与 skill 描述的行为必须等于实现，而不是期望

## 结论

这次审计不增加新的大功能，而是消除“写起来像能行、跑起来语义不同或静默失效”的
边界。核心是四个契约：

1. **响应式源只有一个识别契约**：标准信号与 kiko 代理节点都能被 `isSignal()` 识别，
   并被 JSX、`Show`、`For`、`watchValue` 等消费点统一归一化；
2. **副作用有明确归属**：组件体内创建的 `effect` / `createResource` / `onCleanup`
   归组件 owner，卸载或分支换出时自动释放；
3. **客户端 / SSR / 水合行为对齐**：属性序列化、生命周期、失败诊断在各路径一致；
4. **API 错误快速失败**：不再把函数源码渲染成文本，不再静默忽略重复 key、错误 getter
   或越权的 store 写入。

## 关键决策

### 1. 统一响应式节点品牌

- `store` 节点、`For` 的 `item` / `index` 访问器与路由 `ReactiveSnapshot` 都带
  `Symbol.for("kiko.reactive-node")` 品牌；`isSignal()` 识别该品牌，同时仍识别标准
  `Signal.State` / `Signal.Computed` 与 get+set 鸭子类型对象，并显式排除 `Map` / `Set` /
  `Headers` / `URLSearchParams` 等集合。
- DOM 的绑定、控制流与 `watchValue` 在消费点把品牌节点归一化为真实可 watch 的信号，
  修复了 watcher 源重复累积的问题。
- 类型面导出 `MaybeSignal<T>`、`ReactiveAccessor<T>` 与 `Renderable`；
  `Component<P>` 返回 `Renderable`，`JSX.Element` 即 `Renderable`。

### 2. `createSignal` 跨包一致

- `@kikojs/signal` 的 `createSignal` 通过 `kiko:signal-hooks` 全局钩子接入
  `@kikojs/dom` 的 SSR 捕获/恢复与 HMR 复用，与 `@kikojs/dom` 自带的
  `createSignal` 行为一致；未加载 DOM 时保持普通 `Signal.State`。
- SSR 渲染窗口内 `effect` 不执行，`createResource` 不自动拉取，`onMount` 不运行；
  需要服务端数据时用显式 `load()` / `createResource({ manual: true })` 或路由 loader。
- `createResource` 新增 `autoDispose`（默认 `true`）。`manual: true` 只关闭自动拉取，
  不关闭 owner 归属；要完全手动管理生命周期才传 `autoDispose: false`。

### 3. 生命周期与清理

- 新增 `onMount(fn)`：在渲染/插入栈之后的微任务运行，回调重新进入所属 owner，其中创建
  的副作用与返回的清理随 owner 释放；owner 已释放时跳过。
- `ref` 在子节点追加完成后、文档连接前触发；对象 ref 在卸载时清回 `null`（仅当仍指向
  该元素）；函数 ref 返回的 cleanup 随节点清理。
- 直接（非委托）事件监听器随节点清理；委托 handler 的 `e.currentTarget` 为持有该
  handler 的元素。

### 4. 属性与 children 的客户端 / SSR 对齐

- `style` 支持 camelCase 与 `--custom-properties`，更新时移除旧键；`dataset` 映射
  `data-*` 并移除消失的键；`checked` / `selected` 走 IDL 属性并同步属性；客户端与
  SSR 输出一致。
- `key` 从 JSX 类型移除并在运行时忽略（kiko 不做 reconciliation）；列表复用改用
  `For` 的 `getKey`。
- 普通元素 / Fragment / `<style>` 的 children 槽位传普通函数时抛 `TypeError`；只有
  控制流组件接受渲染 thunk，事件处理器 / `ref` / `getKey` 等 prop 仍接受函数。

### 5. 控制流的可预测性

- `Show` 的 `when` 与 `For` 的 `each` 必须是值或响应式源；传 getter 函数直接抛错，
  避免“看起来响应式但只是快照”的静默错误。
- keyed `For` 的 `item` 与 `index` 都是响应式访问器，可调用、`.get()` 或直接
  `{item}` / `{index}` 绑定；重复 key 在客户端、水合与 SSR 均抛 `TypeError`。
- 非 keyed `For` 的 `index` 在重排时响应式更新；重复条目回退整表重建。
- `Show` / `Suspend` 的函数 fallback 作为渲染 thunk；静态分支保留绑定、换出后可复用。

### 6. 根形态与挂载语义

- `render(root, container)` 与 `hydrate(root, container, opts?)` 都接受节点、片段、数组、
  信号、响应式节点或 `() => node` thunk；`render` 清空容器，`hydrate` 不清空。
- `hydrate` 每根持有独立 `HydrateContext`；水合前校验并采纳 SSR `<Style>`，把 scope
  计数器推进到已占用最大值。
- `createPortal` 动态根 / 子节点替换时正确清理，SSR 调用仍抛错。

### 7. 路由快照与数据层

- `ReactiveSnapshot` 的字段读取是时点快照，快照本身是可被 `isSignal()` 识别的响应式源；
  响应式字段访问用 `computed(() => useParams().id)`。
- 路由数据层（`loader` / `head` / `status` / `notFound` / `router.ready` /
  `serializeRouterData` / `hydrate` 路由树）与本次审计一致：loader 在导航提交前并行执行
  并阻塞导航，参数变化重跑 loader 但不重建组件；head 按父→子合并；SSR 水合数据在匹配链
  一致时跳过重复 loader。

### 8. 文档与 skill 同步

- 文档站（signal / dom / router / hmr / guide / tutorial）、各包 README、根 README 与
  `skills/kiko/**` 同步到当前实现；`router` 文档补齐 loader、head、状态码、hydration
  data、SSR 与水合；`dom` 文档修正并发 SSR 与 Router SSR 的过时描述。
- `skills/kiko/SKILL.md` 作为入口，子技能按需加载；README 增加给 AI agent 的加载说明。

## 破坏性变更（v0 按 minor 处理）

- store 节点现在是响应式源（`isSignal` 为 `true`），且 `createStore` 深克隆初始普通容器；
- `key` 从 JSX 类型移除；
- `hydrate` 接受节点或 thunk（不再限定某种根形态）；
- keyed `For` 的 `item` / `index` 变为 `ReactiveAccessor`，重复 key 抛 `TypeError`。

## 验收

- 新增/扩充分组验收测试：`packages/dom/test/audit-acceptance.test.tsx`、
  `packages/signal/test/audit-acceptance.test.ts`、`packages/router/test/reactive-source.test.tsx`
  等，覆盖信号统一、store 集成、控制流、生命周期、SSR 副作用、根形态与边界回归。
- 全量测试、`bun run typecheck`、`bun run docs:typecheck` 通过。
- 文档与 skill 已按本记录同步；相关行为变更需同时更新实现、测试、文档站与对应 skill。
