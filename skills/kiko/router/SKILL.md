---
name: kiko/router
description: >-
  @kikojs/router 配置驱动路由：createRouter、Router/Link/Outlet/Navigate 组件、
  useRouter/useParams/useQuery/useLocation/useRoute/useLoaderData/useIsActive/useMatch/
  useNavigate hooks（返回响应式快照 ReactiveSnapshot）、嵌套路由、动态参数、query/hash、
  路由 loader（阻塞导航、AbortSignal、notFound/redirect）、路由 head、状态码、
  serializeRouterData/hydrationData、守卫（beforeEnter/beforeLeave/beforeEach、redirect）、
  scrollBehavior、keepAlive、catch-all 404、path/hash/memory 三种 history、
  SSR（withSSRRouter）与水合。
type: sub-skill
library: kiko
requires:
  - kiko
  - kiko/dom-rendering
---

# Router（@kikojs/router）

声明式配置路由表，组件渲染当前匹配。导航、参数、query、loader 数据、head、状态码、守卫与 URL 状态由信号驱动。

## 基础用法

```tsx
/** @jsxImportSource @kikojs/dom */
import { createRouter, Router, Link, Outlet, useParams } from "@kikojs/router"
import { computed } from "@kikojs/signal"

const routes = [
  { path: "/", component: () => <h1>Home</h1> },
  { path: "/about", component: () => <h1>About</h1> },
  { path: "/users/:id", component: UserPage }, // 动态参数
  { path: "*", component: () => <h1>404</h1> }, // catch-all 兜底
]

function App() {
  const router = createRouter({ mode: "path", routes }) // "path" | "hash" | "memory"
  return (
    <Router router={router}>
      <nav>
        <Link to="/" activeClass="active">
          Home
        </Link>
        <Link to="/about">About</Link>
      </nav>
      <Outlet /> {/* 渲染当前匹配的路由组件 */}
    </Router>
  )
}

function UserPage() {
  const params = useParams()
  const id = computed(() => params.id) // 响应式：/users/1 → /users/2 自动更新
  return <h1>用户 {id}</h1>
}
```

`Router` 挂载路由实例并注入上下文（hooks/Link/Outlet 的子树需在其内）；卸载时自动 `router.dispose()`。

## 组件

- `Router router={…}`：`children` 支持词法 JSX（已在 Router 帧内求值，精确绑定内层）与 thunk `{() => node}`（兼容形态）。客户端自动把 `router.head` 同步到 `document.head` 并在卸载时清理。
- `Link`：`to`、`activeClass`、`exact`、`replace`、`state`、`class` 及任意 `<a>` 属性透传。修饰键点击 / `target` 非 `_self` / `download` / `rel="external"` 不拦截；无 router 时回退 `location.href`。拦截判断使用持有 handler 的 `e.currentTarget`。
- `Outlet`：渲染当前匹配；`keepAlive?: boolean | { max?: number }` 离屏保留；`keyBy?: (entry, router) => unknown` 自定义实例键（默认 `route.path`）。异步路由组件需自行包 `<Suspend>`。初始路由带 loader 时，`Outlet` 等数据落定后才执行路由组件。
- `Navigate to replace state`：渲染即导航，`replace` 默认 **true**，不渲染 DOM。

## Hooks

所有参数类 hook 返回 **`ReactiveSnapshot<T>`**（响应式快照）：

- 可调用：`useParams()`，可读 `.get()`；
- 字段访问 `useParams().id` 只返回**当前**快照值（时点快照，不建立后续更新）；
- 需要响应式读取字段时放进 `computed`：`const id = computed(() => useParams().id)`；
- 快照本身带响应式节点品牌（`isSignal` 识别），可直接作为 `Show` 的 `when`、`For` 的 `each`、JSX 子节点绑定与 `watchValue` 的源（如 `<Show when={useIsActive("/users")}>`）。

| hook                           | 返回                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------- |
| `useRouter()`                  | 当前 `Router` 实例（无上下文时抛错）                                            |
| `tryUseRouter()`               | 可能为 `null` 的版本                                                            |
| `useParams()` / `useQuery()`   | `ReactiveSnapshot<RouteParams>` / `<RouteQuery>`                                |
| `useLocation()` / `useRoute()` | 当前 location / `{ route, matched, params, query, location }`                   |
| `useLoaderData(index?)`        | 当前匹配深度（或指定深度）的 loader 数据快照 `ReactiveSnapshot<T \| undefined>` |
| `useIsActive(to, { exact? })`  | `ReactiveSnapshot<boolean>`（与 Link 同款分段匹配）                             |
| `useMatch(pattern)`            | `ReactiveSnapshot<RouteParams \| null>`                                         |
| `useNavigate()`                | `(to, { replace, state }) => Promise`，也可传数字（go）                         |
| `setActiveRouter(r)`           | 预置活动 router（客户端 Router 挂载 / 测试用；服务端勿用）                      |

