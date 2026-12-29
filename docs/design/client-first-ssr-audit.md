# 设计记录：客户端优先 + SSR 正确性审计

- **日期**：2026-12-12
- **状态**：审计完成；第一批修复已落地（2026-12-12）；第二批组件生命周期
  owner 已落地（2026-12-24）；第三批水合上下文 / scope ID / 失配恢复与
  peer 依赖已落地（2026-12-24）；第四批流式 Suspense fallback + 流式整页
  状态脚本、打包/导出面与 CI 门禁已落地（2026-12-26）；signal / router /
  hmr 的 P0/P1 缺陷修复已落地（2026-12-26）；路由数据层 / head / 状态码 /
  水合数据已落地（2026-12-28）；AI 易用性审计已落地（2026-12-29，见
  `docs/design/ai-ergonomics.md`）
- **范围**：`packages/dom`、`packages/signal`、`packages/router`、`packages/hmr`；
  `docs/`、`examples/`、CI 只做路线图结论，不在本批改动
- **原则**：客户端渲染是主路径（组件只执行一次、无 vdom、细粒度更新）；
  SSR 是叠加能力，必须与客户端共享同一套语义，而不是第二套渲染管线

## 0. 结论

kiko 的底层模型是自洽的：标准 `Signal.State` / `Signal.Computed`、组件只执行
一次、watcher 按读点精确更新、marker 协议集中、客户端/SSR/水合共用
`for-engine` / `branch-engine` / `ssr-engine`。测试基线与覆盖率也健康
（656 个测试、行覆盖率 96.83%）。

但“客户端优先 + 正确 SSR”还差三块：

1. **客户端缺少组件生命周期所有权**：组件内创建的 `effect` / `createResource`
   在卸载后不会释放，这是长期运行应用的稳定性问题，优先级最高；
2. **SSR 与客户端的属性序列化规则不一致**：`className`、`aria*`、HTML IDL
   驼峰属性、SVG 大小写属性会输出错误的名字，水合前样式/可访问性失效；
3. **路由与水合的边界语义不完整**：路由优先级按声明顺序、可选段失效、首屏空
   路由会让 Outlet 永久失效；流式 Suspense 不输出 fallback，也没有流式状态
   脚本。

## 1. 核查基线

| 项目                | 结果                                                                       |
| ------------------- | -------------------------------------------------------------------------- |
| `bun run typecheck` | 通过（11 个 tsconfig）                                                     |
| `bun test`          | 656 pass / 0 fail，1638 个断言                                             |
| 行覆盖率            | 96.83%（函数覆盖率 96.03%）                                                |
| `bun run build`     | 通过；客户端核心 chunk 28.95 KB min / 约 10.6 KB gzip；server 入口 7.83 KB |
| `bun run lint`      | 0 error，11 warning（主要是测试 setup 的副作用 import）                    |

审计中定向复现的问题：

| 探针                                                  | 实际结果                                             |
| ----------------------------------------------------- | ---------------------------------------------------- |
| SSR `<div className="box">`                           | 输出 `className="box"`，不是 `class="box"`           |
| SSR `ariaLabel` / `strokeWidth`                       | 输出 `ariaLabel` / `strokeWidth`（非法或大小写错误） |
| 路由 `/:slug` 与 `/about` 同时存在                    | `/about` 命中 `/:slug`                               |
| 路由 `/u/:id?` 匹配 `/u`、`/u/`                       | 均不命中                                             |
| SSR 首屏空路由 → hydrate → 导航 `/home`               | `path === "/home"`，容器 HTML 仍为 `""`              |
| 同页 hydrate 两个根后分别 dispose                     | dispose 第二个根时把第一个根的 cleanup 也执行        |
| 组件内 `effect()`，`render()` disposer 后改信号       | effect 仍再次执行（1 → 2）                           |
| 服务端 scoped `<Style>` 后客户端 hydrate 再新建 Style | 新 Style 拿到 `data-kiko-v1`，与服务端冲突           |

## 2. P0：优先修复

### P0-1 客户端组件生命周期所有权

