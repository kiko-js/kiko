# kiko-app (SPA)

由 `create-kiko --template spa` 生成的单页 kiko 应用：客户端状态（信号）驱动交互，无 loader / action；路由仍会在服务端渲染一次首屏并由客户端水合。

## 快速开始

```bash
bun install
bun run dev        # 开发服务器，默认 http://localhost:3000
```

## 命令

| 命令               | 作用                                                                            |
| ------------------ | ------------------------------------------------------------------------------- |
| `bun run dev`      | 开发服务器：SSR + 客户端打包（`.kiko/dev`）+ SSE 整页刷新 + `/__kiko/` devtools |
| `bun run build`    | 生产构建客户端到 `dist/client`（带 hash 入口 + `manifest.json`）                |
| `bun run start`    | 生产服务（先 `build`）                                                          |
| `bun run generate` | `build` + 预渲染静态页到 `dist/static`                                          |
| `bun run preview`  | 静态服务 `dist/static` / `dist/client`                                          |
| `bun run check`    | 调用 `@kikojs/check`                                                            |

## 约定

- `src/app.tsx`：`routes`、`render(router)`、可选的 `document(ctx)` / `getStaticPaths()`。
- `src/client.tsx`：用同一份 `routes` / `render` 创建客户端 router 并 `hydrate`。
- 组件只执行一次；交互由信号驱动（`createSignal` / `computed`），普通元素的 children 不接受函数，直接把信号传给 JSX 即可。
- 需要数据加载/表单提交时，在路由记录上添加 `loader` / `action`（见 `bun create kiko --template ssr` 或 `examples/fullstack`）。
- 开发期浏览器更新为 SSE 整页 reload，不是组件级 HMR。