**组件只执行一次**：`params`/`query` 变化不会重跑组件。要响应式消费，把 hook 放进 `computed`/effect/JSX 绑定；也可直接用 `router.location` / `router.path` / `router.params` / `router.query` / `router.matched` / `router.currentRoute` 信号。编程式导航：`router.push/replace/back/forward/go`，组件内用 `useNavigate()`。

## 路由数据：loader / head / status

路由记录新增字段：

```tsx
const routes = [
  {
    path: "/users/:id",
    loader: async ({ params, signal }) =>
      fetch(`/api/users/${params.id}`, { signal }).then(r => r.json()),
    head: ({ data }) => ({ title: `${(data as { name: string }).name} - kiko` }),
    component: () => {
      const data = useLoaderData<{ name: string }>()
      return <h1>{computed(() => data().name)}</h1>
    },
  },
]
```

- **loader**：在导航提交前**并行执行并阻塞本次导航**（旧页面保持可见）；结果按匹配深度存入 `router.loaderData`。上下文为 `{ params, query, location, route, router, signal }`，`signal` 在新导航覆盖 / 重定向 / router dispose 时 abort。可返回任意值或 Promise，也可抛出或返回 `redirect()` / `redirectReplace()` / `notFound(data?)`。参数/query 变化时 loader 重跑并更新数据，组件实例不重建。
- **head**：`HeadDescriptor`（`title` / `meta` / `links`）、字符串（等价 `{ title }`）或基于 loader 数据的函数（支持异步）。匹配链上父→子合并（子级 title 覆盖父级，meta/links 追加）。客户端 `<Router>` 自动写入 `document.head` 并在卸载时清理；服务端用 `renderHead(router)` 或 `renderHead(descriptor)` 输出 HTML，水合时采纳同形标签。
- **status / notFound**：`router.status` 是响应式状态码（默认 200；未匹配 / catch-all / `notFound()` 为 404；路由 `status` 字段可覆盖）。`router.notFound` 表示是否 404。`router.ready` 落定为 `{ ...location, status, head, notFound }`。
- **SSR 水合数据**：`serializeRouterData(router)` 生成 `RouterHydrationData`（location / matched / loader data / status / head / notFound）；`renderRouterDataScript(router)` / `renderRouterDataScriptFromData(data)` 输出 `<script id="kiko-router-data">`。客户端 `createRouter({ hydrationData })` 或自动扫描页面脚本采用数据；路径与匹配链一致时跳过重复 loader。

## 守卫与重定向

```tsx
const routes = [
  {
    path: "/admin",
    component: Admin,
    beforeEnter: () => isAuthed() || redirect("/login"),
    beforeLeave: () => confirm("确定离开？"),
  },
]
```

- 全局前置：`RouterOptions.beforeEach`（数组按序）；全局后置：`RouterOptions.afterEach`（成功导航后调用）。
- `redirect(path)` / `redirectReplace(path)`；守卫返回字符串即视为 `{ path }`；返回 `false` 中止，`true`/`undefined` 放行；支持 Promise。
- `combineGuards(...)`、`createAuthGuard(predicate, redirectTo)`。
- **执行顺序**：全局 `beforeEach` → 离开守卫 `beforeLeave`（子→父）→ 目标路由 `redirect` → 进入守卫 `beforeEnter`（父→子）。重定向目标会重新完整跑守卫链，深度上限 `10`，超出抛 `Too many redirects`；首屏 `router.ready` 在整条链落定后才 resolve。

## keepAlive（离屏保留）

```tsx
const routes = [{ path: "/list", component: List, keepAlive: true }]

// 覆盖 / 关闭：keepAlive={false}
const view = <Outlet keepAlive={{ max: 5 }} />
```

切走时保留该路由子树（组件不重跑、状态不丢），再次进入原样恢复；缓存按插入序 LRU 淘汰，默认上限 10。后代路由标记了 keepAlive 时祖先层级连带保留。路由组件体里创建的 `effect` / `createResource` / `onCleanup` 随路由分支 owner 释放（keepAlive 时随离屏条目保留）。

## 工具、History 与类型