组件体由 `realizeLazy` 在消费点执行（`packages/dom/src/lazy-node.ts:51`），
但没有建立组件级作用域。`effect()` 只认识“当前 effect 作用域”，顶层
`onCleanup()` 是空操作（`packages/signal/src/scope.ts:17`），`effect` 的
dispose 只注册给父 effect（`packages/signal/src/effect.ts:76`）；
`createResource` 的 effect 也只在创建于另一个 effect 内时才会自动 dispose
（`packages/signal/src/resource.ts:90`）。

后果：组件内常见的 `effect` / `createResource` / 订阅 / 定时器，在节点换出或
路由卸载后继续运行；`cleanupWatchers` 只能清理节点上的 watcher，够不到它们。

建议：在 `@kikojs/dom` 增加 owner scope，`realizeLazy` 执行组件体前
`beginOwner()`，返回节点后把 cleanup 通过 `trackCleanup` 挂到根节点；
`@kikojs/signal` 通过 `Symbol.for("kiko:owner")` 读取当前 owner（与 HMR/SSR
的跨包单例约定一致），不新增包依赖。暴露 `onMount` / `onCleanup` /
`createRoot`，并让 `createResource` 在 owner 结束时 abort。

### P0-2 SSR 属性名与客户端不一致

客户端 `applyProp` 的规则是：`className` 映射、布尔属性表、`key in el` 的
IDL 赋值、未知 key 的“驼峰 → kebab”（`packages/dom/src/jsx-runtime.ts:642`）。
服务端 `serializeAttr` 只做了 `autoFocus` / `htmlFor` 两个别名，其余原样
输出（`packages/dom/src/ssr.ts:161`）。

具体错误：`className` → `classname`；`ariaLabel` → `ariaLabel`（小写化后
`arialabel`，不是合法 ARIA 属性）；`strokeWidth` / `gradientUnits` 等 SVG
属性大小写错误；`tabIndex` / `maxLength` 依赖 HTML 大小写不敏感只是碰巧可用。

修复：抽出共享的 prop → 属性名映射，客户端与服务端共用；用表驱动测试对拍
客户端渲染与 SSR 的属性集合。

### P0-3 路由优先级与可选段

`matcher.ts` 按声明顺序取第一个命中（`packages/router/src/matcher.ts:108`），
`/:slug` 会吞掉 `/about`，`*` 声明在前会吞掉全部。可选段把 `/` 放在可选组
外面（`packages/router/src/matcher.ts:37`），`/u/:id?` 对 `/u`、`/u/` 均不命中。

修复：编译期按“静态 3 / 可选 2 / 参数 1 / 通配 0”逐段比较并稳定排序；
可选段把前导斜杠纳入可选组。

### P0-4 水合后首屏空路由永久禁用 Outlet

`Outlet` 水合时在 `adopted.length === 0` 直接返回（`packages/router/src/components.tsx:299`），
既不挂 `attachOutletLoop`，也没有 DOM 锚点。首屏路由返回 `null` / `[]` 后，
后续所有导航都不会渲染，且无报错。

修复：空分支也要创建并插入 outlet 注释锚点，再以 `preset: []` 建立循环。

## 3. P1：正确性与性能

### SSR / 水合

- **Islands / 多根水合不可用且会串扰**：水合游标是模块级单实例
  （`packages/dom/src/hydrate.ts:56`），`rootCleanups` 也是模块级数组
  （`packages/dom/src/hydrate.ts:101`），disposer 直接 `splice(0)` 全部执行
  （`packages/dom/src/hydrate.ts:783`）。建议把游标、cleanups、严格模式、
  状态恢复偏移收敛到显式 `HydrateContext`。
- **scoped CSS 的 scope ID 会在服务端/客户端冲突**：`scopeCounter` 从 0
  开始（`packages/dom/src/style.ts:14`），而 `hydrateStyle` 不分配新 ID
  （`packages/dom/src/hydrate.ts:276`）。客户端 hydrate 后第一个新 `<Style>`
  会复用服务端的 `data-kiko-v1`。修复：水合时读取现有 scope 属性并推进
  计数器，或使用页面级随机前缀。
