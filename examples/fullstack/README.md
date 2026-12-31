# kiko fullstack 示例

完整可运行的全栈示例：`@kikojs/cli` 的 `kiko dev / build / start / generate` 驱动，`@kikojs/app` 做 SSR，`@kikojs/router` 提供 loader / action / head / 404，`@kikojs/dom` 在客户端水合。

## 运行

```bash
# 在仓库根目录安装依赖后：
cd examples/fullstack
bun run dev          # http://localhost:3000
```

生产与静态产出：

```bash
bun run build        # 客户端 -> dist/client（client-<hash>.js + manifest.json）
bun run start        # SSR 生产服务（默认 3000；PORT/HOST 可配）
bun run generate     # build + 预渲染静态路由 -> dist/static
bun run preview      # 静态服务 dist/static（缺资源回退 dist/client）
bun run check        # @kikojs/check 诊断
```

## 路由与数据

| 路径         | 说明                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `/`          | 首页：`loader` 返回笔记总数与最新标题，`useLoaderData()` 响应式读取                                                                  |
| `/notes`     | 列表：`loader` 按 `?q=` 过滤；`action` 校验搜索词后重定向到 `/notes?q=...`，由 `useSubmit()` 触发，`useNavigation()` 显示 submitting |
| `/notes/:id` | 详情：`loader` 找不到笔记时 `throw notFound()`，标题由 `head` 函数按 loader 数据生成                                                 |
| `*`          | 404 catch-all（未匹配 / `notFound()` 均渲染，HTTP 状态 404）                                                                         |

约定：

- `src/app.tsx` 导出 `routes`、`render(router)`、`document(ctx)`（使用 `ctx.clientEntry` 注入带 hash 的水合入口）、`title`；可选 `getStaticPaths()`。
- `src/client.tsx` 用同一份 `routes` / `render` 创建客户端 router 并 `hydrate`；`#kiko-router-data` 让首屏不重复执行 loader。
- `src/style.css` 以 `with { type: "text" }` 导入并在 `document` 中内联。
- `document(ctx)` 示例：`ctx.head` 含路由 head（title/meta/link），`ctx.stateScript` / `ctx.routerScript` 是状态与路由数据脚本，`ctx.clientEntry` 是生效的客户端入口 URL，`ctx.dev` 标明 dev 模式。

## 开发期行为

- `kiko dev` 用 Bun.build 打包 `src/client.tsx` 到 `.kiko/dev/client.js`，用 Bun 原生导入 `src/app.tsx` 做 SSR；源码变化会重建客户端、以缓存破坏方式重载服务端模块，并通过 SSE（`/__kiko/hmr`）通知浏览器整页刷新（组件级状态保留 HMR 未接线，见 CLI README）。
- `/__kiko/*` 由 `@kikojs/devtools` 接管（`/__kiko/inspect`、`/__kiko/errors`、`/__kiko/mcp`、`/__kiko/hmr` SSE），构建错误会记录并出现在 `/__kiko/errors` 与 `/__kiko/inspect` 的 health 中。
