# 设计记录：生产力闭环（全栈工具链、质量门禁与 AI 协作）

- **日期**：2026-12-31
- **状态**：已落地（第一批：app / CLI / create-kiko / check / devtools / testing；第二批：router 数据闭环、store / JSX / SSR 对拍、异步正确性、AI skills 与文档）
- **范围**：新增 `packages/{app,cli,create-kiko,check,devtools,testing}` 与
  `examples/fullstack`；增强 `packages/{dom,signal,router}`（JSX/SSR 对拍、store 安全、
  路由 action / 错误态 / 重验证 / prefetch、嵌套 Suspense / 异步 ErrorBoundary、
  `captureOwner`）；根 README、`skills/kiko/**`、`docs/` 与文档站同步
- **原则**：保持 kiko 的既有不变量（组件只执行一次、无虚拟 DOM、marker 协议集中、
  SSR 控制流单一来源、共享引擎不 fork、hydration 对齐、`use import type`）；新能力是
  「围绕既有内核补齐工程闭环」，不是再写一套运行时

## 0. 结论

本次改造把 kiko 从「响应式 DOM 库」补齐为「可创建、开发、构建、部署、自省、测试与
代码检查的全栈应用工作台」，同时把 AI agent 的使用边界写进可加载的 skills 与可机械
执行的 `@kikojs/check` 规则里。核心取舍：

1. 全栈服务端能力建立在 Fetch API + 请求级 SSR scope 上，`@kikojs/app` 不依赖具体
   HTTP 框架；CLI 只做编排（Bun.build / Bun.serve / watcher），不复制 app 的渲染逻辑。
2. 开发期更新明确区分两条路径：`kiko dev` 是**整页 reload**（SSE `/__kiko/hmr`），
   组件级状态保留 HMR 仍由 `@kikojs/hmr` 的 Bun/Vite/Node 接入层提供。
3. 质量门禁「机械可查的交给 check，行为由运行时 fail-fast 保证」：`@kikojs/check` 用
   AST 启发式低误报地捕获 React 习惯静默失效；`@kikojs/testing` 用严格水合把 DOM /
   信号失配变成结构化断言。
4. AI 协作面：`@kikojs/devtools` 暴露 `/__kiko/*` 自省端点与无状态 MCP（Streamable HTTP），
   skills 与 check 规则使用同一套 React 陷阱词汇，文档与实现同步。

## 1. 新增包与 API

### 1.1 `@kikojs/app`（服务端运行时 + SSG）

- `createRequestHandler(options): (request: Request) => Promise<Response>`：只处理 GET/HEAD
  页面 SSR；每请求 `createMemoryHistory` + `createRouter` + `await router.ready`，再
  `withSSRRouter(router, () => renderToPage(() => render(router)))`。
  - 选项：`routes`、`render`、`document(ctx)`、`clientEntry`、`title`、`lang`、`dev`、
    `devtools`、`onError`、`notFound`、`errorPage`、`getStaticPaths`、`headers`、
    `cacheControl`、`security`（`nonce` / `csp` / 安全头）、`nonce`、`origin`。
  - 响应语义：守卫/loader 重定向 → `302 + Location`；`notFound()` / 未匹配 → 404；
    loader / 守卫 / 渲染 / 自定义文档抛错 → 500；其它方法 → 405 + `Allow: GET, HEAD`。
  - 默认 HTML 输出 `#root` SSR、`#kiko-state`、`#kiko-router-data` 与带 hash 的
    `clientEntry` module script；nonce 自动作用于全部内联脚本。
  - 请求级 `globalThis.reportError` 调度器：请求内 router/dom 上报进入本请求的
    `onError` / devtools，避免 Bun 把 loader/守卫错误当未捕获异常终止进程。