- **流式 Suspense 不输出 fallback**：`controlSuspend` 对 pending 内容只输出
  标记 + async chunk（`packages/dom/src/ssr-engine.ts:198`），`flushChunks`
  又顺序 await（`packages/dom/src/ssr-stream.ts:208`），挂起边界内是空白且
  阻塞后续内容。建议实现 fallback + 完成后原位替换，并让客户端水合区分
  fallback 与已采纳内容。
- **流式模式没有状态脚本**：`renderToPage` 只做字符串模式
  （`packages/dom/src/ssr-page.ts:37`）。建议增加 `renderToStreamPage`，
  流结束后把状态脚本作为末尾 chunk 发出，或提供独立状态 endpoint。
- **流式 scoped `<Style>` 被丢弃**（`packages/dom/src/ssr-stream.ts:76`）：
  当前“告警 + 空 style”是安全的，但功能不完整；可缓冲 opening tag 或明确
  只支持 global。
- **水合失配没有恢复路径**：`warn` 只打印（`packages/dom/src/hydrate.ts:72`）；
  节点类型失配会消耗游标后返回空数组，后续对齐级联错位。建议增加
  `onMismatch` / `recover`，生产静默回退到客户端重建。
- **信号恢复位置化**：`nextRestoreValue` 按创建顺序消费
  （`packages/dom/src/signal-serialize.ts:402`）；async 子树、store/resource
  不在捕获契约内，`@kikojs/signal` 的 `createSignal` 也不会被序列化。建议
  可选稳定 key、`setSignalAdapter`，并在文档/开发模式明确限制。
- **SSR 能力缺口**：`createPortal` 在 SSR 抛错
  （`packages/dom/src/portal.ts:19`）；根级 async 组件不能直接 `render`；
  没有 head/meta 管理；路由没有 404/302 状态输出。

### 客户端性能

- `batch()` 只调度 effect，不合并 DOM watcher（`packages/dom/src/signal.ts:89`）；
  建议共享调度器并提供 `flushSync()`。
- 客户端 bundle 无条件包含 hydrate + signal-serialize（约 3.8 KB min）；
  纯 SPA 可按需拆分。
- store 的 native mutator 绕过信号图（`packages/signal/src/store.ts:307`），
  且 `get()` 会冻结调用方输入对象；建议 mutator 走 `setNodeValue` 或显式
  抛出不可变错误。
- `createResource` 没有 `AbortSignal`；async effect 在 `await` 之后不再追踪、
  `onCleanup` 静默丢失。
- `renderToStream` 每个节点都 await；`<Style>` 多个信号各起一个 microtask；
  事件委托遍历到 document 顶部。

## 4. 功能路线

| 功能                | 价值 | 说明                                                                |
| ------------------- | ---- | ------------------------------------------------------------------- |
| 组件生命周期 API    | 高   | `onMount` / `onCleanup` / `createRoot`，resource 自动释放           |
| 路由数据层          | 高   | `loader` 并行加载、SSR await、`useLoaderData`、revalidate、prefetch |
| Islands / 局部水合  | 高   | 独立 `HydrateContext`，按可见性/交互优先级水合                      |
| 流式 Suspense 协议  | 高   | fallback 立即可见、完成后原位替换、状态随流发送                     |
| head / 状态码       | 中高 | meta 注入、`router.ready` 返回 404/302 信息                         |
| 路由 DX             | 中   | prefetch、导航 blocker、hash 自动滚动、参数 encode/decode           |
| DOM 组合能力        | 中   | 可迭代 children、`<Dynamic>`、class 数组、受控 innerHTML            |
| 水合诊断 / Devtools | 中   | mismatch overlay、开发模式组件路径、HMR overlay/source map          |

## 5. 工程化

- `signal-polyfill` 改为 peer dependency，并加启动时单例检查；当前两个包都
  声明为普通 dependency，重复副本会让 watcher 静默失效。
- `@kikojs/dom` → `@kikojs/hmr` → `oxc-parser` 的硬依赖会把平台解析器带给
  所有 SPA 用户；建议 `oxc-parser` 改 optional peer + 懒加载，或拆独立包。
- exports map 只有 `types` / `default`，没有 `import`/`require`/`node`/
  `browser` 条件和 `./package.json`；d.ts 使用 extensionless specifier，
  NodeNext 消费者会报 TS2835。建议补条件导出并用 `publint` / `attw` 门禁。
