# kiko-app

由 `create-kiko` 生成的全栈 kiko 应用：SSR + 客户端水合、路由 loader / action、以及 SSG 预渲染。

## 快速开始

```bash
bun install
bun run dev        # 开发服务器，默认 http://localhost:3000
```

打开终端里打印的地址即可。修改 `src/` 下的文件会触发客户端重建与服务端模块重载，浏览器通过 SSE（`/__kiko/hmr`）自动整页刷新。

## 命令

| 命令               | 作用                                                                            |
| ------------------ | ------------------------------------------------------------------------------- |
| `bun run dev`      | 开发服务器：SSR + 客户端打包（`.kiko/dev`）+ SSE 整页刷新 + `/__kiko/` devtools |
| `bun run build`    | 生产构建客户端到 `dist/client`（`client-<hash>.js` + `manifest.json`）          |
| `bun run start`    | 生产服务：`src/app.tsx` 请求处理器 + `dist/client` 静态资源（先 `build`）       |
| `bun run generate` | `build` + 调用 `@kikojs/app` 预渲染静态页面到 `dist/static`                     |
| `bun run preview`  | 静态服务 `dist/static`（缺失资源回退到 `dist/client`）                          |
| `bun run check`    | 调用 `@kikojs/check` 检查常见误用（`--json` 可透传）                            |

## 项目约定

- `src/app.tsx`：导出
  - `routes`：路由表（`@kikojs/router` 的 `RouteRecord[]`，含 `loader` / `action` / `head` / 404 catch-all）；
  - `render(router)`：返回完整 JSX 树（`<Router router={router}><Layout /></Router>`）；
  - `document(ctx)`（可选）：返回整页 HTML，`ctx` 提供 `html` / `head` / `stateScript` / `routerScript` / `title` / `clientEntry` 等；
  - `getStaticPaths()`（可选）：返回额外要预渲染的路径；
  - `title` / `lang`（可选）：默认标题与 `<html lang>`。
- `src/client.tsx`：水合入口，使用相同的 `routes` / `render` 创建客户端 router 并 `hydrate`。
- `src/style.css`：通过 `import css from "./style.css" with { type: "text" }` 内联进 `document`；也可自行改用 `<link>`。
- `kiko.config.ts`（可选）：`{ appEntry?, clientEntry?, devOutDir?, clientOutDir?, staticOutDir?, port?, host? }`。

## 数据与提交

- `loader` 在导航提交前运行并阻塞导航；组件里用 `useLoaderData()` 读取响应式快照。参数/query 变化时 loader 重跑、组件不重建。
- `action` 由 `useSubmit()` / `router.submit(to, { formData })` 触发，可 `await request.formData()`；可返回 `redirect(...)` 或抛 `notFound()`。本示例的搜索表单即提交到 `/notes` 的 action：校验输入后重定向到 `/notes?q=...`，loader 随之重跑。
- 提交状态用 `useNavigation()`（`idle` | `loading` | `submitting`），action 返回值用 `useActionData()`。
- 服务端渲染的 loader 数据、head 与状态脚本由 `@kikojs/app` 注入页面；客户端 `createRouter` 自动采纳而不重复请求。

## 开发期说明

- `/__kiko/inspect`、`/__kiko/errors`、`/__kiko/mcp` 等 devtools 端点由 `@kikojs/devtools` 提供，只在 `kiko dev`（以及 `KIKO_DEVTOOLS=1 kiko start`）下暴露。
- `kiko dev` 的浏览器更新是整页 reload（SSE），不是组件级状态保留 HMR。
- 静态页面里的客户端入口在 `build` 后带内容 hash；`document` 直接使用 `ctx.clientEntry` 即可。

## 目录结构

```
src/
  app.tsx      路由表、页面组件、render、document
  client.tsx   水合入口
  style.css    页面样式（document 内联）
  style.d.ts   CSS 文本导入的类型声明
```