- `prerender(options, paths?, opts?)` / `generateStatic`（别名）：用同一 request handler
  （`new Request(new URL(path, origin))`）生成页面，保证产物与线上响应一致；`opts` 支持
  `outDir`、`origin`、`getStaticPaths`、`write`、`onPage`。静态路由自动枚举（跳过 `:param` /
  `*` / redirect），仅写 2xx 页面；`pageToFilePath` 采用目录式映射（`/` → `index.html`，
  `/about` → `about/index.html`，带扩展名末段原样），拒绝路径穿越。
- 其它导出：`staticPathsOf`、`writePrerenderPages` 与完整 `Kiko*` 类型。

### 1.2 `@kikojs/cli` / `create-kiko`

- `kiko` 命令：`dev`、`build`、`start`、`generate`、`preview`、`check`（`--help` /
  `--version`）；`root` 默认当前目录，可用 `kiko.config.ts` 配置入口与输出目录；
  `--port` / `--host` > `PORT` / `HOST` > config > 默认值。
- 约定：`src/app.tsx` 导出 `routes` / `render(router)`（可选 `document` / `getStaticPaths` /
  `title` / `lang`），`src/client.tsx` 为水合入口。
- `kiko dev`：Bun.build 客户端到 `.kiko/dev`（固定 `client.js` + chunk hash），Bun 直接导入
  `src/app.tsx` 并做代际缓存击穿；`/__kiko/hmr` SSE 在 devtools 之前拦截并广播
  `event: reload`；其余 `/__kiko/*` 交 `@kikojs/devtools`；注入 dev overlay 与
  `window.__kikoReportMismatch`；文件变化后重建客户端 + 重载服务端模块 + 整页 reload。
  构建失败保留旧 bundle，并把错误写入 devtools `buildErrors` / `recordError`。
- `kiko build`：生产客户端（minify、hash 入口 `client-<hash>.js`、chunk、sourcemap、
  `manifest.json` 与 `dist/server/manifest.json`）；先写 `<out>.tmp` 再替换。
- `kiko start`：生产服务 = `@kikojs/app` handler + `dist/client` 静态资源；`/__kiko/*` 默认
  404，`--devtools` 或 `KIKO_DEVTOOLS=1` 才暴露；带 hash 资源 `immutable`。
- `kiko generate`：调用 `@kikojs/app` `prerender`，使用 `dist/client/manifest.json` 的入口，
  目录式落盘到 `dist/static`，仅写 2xx。
- `kiko preview`：静态服务 `dist/static`（缺资源回退 `dist/client`）或 `--dir`；目录索引
  回退；拒绝路径穿越。
- `kiko check`：委托 `@kikojs/check`，透传 `--json` / `--all` / `--root` 与退出码。
- 退出码：0 成功；1 构建/运行/校验失败；2 用法错误。编程 API：`runCli` / `parseCli` /
  `helpText` / `CliError` / `UsageError` 与各命令 `run*`。
- `create-kiko`：`bun create kiko my-app [--template ssr|spa] [--force]`；模板 `ssr`（loader /
  action / notFound / document / hydrate + mismatch 上报）与 `spa`（信号 + 路由水合）；非空
  目录保护（`--force` 只覆盖模板文件）；编程 API `scaffoldProject` / `runCli` / `TEMPLATES`。

### 1.3 `@kikojs/check`（静态检查）