- CI 只有 ubuntu + Bun 1.4.1；建议 Node 20/22 + Windows smoke、`docs:typecheck`、
  覆盖率阈值、bundle size 与 DOM benchmark。
- HMR：更新后新挂载的组件仍用旧实现（`packages/hmr/src/runtime.ts:181`）；
  非组件文件变更被静默丢弃（`packages/hmr/src/transform.ts:176`）；缺少
  Origin 校验、overlay、source map。至少补“未知模块 → 整页 reload”兜底。

## 6. 第一批落地内容

本批只做三个小范围、可回归的修复：

1. **属性名统一**：新增 `attrNameFor(key, namespace)` 与共享 `SVG_TAGS`，
   客户端 `applyProp` 与 SSR `serializeAttrs` 共用；覆盖 `className`、
   `aria*`、HTML IDL 驼峰、`xlink*`/`xml*`、SVG 大小写属性；表驱动对拍测试。
2. **路由匹配**：编译期特异性排序 + 可选段修复；新增 matcher 单测。
3. **空首屏 Outlet**：水合时为空分支创建注释锚点并建立循环；新增
   “空路由水合后导航”回归测试。

改动文件：

- `packages/dom/src/shared.ts`：`attrNameFor` / `HTML_LOWERCASE_ATTRS` /
  `SVG_CASE_ATTRS` / `SVG_TAGS` / `ATTR_ALIASES.className`；
- `packages/dom/src/jsx-runtime.ts`：客户端 fallback 改用共享映射，SVG
  元素按 `namespaceURI` 选择映射；
- `packages/dom/src/ssr.ts`、`packages/dom/src/ssr-stream.ts`：
  `serializeAttrs(props, tag)` 按 tag 选择命名空间；
- `packages/router/src/matcher.ts`：编译期特异性排序 + 可选段前导斜杠；
- `packages/router/src/components.tsx`、`packages/dom/src/hydrate.ts`：
  空分支水合锚点 `createHydrateAnchor` + `cursorParents` 栈；
- 测试：`packages/dom/test/ssr.test.tsx`（表驱动属性对拍）、
  `packages/router/test/matcher.test.ts`、`packages/router/test/hydrate.test.tsx`
  （空首屏 Outlet）。

第一批**不包含**：owner scope、Islands、流式 fallback、scope ID 冲突、store/
resource 重构——这些需要单独设计评审，按第 7 节顺序推进。

## 7. 后续顺序

1. 属性对拍 + 路由三个 P0（本批，已完成）；
2. owner scope / `onCleanup` / resource 自动释放（已完成，见第 9 节）；
3. `HydrateContext` 化 + scoped CSS ID 对齐 + 失配恢复（已完成，见第 10 节）；
4. 流式 Suspense fallback/替换 + `renderToStreamPage` + 状态脚本（已完成，见第 11 节）；
5. 打包（peer dep、oxc-parser、exports）与 HMR 兜底、CI 矩阵（依赖边界部分已完成，见第 10 节）；
6. 路由数据层 + head/status（已完成，见第 12 节），之后再评估 Islands。

## 8. 验收

- `bun run typecheck` 通过；
- `bun test` 666 pass / 0 fail，新增 matcher、SSR 属性对拍、空首屏 Outlet 用例；
- 客户端渲染与 `renderToFragment` / `renderToStream` 对同一组 props 输出
  相同属性名；
- `/:slug` vs `/about`、`/u/:id?`、首屏空路由 → 导航均通过回归测试。

## 9. 第二批落地：组件生命周期 owner

- `packages/dom/src/owner.ts`：`ComponentOwner` 与全局 owner 栈
  （`Symbol.for("kiko:owner")`）；`runWithOwner` / `runInOwner` 建立组件作用域，
  `attachOwnerCleanup` 把释放函数挂到组件输出的首个顶层节点或上层 owner。
- `packages/signal/src/scope.ts`：顶层 `onCleanup` 在无 effect scope 时登记到
  组件 owner；`runWithoutScope` 阻止 computed 内的 `onCleanup` 泄漏到外层。
  `createResource` 改为 `onCleanup(dispose)`，随组件/effect 作用域自动释放。
