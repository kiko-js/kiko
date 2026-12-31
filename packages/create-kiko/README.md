# create-kiko

创建 kiko 应用的脚手架。`create-kiko [dir] [--template ssr|spa]` 生成可直接 `bun run dev` 的项目。

## 用法

```bash
bun create kiko my-app                  # 等价 create-kiko my-app，默认 ssr 模板
bun create kiko my-app --template ssr   # 全栈：路由 + loader + action + hydration + document
bun create kiko my-app --template spa   # 单页：客户端状态（信号）+ 路由水合，无 loader/action
bun create kiko existing-dir --force    # 非空目录：覆盖模板文件（保留其他无关文件）
```

选项：

| 选项                    | 说明                                               |
| ----------------------- | -------------------------------------------------- |
| `-t, --template <name>` | `ssr`（默认）或 `spa`                              |
| `-f, --force`           | 允许写入非空目录（只覆盖模板文件，不删除其他文件） |
| `-h, --help`            | 帮助                                               |
| `-v, --version`         | 版本                                               |

未指定目录时默认 `kiko-app`。生成后打印下一步：

```
cd my-app
bun install
bun run dev
```

### 非空目录保护

目标目录已存在且非空时默认拒绝并退出 1，给出 `--force` 提示；`--force` 只写入/覆盖模板文件，不删除目录里已有的其他文件。目标路径是文件时报错 `target exists and is not a directory`。

## 模板

模板位于本包的 `templates/` 目录（随包发布；运行时通过 `import.meta.url` 定位，源码与 `dist` 均可访问）。

### ssr（默认）

全栈模板：`routes` 含首页 loader、`/notes` 列表 loader + 表单 action（校验后 redirect 到过滤 URL）、`/notes/:id` 详情（缺失时 `notFound()`）与 `*` 404；`document(ctx)` 使用 `ctx.head` / `ctx.stateScript` / `ctx.routerScript` / `ctx.clientEntry`，并内联 `src/style.css`；`src/client.tsx` 创建客户端 router 并 `hydrate`，把 `onMismatch` 转发到 `window.__kikoReportMismatch`（开发期 overlay/上报，生产为空操作）。

生成文件：

```
my-app/
  .gitignore
  README.md
  package.json        dependencies: @kikojs/app/cli/dom/router/signal + signal-polyfill（语义化版本，不写 workspace:*）
  tsconfig.json       jsx react-jsx + jsxImportSource @kikojs/dom，strict
  src/
    app.tsx           routes、render(router)、document(ctx)、title
    client.tsx        createRouter + hydrate
    style.css         页面样式（通过 with { type: "text" } 内联进 document）
    style.d.ts        *.css 文本导入的类型声明
```

> 模板里的 `_gitignore` 在生成时重命名为 `.gitignore`（避免 npm 打包时吞掉点文件）。`package.json` 的 `name` 会按目标目录名自动生成（非法字符转 `-`）。

### spa

单页模板：`/` 与 `/about` 两条路由 + `*` 404，使用 `createSignal` / `computed` 做计数与待办列表，无 loader/action；仍导出 `routes`、`render`、`document` 并由 CLI 做首屏 SSR + 水合。文件结构与 ssr 相同，`package.json` / `tsconfig.json` / README 对应调整。

## 生成后

```bash
cd my-app
bun install
bun run dev        # 开发服务器（默认 http://localhost:3000）
bun run build      # 客户端 -> dist/client（client-<hash>.js + manifest.json）
bun run start      # 生产服务
bun run generate   # build + SSG -> dist/static
bun run preview    # 静态预览
bun run check      # @kikojs/check 诊断
```

命令细节、项目约定（`src/app.tsx` / `src/client.tsx` / `kiko.config.ts`）、dev 的 SSE 整页刷新与 devtools 行为见 `@kikojs/cli` 的 README；模板项目内的 README 也包含精简说明。

## 编程 API

```ts
import { scaffoldProject, runCli, ScaffoldError, TEMPLATES } from "create-kiko"

const result = await scaffoldProject({
  dir: "my-app",
  template: "ssr",
  cwd: process.cwd(),
  force: false,
})
// result = { dir, relativeDir, template, files }
const code = await runCli(["my-app", "--template", "ssr"], { cwd, stdout, stderr })
```

- `scaffoldProject(options)`：复制模板、生成 `package.json` 名称；非空目录且未 `force` 时抛出 `ScaffoldError`（`code: "TARGET_NOT_EMPTY" | "NOT_A_DIRECTORY" | "INVALID_TEMPLATE" | "TEMPLATE_MISSING" | "WRITE_FAILED"`）。
- `runCli(argv, io?)`：返回退出码（0 成功；1 目标/写入错误；2 用法错误），不调用 `process.exit`；`io` 支持 `cwd / stdout / stderr`。
- 其它导出：`TEMPLATES`、`DEFAULT_TEMPLATE`、`DEFAULT_DIR`、`isTemplateName`、`resolveTemplatesDir`、`packageNameFor`。

## 测试

```bash
bun test --isolate packages/create-kiko/test
```

覆盖：ssr/spa 模板生成与关键内容断言、非空目录保护/--force、非法模板/目标、默认目录与帮助/版本，以及在临时目录生成 SSR 项目后用 `kiko build / generate / check` 验证可构建（测试会把工作区包链接进临时项目的 `node_modules`，不执行安装）。
