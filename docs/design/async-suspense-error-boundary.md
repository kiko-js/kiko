# 设计记录：嵌套 Suspense、异步错误边界与 SSR/水合异步语义

- **日期**: 2026-12-31
- **状态**: 已实现（task-8）
- **范围**: `packages/dom` 的 `Suspend` / `ErrorBoundary` 客户端、`hydrate`、`ssr-engine`、共享异步收集与生命周期语义

## 1. 嵌套 async 组件与 promise 收集

问题：急切 JSX 会在 `<Suspend>` 自身求值之前构建嵌套元素 ——
`<Suspend><div><Async/></div></Suspend>` 的 `<div>` 在构造点就消费
`<Async/>`，此时还没有 Suspend 的收集窗口。

方案：

- `lazy-node.ts` 标记由 Lazy/async 组件产出的 promise（`isLazyPromise`），并维护
  「待接管」的注释占位锚点（`createPendingAnchor` / `takePendingAnchors`）；
  `jsx-runtime` 的 `appendChild` 对这类 promise 先挂占位锚点而非立即抛错（原始
  用户 promise 仍立即抛 `Promise rendered outside <Suspend>`）。
- `Suspend` 求值时用 `withAsyncCollection` 打开收集窗口：元素内嵌套的 async
  组件、数组/嵌套数组里的 promise、顶层 promise 统一收集；每个 promise 对应一个
  占位注释锚点。全部 settle 后按锚点原位替换（`applyAnchorReplacements` 同时
  补丁持有锚点的宿主快照，避免信号/嵌套控制流换出漏节点），再整批换入分支。
- 解析出的内容可再含 promise，使用新的收集窗口递归处理；任一 promise reject 时
  丢弃该代际构建节点与 owner。
- `shared.ts` 维护按 promise 身份（WeakMap）的 settle 结果缓存：已 resolve 的
  promise 直接复用结果（不重跑组件、同步换入），已 reject 的 promise 由 lazy-node
  清除其 Lazy 缓存以允许 `resetSignal` 重试。
- 所有权：Suspend 为每一代建立 owner；所有物化与解析都在代际 owner 内执行。
  急切构建的 nested async 组件 promise 的组件体 owner 先暂存（并挂父 owner 兜底），
  Suspend 接管锚点时转移给代际 owner（`adoptPendingPromiseOwners`），使 supersede /
  宿主卸载能释放同步 effect。

## 2. 异步 reject 进入最近 ErrorBoundary

- `owner.ts` 记录 owner 父链与绑定到 owner 的 `AsyncErrorHandler`；`ErrorBoundary`
  在 children 求值 owner 上登记自己。Suspend / hydrated Suspend 在代际开始时沿
  owner 链捕获最近边界；reject 时优先交给边界（onError / errorSignal / fallback），
  边界已卸载或已处于错误态时才 `reportError` 并保留 fallback。
- 边界内部 `error` 信号读取用 `Signal.subtle.untrack` 包裹，避免嵌套边界在外层
  children thunk 内求值时把内层 error 登记为外层依赖，导致异步错误反复重建边界。
- `resetSignal` 清空错误并重跑 children；异步组件被拒绝的 Lazy 缓存已清除，
  因此重试会重新执行组件体。

## 3. SSR 与流式限制

- 字符串模式：`controlErrorBoundary` 在 children 求值栈内登记边界；`controlSuspend`
  在字符串模式下若处于边界内，把 reject 继续向上抛，由 `controlErrorBoundary` 的
  异步块包装统一捕获并渲染 boundary fallback（保留 scope 元数据）。直接 async
  子组件的 reject 同样被该包装捕获。嵌套边界由最近一层接管。
- 流式模式：嵌套在元素/数组里的 async chunk 由 `controlSuspend` 识别为挂起，
  先输出 fallback 区段，迟到内容以 `<template data-kiko-suspend>` 原位替换；
  reject 时上报并回退 fallback。
- 已知限制：流式模式无法撤回已 flush 的内容，`ErrorBoundary` 不包裹异步子树；
  流式下异步错误仍保留 Suspend fallback 并 `reportError`，不会切换成 boundary
  fallback。需要 boundary fallback 时用字符串 SSR 或客户端水合。

## 4. 水合

- `hydrateSuspend` 在同步水合栈内对 children 做异步探针（`probeSuspendValue`）：
  按 SSR 文档序执行元素/fragment 下的惰性组件体（预热 Lazy 缓存、不消费游标、
  不创建 DOM），收集 promise。若都未决则保留 SSR 采纳内容，settle 后以缓存值
  水合/换入；若 pending 则先不采纳 children，避免游标错位误报。
- `hydrateErrorBoundary` 同样在 owner 上登记边界，异步 reject 走 fallback 与
  `resetSignal` 重试。
- `innerHTML` 契约：声明 `innerHTML`（即使 null/undefined）即接管内容槽；
  `hydrateElement` 跳过 children 采纳与多余节点判定，避免把 `innerHTML` 产生的
  子节点报成 mismatch；signal `innerHTML` 的绑定由 `setProp` 建立并持续更新。

## 5. 生命周期限制（await 之后）

浏览器没有 async context，async 组件 `await` 之后的续体无法自动恢复创建时的
owner。自动追溯不可实现，因此提供显式公开导出 `captureOwner()`：在 `await` 前
捕获 owner，续体中 `inOwner(() => effect(...))` 即可随代际/宿主释放。未使用该
机制时，`await` 之后创建的副作用由调用方自行清理。`Suspend` 解析结果物化时创建
的 effect、以及 `await` 之前创建的 effect 仍正常归属当前 owner。

## 6. 相关测试

- `packages/dom/test/suspend.test.tsx`（嵌套 async / 多/数组 / reject / supersede /
  cleanup / 缓存复用 / captureOwner 显式归属）
- `packages/dom/test/error-boundary.test.tsx`（异步 reject / reset / 嵌套边界）
- `packages/dom/test/hydrate.test.tsx`（嵌套异步水合、hydrated 边界、innerHTML）
- `packages/dom/test/ssr.test.tsx` 与 `ssr-stream.test.tsx`（字符串异步边界、
  嵌套流式 fallback、流式限制记录）
