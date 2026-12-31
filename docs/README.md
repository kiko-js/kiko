# kiko 文档站

官网源码：静态 HTML 入口 + `src/` 中由 kiko 客户端渲染的页面组件，通过 Bun 打包为静态站点并部署到 GitHub Pages。

## 目录结构

```
docs/
├── index.html      首页：特性、文档地图、实时 demo、快速开始
├── guide.html      指南：设计理念 → 安装 → 上手 → 响应式 → 样式 → Tailwind CSS → 生态
├── tutorial.html   教程：用 Bun 搭一个 dom + signal + router 的单页应用
├── signal.html     @kikojs/signal API 参考
├── dom.html        @kikojs/dom API 参考
├── router.html     @kikojs/router API 参考（组件 / hooks / loader / head / SSR）
├── hmr.html        @kikojs/hmr API 参考（独立端点 / 传输 / 状态保留 / Bun、Vite、Node 接入）
├── tooling.html    全栈工具链：@kikojs/app / CLI / create-kiko / devtools(MCP) / testing / check
├── examples.html   示例：实时 demo + 代码 + 本地示例项目
├── api.html        旧链接重定向（→ guide.html）
├── build.ts        构建脚本
├── tsconfig.json   type-check 代码片段与页面（assets/**、src/**）
├── package.json    workspace 成员（依赖各 @kikojs/* 包，用于片段类型检查）
├── src/
│   ├── pages/      各页面（guide / tutorial / signal / dom / router / hmr / tooling / examples）客户端组件
│   └── ...         共享组件（Layout / Toc / Code / 实时 demo）
├── design/         设计记录（见下方「设计记录」）
└── assets/
    ├── style.css   站点样式
    └── snippets/   所有代码片段（页面通过 data-src 加载，单一事实来源）
        ├── tutorial/  教程片段，与 examples/spa/ 逐文件对应
        └── ...
```

## 约定

- **代码示例统一放在 `assets/snippets/`**，页面用
  `<pre><code class="language-tsx" data-src="./assets/snippets/foo.tsx">` 引用。
  片段是真实 TS/TSX 文件，会被 `bun run docs:typecheck` 检查，
  保证文档代码始终与真实 API 一致。片段用到可选依赖（如 htm）时，把该依赖加到
  `docs/package.json` 的 devDependencies。
- 单行 shell 命令（如 `bun add ...`）直接内联，不走 data-src。
- 页面主体在 `src/pages/*.tsx` 中由 `@kikojs/dom` 客户端渲染，HTML 入口只负责挂载；
  改页面结构时同时检查对应的 `assets/snippets/`。
- 教程页（`tutorial.html`）的片段放在 `assets/snippets/tutorial/`，与
  `examples/spa/` 逐文件对应；改任一处时同步另一处（两边都会 typecheck）。
- 页面导航使用 `aria-current="page"` 标记当前页（样式见 style.css）。
- 所有 HTML 必须是可解析的闭合标记（oxfmt 会在提交钩子中格式化）。

## 设计记录

以下设计文档记录实现边界与后续路线，修改相关行为时保持同步：

- [`design/client-first-ssr-audit.md`](./design/client-first-ssr-audit.md)：客户端优先 + SSR
  正确性审计与分批落地（生命周期 owner、HydrateContext、流式 Suspense、路由数据层等）
- [`design/ai-ergonomics.md`](./design/ai-ergonomics.md)：AI 易用性审计（统一响应式节点、生命周期、
  fail-fast 诊断、客户端 / SSR / 水合语义对齐）
- [`design/context-scope.md`](./design/context-scope.md)：组件上下文与作用域设计
- [`design/i18next-integration.md`](./design/i18next-integration.md)：i18next SSR 接入
- [`design/signal-restore-async.md`](./design/signal-restore-async.md)：异步边界后的信号恢复
- [`design/signal-state-json-contract.md`](./design/signal-state-json-contract.md)：信号状态 JSON 契约
- [`design/productivity-loop.md`](./design/productivity-loop.md)：生产力闭环（全栈工具链、check / devtools / testing、路由数据闭环、异步正确性与文档 / skills 同步）
- [`design/async-suspense-error-boundary.md`](./design/async-suspense-error-boundary.md)：嵌套 Suspense、异步错误边界与 SSR / 水合异步语义

## 给 AI Agent 的 Skills

仓库根目录的 [`skills/kiko/`](../skills/kiko/) 提供 Agent Skills 格式的 kiko 使用技能。
修改 kiko 代码或编写 kiko 示例前，先读取入口
[`skills/kiko/SKILL.md`](../skills/kiko/SKILL.md)，再按任务进入对应子技能
（`signals` / `store` / `async` / `dom-rendering` / `control-flow` / `ssr` / `router` / `hmr` /
`testing` / `app` / `check`）。行为、API 或文档变更时，同步更新受影响的 skill。

## 本地开发

```bash
# 类型检查所有代码片段与页面（推荐在修改 snippets / pages 后运行）
bun run docs:typecheck

# 构建站点到 dist/（会先自动构建各包）
bun run site:build

# 只运行 docs 构建脚本（不自动构建包）
bun run docs/build.ts

# 本地预览
bunx serve dist
```

构建产物在 `dist/`（已 gitignore），由 GitHub Actions 部署到 GitHub Pages。