- `kiko-check [paths...] [--root <dir>] [--json] [--all]`（bin）与编程 API：`checkSource`、
  `checkProject`、`formatDiagnostics`、`runCli`；`CheckDiagnostic` 含 `code/severity/file/line/
`column/message/hint`，`--json`输出`{ diagnostics, files, errorCount, warningCount }`。
- 退出码 0（无 error）/ 1（有 error）/ 2（参数/路径错误）；文本输出无颜色、无诊断时为空。
- 默认只检查 kiko 文件（`@jsxImportSource @kikojs/dom` pragma 或导入 `@kikojs/dom` /
  `@kikojs/router` 含子路径），`--all` 跳过过滤；忽略 `node_modules` / `dist` / `.kiko` 等。
- 规则：error `useReactHook` / `showForGetter` / `functionChildren` / `parseError`；warning
  `signalGetInJsx` / `keyProp` / `paramsSnapshot` / `signalSetUpdater` / `jsxConditional` /
  `storeDirectAssign`。低误报设计：只匹配可静态确定的语法形态（如 `Show when={() => ...}`、
  JSX 中顶层 `.get()`、调用后立即成员访问、直接 `createStore` 变量的赋值）；
  `computed` / thunk / 事件处理器 / 自定义组件内的函数 children 不误报。

### 1.4 `@kikojs/devtools`（开发期自省 + MCP）

- `createDevtools(options?)`：`routes`（数组或惰性函数，求值抛错回退旧值并记录）、
  `maxErrors` / `maxMismatches`（默认 50）、`version`；返回 `handle`、`recordError`、
  `recordMismatch`、`setState/getState`、`setRoutes/getRoutes`、`getErrors/getMismatches`、
  `getHealth`、`snapshot`。
- 端点（仅 `/__kiko` 与 `/__kiko/*`，其余返回 `null`）：`GET /inspect`、`/routes`、`/errors`、
  `/mismatches`、`/state`、`/health`、`/overlay.js`；`POST /mcp`（JSON-RPC 2.0，支持单请求与
  批量）、`/errors`、`/mismatches`；`OPTIONS` 204；未知 404 / 方法 405 / 非法 JSON 400 /
  > 64 KiB 413 / 内部错误 500。响应带 `no-store` 与宽松 CORS（仅本地开发）。
- MCP：`initialize`（协议 `2025-06-18` / `2025-03-26` / `2024-11-05`）、`ping`、`tools/list`、
  `tools/call`；工具 `get_routes`、`get_errors`、`get_hydration_mismatches`、`get_ssr_state`、
  `get_health`，以及按 state 动态出现的 `get_component_tree`（`state.componentTree`）与
  `get_signal_graph`（`state.signalGraph`）。`.mcp.json` 使用 Streamable HTTP（`type: "http"`、
  `url: "http://localhost:3000/__kiko/mcp"`），不提供 stdio / 旧 SSE 双端点。
- `createMcpHandler` 可单独挂载 MCP；`createOverlayScript(options?)` 生成 dev overlay 脚本文本
  （`window` error / unhandledrejection 上报、`window.__kikoReportError` /
  `__kikoReportMismatch`、固定浮层、文本只用 `textContent`、重复注入去重、关闭后仍上报）。
- 安全边界：零框架运行时依赖、不可用于生产/公网、无鉴权 + CORS `*`；state / meta 不得写密钥；
  `__proto__` 键防护、堆栈 12 行 / 2000 字符、DOM 节点压缩为文本摘要。

### 1.5 `@kikojs/testing`（无头测试套件）

- 自动 DOM：入口导入与 `mount` / `hydrateStrict` 首次调用幂等安装 happy-dom
  （`enableJavaScriptEvaluation` / `suppressInsecureJavaScriptEnvironmentWarning`）；
  `createTestDOM` / `installTestDOM` / `ensureTestDOM` / `cleanupTestDOM` /
  `isTestDOMInstalled`；外部已安装的 DOM（如 `packages/dom/test/setup.ts`）会被采纳且
  cleanup 不拆除；`./setup` 为 preload 入口。
- `mount(renderable, options?)`：`render` + `{ container, root, dispose, html(), text(), query(),
queryAll() }`；支持已有元素/选择器容器，自动容器在 dispose 时移除。
- `renderHTML(renderable, options?)`：`renderToPage`（默认）或 `renderToFragment`，返回
  `{ html, stateScript }`；`normalizeMarkers` 默认保留，开启时剥离 kiko 注释标记（镜像
  `packages/dom/src/markers.ts`，不能回灌水合）。渲染窗口内临时换入 SSR 运行时并还原，
  避免同进程客户端渲染被污染。
- `hydrateStrict(html | {html,stateScript}, renderable, options?)`：`strict: true` 水合，收集
  `onMismatch`、`console.error`、`reportError` 中的 `[kiko hydrate]` 诊断与信号数量/类型
  （顺序）失配；默认抛 `HydrateStrictError`（含结构化 `mismatches` 与 `html` 快照）；支持
  `state` / `stateScript` / `throwOnMismatch: false`（仅收集）；结束后 `tick()` 捕获异步失配。
- `tick(rounds=4)` / `flush`（多轮 `Promise.resolve` + `setTimeout(0)`）、
  `waitFor(fn, opts)` / `waitForText(target, expected, opts)`、
  `fireEvent(el, type, init?)`（按 type 选 Mouse / Keyboard / Input / Focus / Custom / Event，
  合理默认 bubbles/cancelable，返回事件对象）。

### 1.6 既有包增强（与本次生产力闭环直接相关）

- **router 数据闭环**：路由 `action`（leaf-only，`ctx = { request, params, query, location,
route, router, signal }`，`formData` 支持 `FormData` / 普通对象）、`router.submit(to, opts)` /
  `useSubmit()`、`router.navigation`（`idle` / `loading` / `submitting`）/ `useNavigation()`、
  `router.actionData` / `actionError` + `useActionData` / `useActionError`、`router.errors`（按
  匹配深度）+ `useRouteError` + 路由 `errorComponent`（`ctx` 含响应式 `error/params/query/
`location`与`reset()`）、`router.invalidate()`、`router.prefetch(to)`（消耗式 fullPath
缓存）、hash 自动滚动、`createRouter({ origin })`。action 返回值只有 `redirect()`/`redirectReplace()`/`notFound()`helper 才是控制流；抛出的描述符同样按控制流处理。SSR
支持`await router.ready`后`await router.submit(...)`再渲染，水合数据可携带`errors`/`actionError`/`actionData`。
- **signal / store 安全**：`Signal.State.set` 不支持函数式更新（文档与 skills 修正，
  `@kikojs/check` 新增 `signalSetUpdater`）；store 不透明终结点（Map / Set / Date / 类实例、
  `ref()`）整体 `.get()` / `.set()`，带参 `.get(key)` / 多参 `.set(k, v)` 抛 `TypeError`，
  `delete` 抛 `TypeError`；不提供 `produce`。
- **dom / JSX / SSR 对拍**：`class` / `className` 支持字符串、数字、嵌套数组与 truthy-key
  对象并在客户端 / SSR（含 SVG / 流式 / signal）归一化；`children` 支持可迭代对象（字符串、
  响应式节点除外），普通对象 child 抛 `TypeError`；`innerHTML` 是原始内容槽（声明即接管并
  忽略 children，SSR 不输出属性、水合跳过 children 对齐、raw-text 防结束标签注入，XSS 由
  调用方负责）；自定义事件保留大小写并直连；JSX 类型补全表单 / 全局属性、去掉宽泛索引，
  通过模块增强扩展。
- **异步正确性**（细节见 [`async-suspense-error-boundary.md`](./async-suspense-error-boundary.md)）：`Suspend` 内嵌套在元素 / 数组 / 嵌套数组里的异步组件按占位锚点原位替换，
  等待全部 settle 后整批换入，旧代际 dispose；reject 沿 owner 链交给最近 `ErrorBoundary`，
  否则 `reportError` 并保留 fallback；已 resolve 的异步组件缓存复用；`ErrorBoundary` 捕获
  suspend / async 路径错误并可 `reset` 重试；`captureOwner()` 让 async 组件在 `await` 后
  显式回到捕获的 owner 创建 effect；水合端用异步探针延迟整段 children 的采纳以对齐嵌套异步。
- **Keyed 信号恢复**（细节见 [`signal-restore-async.md`](./signal-restore-async.md)）：
  `createSignal(initial, { key })`（`@kikojs/dom` 与 `@kikojs/signal` 一致）；服务端在
  envelope 附加与 `s` 对齐的可选 `k` 表，客户端按键优先恢复、未 key 信号按位置恢复并跳过
  已消费槽位；旧载荷（无 `k`）行为不变；`await` 之后创建的 keyed 信号可在同步恢复窗口关闭后
  迟到恢复；重复 key / 重复消费 fail-fast；`l` 有损 gate 与类型失配按原始 index 诊断。
- **HMR**：保持既有 Bun / Vite / Node 接入与状态保留；CLI `kiko dev` 的整页 reload 与
  `@kikojs/hmr` 的组件级 HMR 是两条独立路径，文档 / skills 明确说明。

## 2. 关键决策

1. **请求级隔离优先**：`createRequestHandler` 不把 router/信号捕获放模块级；每请求独立
   memory history + router + `withSSRRouter` + `renderToPage`，并发请求互不污染。SSG 复用
   同一个 handler，避免「静态产物与线上行为分叉」。
2. **CLI 只编排**：页面渲染、错误页、安全头、状态/路由脚本全部由 `@kikojs/app` 负责；CLI
   负责构建产物、静态资源、watcher、缓存击穿与 devtools 注入。这样部署层可直接只用
   `createRequestHandler`（Bun.serve / Node 适配），也便于测试。
3. **dev 与 HMR 解耦**：`kiko dev` 选择实现简单、可预测的整页 reload（SSE `/__kiko/hmr`），
   同时让构建错误与运行时错误进入 devtools；需要状态保留热替换的项目继续用 `@kikojs/hmr`
   接入层。后续若把两者合并，应由 `@kikojs/hmr` 统一提供，不在 CLI 里再写一套注册表。
4. **开发期自省默认不暴露生产**：`/__kiko/*` 无鉴权 + 宽松 CORS，只在 dev 或显式
   `--devtools` / `KIKO_DEVTOOLS=1` 开启；overlay 只注入 dev HTML；文档多处警示不得暴露公网、
   不得向 state/meta 写密钥。MCP 选择无状态 Streamable HTTP（每个 POST 独立处理），便于
   本地 agent 直接接入，避免 stdio 进程管理。
5. **静态检查宁少误报**：check 只做 AST 可判定形态；无法确定接收者是否为信号时也不越权
   报错；规则与运行时 fail-fast 互补（例如 `Show`/`For` getter 运行时抛错，check 仍给
   error 级提示）。
6. **测试套件可独立使用**：`@kikojs/testing` 不要求用户改全局 setup，导入即安装；同时
   尊重外部 happy-dom setup。`hydrateStrict` 同时监听 DOM 失配与信号恢复汇总，因为
   `stopSignalRestore()` 的数量/类型失配以 `console.error` 输出，只有同时捕获才能断言
   「水合语义完全一致」。`renderHTML` 默认保留 marker 保证 SSR 输出可回灌水合。
7. **`innerHTML` 作为显式信任边界**：保留与浏览器 IDL 一致的原始 HTML 语义（客户端 / SSR
   一致），同时用 `hasInnerHTMLProp` 让声明即接管内容槽、水合不把它当多余节点；文档明确
   XSS 责任归调用方，普通 children 仍自动转义。
8. **异步错误走 owner 链**：不给 Suspend 增加第二套错误回调；`ErrorBoundary` 把 handler 绑到
   其 children 求值 owner，Suspend / 嵌套异步组件沿 owner 父链找到最近边界；边界已卸载或
   已处于错误态时返回 `false` 退回 `reportError`，语义与同步错误一致。
9. **AI 协作面与实现同源**：`skills/kiko/**` 记录 React 陷阱反例、API 语义与边界；
   `@kikojs/check` 的规则 code 与 skill 中的反例一一对应；根 README 与设计记录指向二者，
   便于 agent 先读 skill 再改代码、用 check 与 testing 验证。

## 3. 验证

- 新包与改造均带 Bun 测试：
  - `@kikojs/testing`：40+ 用例覆盖自动 DOM、mount/查询/卸载、信号文本/属性、Show/For、
    fireEvent 类型与默认值、SSR 输出与 marker 归一化、SSR 运行时隔离、hydrate 成功、tag/text/
    extra 失配、信号数量/类型失配、`reportError` 捕获、`waitFor`/`waitForText`、外部 DOM 共存。
  - `@kikojs/check`：规则命中/反例、文件发现/过滤、CLI `--json` 与退出码。
  - `@kikojs/devtools`：HTTP 端点、路由序列化、环形缓冲/裁剪、健康状态、客户端上报、MCP
    握手/工具/错误码、overlay 脚本执行。
  - `@kikojs/app`：请求处理（SSR/404/500/302/405）、安全头/nonce、loader/head/error、
    prerender 路径与文件映射。
  - `@kikojs/cli` / `create-kiko`：命令解析、配置、构建/生成/预览产物、模板生成与非空目录
    保护。
  - 既有包：router action/submit/错误态/invalidate/prefetch/hash 滚动；dom 嵌套 Suspense /
    异步 ErrorBoundary / `captureOwner` / JSX-SSR 对拍；store 不透明终结点与 delete/args 保护。
- 验证方式与命令：本次文档同步已执行通过 `bun run docs:typecheck` 与 `bun run site:build`；
  各包 `bun run --cwd packages/<pkg> build`、`bun test --isolate packages/<pkg>/test`、
  `tsc --noEmit -p packages/<pkg>/tsconfig.json`、`bun run typecheck` 由对应实现任务执行。
- 文档与 skills 同步：根 README / README.en、`skills/kiko/**`（新增 `testing` / `app` /
  `check` 子技能与根包表/陷阱反例）、文档站 tooling 页与 router/dom 语义更新、本设计记录。

## 4. 仍延后 / 已知边界

- `kiko dev` 不做组件级状态保留 HMR（整页 reload）；组件级 HMR 仍需 `@kikojs/hmr` 接入层；
  CLI 尚未把 `@kikojs/hmr` 的 Bun/Vite 插件直接接进 dev server。
- `@kikojs/app` 只处理 GET/HEAD 页面 SSR；表单 `POST` 由客户端 `router.submit` 或 SSR 中显式
  `await router.submit(...)` 完成，handler 本身不处理（返回 405）；不使用流式
  `renderToStreamPage`，也不服务静态资源 / `/client.js` / `/__kiko/*`。
- 路由：action 只取 leaf；没有 `useBlocker` / `router.block`（用守卫）；prefetch 不预热组件、
  缓存按 fullPath 消耗式；`errorComponent` 不存在时仍渲染路由组件而非兜底。
- store：不提供 draft / `produce` 批量写；不透明终结点不能按路径下钻。
- 信号恢复：`await` 之后创建的 **keyed** 信号可迟到恢复（`createSignal(initial, { key })`）；
  未 key 的 async 信号仍无法恢复，需两端传同一 key（见 `signal-restore-async.md`）。
  `captureOwner()` 解决 effect 归属；key 需在一次捕获/页面内唯一。
- devtools：无鉴权、无持久化/权限模型，不用于生产；MCP 无 SSE 流与 stdio 桥；
  overlay 只有固定浮层与最近 6 条记录。
- check：纯 AST 启发式，不做类型分析、不自动修复、不覆盖跨文件别名；自定义组件若把函数
  children 直接渲染到普通元素，运行时仍抛错但 check 不越权判断。
- testing：无 `createTestClock`；`hydrateStrict` 的 strict 同步窗口在首条 DOM 失配处中止
  （全量收集用 `strict: false`）；同一 realm 不并发调用 `hydrateStrict`（临时接管
  `console.error` / `reportError`）；真实异步 I/O 之后才出现的失配不在 `tick()` 窗口内。
- 文档站：新增 tooling 页汇总新包，尚未为 create-kiko / check / testing / devtools 分别建
  独立页面（细则以各包 README 与 skills 为准）。