- `router.location`（State）、`router.path`（仅路径）、`router.params`/`query`/`matched`/`currentRoute`（Computed）、`router.loaderData` / `head`（State）、`router.status` / `notFound`（Computed）、`router.ready`（初始导航 Promise，SSR 渲染前必须 await）。
- `getRouteProps(router)` → `{ params, query, location, router }`；`buildPath` / `getQueryValue` / `pathsEqual` / `navigateFrom` / `notFound`。
- **History 适配器**：`createPathHistory(base?)` / `createHashHistory()`（客户端专用，读 `window`）、`createMemoryHistory(initialPath)`（无 DOM 依赖）；`mode: "memory"` 为一等模式。传入 `history` 时 `mode` 取自 `history.kind`，router 不拥有注入的 history（只解绑自身），同一 history 可被多个 router 共享（引用计数）。
  - `HistoryAdapter` 接口：`kind`、`location: Signal.State<HistoryLocation>`（唯一事实源）、`push` / `replace` / `go` / `back` / `forward`、`getEntryScroll` / `setEntryScroll`、`dispose`。
- `defineRoutes(routes)` 保留字面量类型；`RoutePaths<typeof routes>` 得到导航路径联合，用 `declare module "@kikojs/router"` 合并 `RouterPaths`/`RouteMeta` 获得全库校验与 meta 类型。路由 `path` 传字面量时组件 props 的 `params` 按 `:param` 精确类型化。
- 路径模式：`:param`、`:param?`、`:param(正则)`、`*`（段级通配存入 `params["*"]`）；嵌套 children 写相对路径。
- **匹配优先级**：同一层路由按逐段特异性稳定排序（静态段 4 > 可选参数 2 > 必选参数 1 > 通配 0；「路由已结束」记 3），与声明顺序无关；特异性相同保留声明顺序。`/about` 恒优先于 `/:slug`，`/users/new` 优先于 `/users/:id`，`*` 永远最后。`/u/:id?` 匹配 `/u`、`/u/` 与 `/u/42`（可选段可在路径中间）。
- `scrollBehavior` 配置后接管 `history.scrollRestoration`（引用计数，最后 dispose 时恢复）；支持坐标、元素、平滑滚动与 savedPosition，过期异步结果被丢弃。

## SSR 与水合

```tsx
import { createRouter, Outlet, renderHead, renderRouterDataScript } from "@kikojs/router"
import { createMemoryHistory } from "@kikojs/router"
import { withSSRRouter } from "@kikojs/router/server"
import { renderToFragment } from "@kikojs/dom/server"

const router = createRouter({ history: createMemoryHistory(requestUrlPath), routes }) // 服务端必须 memory
await router.ready // 初始守卫 / 重定向 / loader 落定
const html = await withSSRRouter(router, () => renderToFragment(() => <Outlet />))
const head = renderHead(router) // 注入页面 <head>
const dataScript = renderRouterDataScript(router) // 注入 #kiko-router-data
```

- `withSSRRouter` 用 AsyncLocalStorage 按请求隔离，并发安全；**服务端不要调用 `setActiveRouter`**（模块级全局会互相覆盖）。
- SSR 下：`Link` 只输出静态 `<a href>`；`Navigate` 输出空（客户端 effect 触发）；`Outlet` 静态渲染当前匹配（有 loader 时等待数据落定）。
- 水合：`hydrate(() => <Router router={clientRouter}>…</Router>, container)` 直接采纳 SSR 产物；客户端按真实 URL 重建 router，路由表需与服务端一致；`createRouter({ hydrationData })` 或页面 `#kiko-router-data` 会采用服务端 loader 数据 / head / status，路径与匹配链一致时跳过重复 loader。
- `renderHead` / `serializeRouterData` / `renderRouterDataScript` / `renderRouterDataScriptFromData` 从 `@kikojs/router` 导出。

## 陷阱

- **path/hash history 客户端专用**：SSR 必须 `createMemoryHistory` + `withSSRRouter` + `await router.ready`。
- **路由参数不是 props 快照**：同一路由身份下组件不重跑，params/query 变化必须经 hooks / `router.*` 信号消费；`useParams().id` 字段读取是时点值，响应式请用 `computed(() => useParams().id)`。
- **卸载清理挂在 marker 上**：Router/Outlet 的 cleanup 不能挂在会被 render()/swapNodes 抽干的 fragment 上。
- 隐式 router 解析顺序：渲染帧 → SSR 请求作用域（ALS）→ `activeRouter` 信号；首个非空 router **一次性绑定**，嵌套 `<Router>` 建议用词法 children 或 thunk 均可，但不要依赖外层 router 捕获内层。
- `Router` 的 `children` 类型是 `unknown`（渲染内容），SSR 下 `Outlet` 静态渲染；`setActiveRouter` 仅客户端/测试用。