- 组件求值入口接入 owner：`render`、`hydrate`、router `Outlet`（含 keepAlive
  离屏保留与 LRU 淘汰）、Show / For / Suspend / ErrorBoundary / NoSSR 的函数
  children 分支或条目、HMR 热替换实例。水合期的 `PendingNode` 通过
  `takePendingOwners` 在采纳出真实节点后补挂 owner。
- 回归测试：`packages/dom/test/lifecycle.test.tsx`、
  `packages/router/test/lifecycle.test.tsx`、`packages/router/test/hydrate.test.tsx`、
  `packages/hmr/test/hmr.test.tsx`。

## 10. 第三批落地：HydrateContext、scope ID 对齐、失配恢复与依赖边界

- `packages/dom/src/hydrate.ts`：游标、`cursorParents`、`adoptPath`、严格模式、
  `recover`/`onMismatch`、`rootCleanups` 与信号恢复槽位收敛到显式
  `HydrateContext`（`contextStack` 按根压栈）；`PendingNode` 记录创建上下文，
  异步 resolve（Suspend 迟到内容）用 `withContext` 重新进入对应根。顺序水合
  多个根互不共享游标/清理，disposer 只清自己的根；嵌套 `hydrate()` 不传
  `state` 复用外层恢复窗口，显式传 `state` 则用独立槽位。
- 失配恢复：新增 `HydrateMismatch` 结构化诊断与 `HydrateOptions.recover`
  （`"warn"` / `"client"`，`true`/`false` 为别名，默认生产 `"client"` 静默、
  开发/测试 `"warn"`）。`recover: "client"` 时 tag/节点类型/文本/marker 失配
  用客户端 `rebuild` 替换或回填，容器/元素内多余节点被移除；控制流 marker
  缺失时重建整个控制流并追加到正确父元素。`strict: true` 仍优先抛错，且
  `onMismatch` 先于 throw 调用。
- scope ID 对齐：`packages/dom/src/style.ts` 新增 `observeScopeAttr` /
  `reserveScopeIds`；`hydrate()` 求值前扫描容器（含祖先）的 `data-kiko-vN`
  属性与 `<style>` 文本中的选择器，把计数器推进到已占用最大值，客户端后续
  新建 `<Style>` 不再复用服务端 id。
- 依赖边界：`signal-polyfill` 改为 peer dependency 并加启动时单例检查
  （`Symbol.for("kiko:signal-polyfill")`）；`@kikojs/dom` 去掉对
  `@kikojs/hmr` 的运行时依赖（只在 dev 分支读取 `globalThis[Symbol.for("kiko:hmr")]`）；
  `@kikojs/hmr` 的 `oxc-parser` 改为可选 peer + 懒加载（`oxc-loader.ts`），
  缺失时给出安装提示。
- 回归测试：`packages/dom/test/hydrate-context.test.tsx`（多根/嵌套隔离、
  scope ID 对齐、失配恢复与生产静默）、`packages/dom/test/production-build.test.ts`、
  `packages/signal/test/signal-instance.test.ts`、`packages/hmr/test/oxc-loader.test.ts`、
  `packages/hmr/test/dependency-boundaries.test.ts`。

## 11. 第四批落地：流式 Suspense、打包/导出面与 P0/P1 缺陷修复

- **流式 Suspense fallback**：`ssr-engine.ts` 的 `controlSuspend` 在流式运行时
  产出 `suspense` 块（fallback 与迟到内容分离）；`ssr-stream.ts` 先输出完整的
  fallback 区段（`<!--suspend--><!--suspend-fallback[:id]-->…<!--/suspend-fallback--><!--/suspend-->`）
  再继续 flush 同步骨架，迟到内容在流末尾以 `<template data-kiko-suspend="id">` +
  内联替换脚本追加（按 id 原位替换，嵌套边界保留 `<!--suspend-->` 边界标记）。
  `renderToStreamPage`（`ssr-page.ts`）在流末尾追加 `kiko-state` 状态脚本；
  `hydrate.ts` 采纳 fallback 区段并剥离流动传输标记与状态脚本，不计为多余节点。
