# 设计记录：信号恢复的同步窗口 vs async/Suspend 子树 —— keyed 恢复（已实现）

- **日期**: 2026-12-31（原记录 2026-09-05）
- **状态**: 已实现（keyed 信号恢复；原「同步窗口」限制保留，未 key 的 async 信号仍无法恢复）
- **决策**: 为 `createSignal` 增加显式 `{ key }` 身份，服务端在状态信封记录 key 表，客户端按 key 恢复；未 key 信号保留旧的位置恢复语义，旧载荷（无 `k`）行为不变。

## 背景

kiko 的 SSR 信号恢复是**位置化 + 同步窗口**：

- 服务端在一个同步渲染栈 + await 整体后 `serializeSignals()`，快照含 async 子树
  （`<Suspend>` 内 lazy / async 组件）awaited 之后创建的信号，按其文档序 ID 排列。
- 客户端 `hydrate()` 是单同步栈：`hydrate()` 返回时（`finally` 里）
  `stopSignalRestore()` 立即关闭恢复窗口。

于是出现不对称：async 子树在两端创建时机不同（SSR awaited / client
post-hydration），按位置消费会错位，且 await 之后创建的信号根本不在窗口内。

## 已实现设计

### 1. 显式 key 身份

- `@kikojs/dom` 与 `@kikojs/signal` 的 `createSignal(initial, { key?: string })`
  均支持（仍返回标准 `Signal.State`，既有调用不变；非字符串 key 抛 `TypeError`）。
- `kiko:signal-hooks` 的钩子更新为 `restore(initial, key?)` / `track(sig, key?)`；
  HMR 的 `takeSignal(initial)` 不涉及 key，行为不变。
- 同一捕获内 key 重复在 `serializeSignals()` fail-fast；信封内 key 重复在
  `restoreSignals()` fail-fast（校验先于任何槽位变更）。

### 2. 信封格式

`{"v":1,"s":[...],"k":[key|null,...]?,"l":[...]?}`：

- `k` 与 `s` 等长；未 key 信号为 `null`。没有任何 key 时不输出 `k`，旧载荷体积不变。
- `l` 仍为无法完美 JSON 化的信号**原始位置**索引；keyed 信号恢复时按原始 index 兑现
  lossy gate 并报 `signal #<index>`。
- 若注册 codec，`k` 不参与 encode/decode（encode/decode 仍逐位置作用于 `s`）。

### 3. 恢复语义（`restoreSignals` / `nextRestoreValue`）

- `restoreSignals` 解析 `k`，建立 key → 原始 index 映射与每位置的已消费位图。
- `nextRestoreValue(key)`：
  - 信封带 `k` 且 key 存在：按 key 取对应原始 index 的值并标记已消费；
  - 同一 key 被消费两次：fail-fast throw（`duplicate signal key ... more than once`）；
  - 信封带 `k` 但 key 不存在：不偷取其它槽位，计为 deficit 并使用客户端初始值；
  - 未 key 信号：按旧位置语义从前往后消费，跳过已消费与 keyed 槽位；
  - 旧载荷（无 `k`）：忽略 key，完全沿用原位置语义（兼容）。
- 诊断保持原契约：未消费的 unkeyed 槽位 / deficit 在 `stopSignalRestore()` 报数量失配；
  类型指纹按原始 index 采样并汇总；lossy gate 按原始 index throw。

### 4. 同步窗口关闭后的 keyed 迟到恢复

- `stopSignalRestore()` 时：
  - 未消费的 **keyed** 槽位不计入数量失配告警（它们可能由 await 之后的代码创建）；
  - 未消费的 **unkeyed** 槽位仍报数量失配（旧行为不变，提示改用 key）；
  - 将 keyed 条目（含 consumed 标记、原始 index、lossy 标记）保存为迟到恢复表。
- `hydrate()` 的根槽位随同步栈弹出，迟到表会合并到兜底槽；async 续体运行在栈外
  （`slot()` 回落兜底槽）时，`createSignal(initial, { key })` 仍可按键取回服务端值。
- 迟到表生命周期：已消费条目在下一个水合根（`withSerializeSlot`）开始或新
  `restoreSignals` / `startSignalCapture` 时清理；未消费条目保留待异步信号消费。
  因此 key 应在一次捕获/页面内唯一，不要用同一 key 代表后续无关信号。
- 迟到 keyed 恢复同样兑现 lossy gate、重复消费 fail-fast；类型失配因不再有
  `stopSignalRestore` 汇总点，会在迟到恢复时立即 `console.error` 报出（含原始 index）。

## 保留的限制

- 未 key 的 async 信号在 `await` 之后创建仍无法恢复（窗口已关闭）；需要跨 async
  恢复的信号必须在服务端与客户端都传同一个 `key`。
- 位置化恢复下，同型基础类型（两个 number / 两个 string…）未 key 信号错序仍不可
  区分（旧契约固有盲区）；keyed 信号不受此影响。
- 捕获覆盖 `@kikojs/dom` / `@kikojs/signal` 的 `createSignal`（需在渲染前加载
  `@kikojs/dom` 或 server 入口）；computed 不捕获；模块级 pre-created 信号不在
  捕获窗口内。

## 候选方向回顾

原记录曾列出 A（禁 async 信号）/ B（每异步子树独立状态包）/ C（保持现状+提示）。
本次落地的是 B 的显式身份变体：不改变 envelope 版本、不要求独立小状态包，只给需要
跨 async/乱序恢复的信号一个显式 key；未 key 路径与旧载荷保持兼容。

## 相关测试

- `packages/dom/test/signal-serialize.test.tsx`：捕获 `k` 对齐/省略、乱序混合恢复、
  await 后 keyed 迟到恢复、@kikojs/signal 参与、旧载荷兼容、重复 key（捕获/信封/消费）、
  malformed `k`、lossy 原始 index、类型失配原始 index。
- `packages/dom/test/hydrate.test.tsx`：`renderToPage` 状态脚本 + `hydrate()` 后 async
  创建的 keyed 信号恢复端到端。
- `packages/signal/test/signal.test.ts`：hooks 透传 key / 非字符串 key 拒绝。