- **打包/导出面**：`scripts/build-lib.ts` 在 emit 后把 `.d.ts` 相对说明符补
  `.js` 扩展名（NodeNext 消费方不再报 TS2834/TS2835）；各包 `exports` 增加
  `import` 条件与 `./package.json`；CI 增加 `docs:typecheck`，根 `typecheck` 覆盖
  benchmark。
- **signal P0/P1**：store 数组 `length`/索引写入与联动通知、非索引 key 与原生
  mutator 明确拒绝、computed 内 store 写入统一在提交前拒绝、快照冻结缓存、
  裁剪后代理失效、`get`/apply/迭代器/`toJSON`/描述符修复；`watchValue` 可释放、
  `isSignal` 收紧、`ref(null)` 安全读、`on()` 异常恢复、`createResource`
  `AbortSignal` 与 fetcher untrack、清理异常上报、`batch` 仅同步文档化。
- **router P0/P1**：首屏重定向链复用 commit 递归并在整链落定后 resolve `ready`；
  matcher 回溯避免父前缀遮蔽兄弟；popstate 拦截补偿改用位置键不泄漏；守卫顺序
  对齐 Vue Router；SSR `<Router>` 压帧并物化 children；`Link` 外部/下载/`rel`
  不拦截；路由组件 props 改为 `ReactiveSnapshot`；R5 共享 router 引用计数；
  无 component 布局路由透传；typed routes、base 归一化与参数 decode。
- **hmr P0/P1**：`updating` 状态泄漏与旧实现挂载修复；未知模块更新兜底整页
  reload；Hub/集成层 Origin 校验（`allowedOrigins`）；transform 保留函数提升、
  识别匿名默认导出、以 JSX 使用为组件判据、语法错误经 `onParseError` 暴露；
  watcher 文件 root 映射与 `.d.ts`/测试排除；协议 payload 校验；client
  对未知模块触发 reload。
- **回归测试**：832 pass / 0 fail（`bun test --isolate`），`bun run typecheck`
  与 `bun run docs:typecheck` 通过。

## 12. 第五批落地：路由数据层、head / 状态码、水合数据与 AI 易用性

- **loader**：路由 `loader` 在导航提交前并行执行并阻塞本次导航（旧页面保持可见）；
  每个 loader 收到随导航的 `AbortSignal`，新导航覆盖 / dispose 时 abort。
  `redirect()` 作废全部兄弟 loader，`notFound()` 只作废更深的 loader 并保留布局前缀
  数据。`router.loaderData` 为响应式数组，`useLoaderData()` 返回当前路由（或指定深度）
  的快照；参数 / query 变化重跑 loader，但组件不重建。初始路由带 loader 时，`Outlet`
  等数据落定后再执行路由组件。
- **head**：路由 `head` 支持静态描述 / 字符串 / 基于 loader 数据的函数；匹配链按父→子
  合并。客户端 `<Router>` 自动同步 `document.head`，水合时采纳同形服务端标签，卸载时
  清理；服务端用 `renderHead(router)` 输出。
- **状态码 / ready**：`router.status`（默认 200，未匹配 / catch-all / `notFound()` 为
  404，可用路由 `status` 覆盖）与 `router.notFound`；`await router.ready` 在初始守卫、
  重定向与 loader 整条链落定后 resolve 为 `{ ...location, status, head, notFound }`。
- **水合数据**：`serializeRouterData(router)` 生成 `RouterHydrationData`，
  `renderRouterDataScript(router)` / `renderRouterDataScriptFromData(data)` 输出
  `#kiko-router-data` 脚本；客户端 `createRouter` 自动扫描或通过 `hydrationData`
  显式传入，location 与匹配链一致时采用数据 / head / status，不重复执行 loader。
- **AI 易用性审计（2026-12-29）**：统一响应式节点品牌、`createSignal` 跨包 SSR/HMR
  一致性、生命周期 owner 与 `onMount`、控制流 fail-fast 诊断、根形态与类型统一等，
  详见 [`ai-ergonomics.md`](./ai-ergonomics.md)。
- **回归测试**：`packages/router/test/*` 覆盖 loader / head / 状态码 / 水合数据；
  全量测试、`bun run typecheck` 与 `bun run docs:typecheck` 通过。
