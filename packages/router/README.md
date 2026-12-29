# @kikojs/router

基于 `@kikojs/dom` 的声明式路由。支持 path / hash / memory 三种模式、嵌套路由、路由守卫、loader / head / 状态码、SSR 与水合、`Link` / `Outlet` 导航原语与路由 hooks。

## 安装

```bash
bun add @kikojs/router
# 或
npm install @kikojs/router
```

`signal-polyfill` 是 peer dependency，需与 `@kikojs/dom` / `@kikojs/signal` 共享同一份实例；重复副本会让 watcher 静默失效，包入口加载时会直接抛错。

## 快速开始

路由表通过 `createRouter({ routes })` 的 `routes` 配置声明，`<Outlet />` 负责渲染当前匹配到的路由组件。

```tsx
import { createRouter, Router, Link, Outlet } from "@kikojs/router"
import { render } from "@kikojs/dom"

function Home() {
  return <h1>Home</h1>
}

function About() {
  return <h1>About</h1>
}

const router = createRouter({
  mode: "path",
  routes: [
    { path: "/", component: Home },
    { path: "/about", component: About },
  ],
})

render(
  <Router router={router}>
    <nav>
      <Link to="/">Home</Link>
      <Link to="/about">About</Link>
    </nav>
    <Outlet />
  </Router>,
  document.getElementById("app")!,
)
```

### catch-all / 404

顶层 `path: "*"` 的路由会作为 404 兜底，仅当没有任何其他路由匹配完整路径时生效：

```tsx
const router = createRouter({
  mode: "path",
  routes: [
    { path: "/", component: Home },
    { path: "*", component: () => <h1>404 Not Found</h1> },
  ],
})
```

根路由带 `children` 时同理：`path: "*"` 的顶层 catch-all 只作为最终兜底，未匹配路径
会保留能作为布局前缀的父级匹配项。`router.status` 是响应式状态码（200 / 404 等），
`router.notFound` 表示是否 404；catch-all 路由缺省为 404，也可以用路由上的
`status` 字段覆盖。`await router.ready` 落定为 `{ ...location, status, head, notFound }`，
服务端据此设置 HTTP 响应状态。

### loader / useLoaderData

路由记录的 `loader` 在导航提交前并行执行并**阻塞本次导航**（旧页面保持可见）：
结果按匹配深度存入 `router.loaderData`，组件通过 `useLoaderData()` 读取响应式快照。
组件函数仍然只执行一次——参数/query 变化时 loader 重新执行，快照驱动的绑定原地更新：

```tsx
import { useLoaderData } from "@kikojs/router"
import { computed } from "@kikojs/signal"

const routes = [
  {
    path: "/users/:id",
    loader: async ({ params, signal }) =>
      fetch(`/api/users/${params.id}`, { signal }).then(r => r.json()),
    component: () => {
      const data = useLoaderData<{ name: string }>()
      return <h1>{computed(() => data().name)}</h1>
    },
  },
]
```

- `loader` 接收 `{ params, query, location, route, router, signal }`；`signal` 在新导航
  覆盖、导航重定向或 router dispose 时 abort（配合 `@kikojs/signal` 的 `createResource`
  使用的同一套 AbortSignal 约定）。
- loader 可以抛出或返回 `redirect("/login")` / `redirectReplace(...)`（改为导航到目标）
  或 `notFound(data?)`（以 404 落定并渲染 catch-all，保留布局前缀的 loader 数据）。
- 初始路由带 loader 时，`<Outlet>` 会等数据落定再执行路由组件，保证组件首次执行时
  数据已就绪；普通导航期间旧页面保持挂载，提交时 location 与 loaderData 同时更新。
- SSR 在水合数据中携带 loader 结果：`serializeRouterData(router)` /
  `renderRouterDataScript(router)` 生成 `#kiko-router-data` 脚本，客户端自动扫描或通过
  `createRouter({ hydrationData })` 传入，路径与匹配链一致时直接采用，不重复执行 loader。

### head

路由记录的 `head` 描述 title / meta / links（字符串等价于 `{ title }`）：匹配链上按
父→子合并（子级 title 覆盖父级，meta / links 追加）。函数形式在 loader 完成后执行，
可读取本路由的 loader 数据；客户端 `<Router>` 自动同步 `document.head` 并在卸载时清理：

```tsx
{
  path: "/posts/:id",
  loader: ({ params }) => loadPost(params.id),
  head: ({ data }) => ({
    title: data.title,
    meta: [{ name: "description", content: data.summary }],
  }),
  component: Post,
}
```

服务端在 `await router.ready` 后用 `renderHead(router)`（或 `router.head.get()` 配合
`renderHead(descriptor)`）输出 `<title>` / `<meta>` / `<link>` HTML 到页面的 `<head>`；
客户端会采纳同形的服务端标签，不重复插入。

### 匹配优先级与可选参数

同一层路由按逐段特异性稳定排序（静态段 > 可选参数 > 必选参数 > 通配），与声明顺序无关：
`/about` 恒优先于 `/:slug`，`/users/new` 优先于 `/users/:id`，`*` 永远最后；特异性相同时
保留声明顺序。`/u/:id?` 同时匹配 `/u`、`/u/` 与 `/u/42`，可选段也可以放在路径中间
（`/a/:x?/b` 匹配 `/a/b` 与 `/a/1/b`）。

### 类型化导航目标（可选）

默认所有跳转目标是 `string`。用 `defineRoutes` 声明路由表并做一次模块增强后，`navigate` / `push` / `replace` / `<Link to>` / `<Navigate to>` / 守卫返回值都会被约束为已配置路径的联合——拼写错误编译期报错，IDE 自动补全：

```ts
// routes.ts
import { defineRoutes, type RoutePaths } from "@kikojs/router"

export const routes = defineRoutes([
  { path: "/", component: Home },
  { path: "/users/:id", component: User, children: [{ path: "profile", component: Profile }] },
])

declare module "@kikojs/router" {
  interface RouterPaths {
    paths: RoutePaths<typeof routes> // "/" | "/users/:id" | "/users/:id/profile"
  }
}
```

路由记录的 `path` 传显式字面量泛型时，组件 props 的 `params` 按模式精确类型化：`RouteRecord<"/users/:id">` 的组件里 `params.id` 为 `string` 且拼错报错。`meta` 同样可通过扩展 `RouteMeta` 接口获得项目级类型。

路由组件的 `props.params` / `props.query` / `props.location` 与 hooks 一样是响应式快照（`ReactiveSnapshot`）：可调用（`props.params()`）、可 `.get()`，快照本身带响应式节点品牌（`isSignal` 识别），可直接作为 `Show` / `For` / JSX 绑定的源。**字段访问是时点快照**：`props.params.id` 或 `useParams().id` 只读当前值，不会建立后续更新；需要响应式字段时请写 `computed(() => useParams().id)`（或 effect 内读取）。同一路由身份下组件实例复用，不会因参数变化重建。

### 可注入的响应式 history

history 是独立的响应式事实源（`location` 为信号），三种实现接口完全一致：

- `createPathHistory(base?)`——浏览器 History API；
- `createHashHistory()`——URL hash；
- `createMemoryHistory(initial?)`——纯内存条目栈，无 DOM 依赖，适用于测试、SSR 与非浏览器环境。

适配器接口为 `kind`（`"path" | "hash" | "memory"`）、`location: Signal.State<HistoryLocation>`
（唯一事实源）、`push` / `replace` / `go` / `back` / `forward`、
`getEntryScroll` / `setEntryScroll`（供 `scrollBehavior` 使用）与 `dispose`。
`HistoryLocation = { path, hash, state }`，其中 `path` 含 query，`hash` 不含 `#`。

默认按 `mode` 自建并拥有其生命周期——`mode: "memory"` 直接得到纯内存路由，不触碰 URL，无需手动注入 history；需要指定初始路径或共享时才注入：

```ts
import { createRouter, createMemoryHistory } from "@kikojs/router"

const router = createRouter({ mode: "memory", routes }) // 开箱即用的内存路由
const history = createMemoryHistory("/users")
const router2 = createRouter({ history, routes }) // mode 取自 history.kind
```

同一 history 实例可被多个 router 共享：每个 router 独立观察位置变化并用自己的路由表与守卫处理。注入时 router 不拥有 history——`dispose()` 只解绑自身。

### 滚动管理（scrollBehavior）

配置 `scrollBehavior` 后，router 接管 `history.scrollRestoration`（dispose 时恢复），每次导航完成后调用钩子决定滚动目标：

```ts
const router = createRouter({
  routes,
  scrollBehavior(to, from, savedPosition) {
    if (savedPosition) return savedPosition // 浏览器前进/后退：回到离开时的位置
    if (to.hash) return { el: to.hash, behavior: "smooth" }
    return { top: 0 } // 常规导航回顶
    // 返回 false / undefined 跳过；返回 Promise 可等布局稳定后再滚
  },
})
```

- 滚动位置按历史条目存储（包装在 history.state 内，对 `location.state` 透明）；
- 支持坐标（`top` / `left`）、元素（`el`：选择器或引用）与平滑滚动（`behavior`）；
- 过期的异步结果会被丢弃（快速连续导航不会互相覆盖滚动）。

## SSR（服务端渲染）

`@kikojs/router` 的组件可以在 kiko 的 SSR 字符串模式下安全渲染，不会因为触碰
`document` / `window` 而抛错：

- **`Router`**：透传给其 children（内容已在 JSX 求值期序列化）；不触碰 active 栈。
- **`Outlet`**：静态渲染当前深度匹配的路由组件，嵌套布局按 SSR 帧栈解析深度；
  拿不到 router 时输出空（与客户端“无 router 渲染空”语义一致）。
- **`Link`**：输出静态 `<a href>`（模式 / base 按请求作用域内的 active router 解析）。
- **`Navigate`**：导航是客户端副作用，SSR 输出为空。

服务端必须用 **`createMemoryHistory`**（path / hash 两种 history 都会读取
`window`），并以请求路径为初始路径。解析顺序（组件/hook 隐式拿 router）：
`Outlet` 显式 `router` prop → 渲染帧（Router/Outlet 渲染子树期间压帧）→
请求作用域（`withSSRRouter`）→ 客户端 `setActiveRouter` 预置。首次解析到非空
router 后一次性绑定（组件只跑一次，绑定值随组件生命周期），其后挂载的其他
Router 不会串扰。

服务端完整流程：**渲染前 `await router.ready`**（初始守卫、重定向与 loader 落定，
否则重定向页会按重定向前的内容输出），再用 **`withSSRRouter`**（`@kikojs/router/server`，
AsyncLocalStorage 实现）按请求绑定 router，同一进程并发渲染互不串扰：

```tsx
import { createRouter, Outlet } from "@kikojs/router"
import { withSSRRouter } from "@kikojs/router/server"
import { renderToFragment } from "@kikojs/dom/server"

const router = createRouter({
  history: createMemoryHistory(requestUrlPath), // 例如 "/users"
  routes: [{ path: "/", component: Layout, children: [{ path: "users", component: Users }] }],
})

const html = await withSSRRouter(router, () => renderToFragment(() => <Outlet />))
```

`await router.ready` 的结果为 `{ ...location, status, head, notFound }`，服务端据此
设置 HTTP 状态码，并用 `renderHead(router)` 把 `<title>` / `<meta>` / `<link>` 注入
`<head>`；loader 数据、状态码与 head 可通过 `renderRouterDataScript(router)`（或
`renderRouterDataScriptFromData(serializeRouterData(router))`）输出为页面中的
`<script id="kiko-router-data" type="application/json">`，客户端 `createRouter`
自动扫描该脚本或通过 `hydrationData` 显式传入，路径与匹配链一致时直接采用而不重复
执行 loader。

### 水合（hydrate）

路由树支持客户端水合——直接对 SSR 产物采纳现有 DOM，不重建：

```tsx
import { createRouter } from "@kikojs/router"
import { hydrate } from "@kikojs/dom"

// 客户端按真实 URL 重建 router；路由表需与服务端一致
const clientRouter = createRouter({ routes, mode: "path" })
const stop = hydrate(
  () => (
    <Router router={clientRouter}>
      <Link to="/" activeClass="on">
        Home
      </Link>
      <Outlet />
    </Router>
  ),
  document.getElementById("app")!,
)
```

- `Link` 采纳后补上点击拦截与 `activeClass` 高亮；`Outlet` 采纳当前路由内容并
  插入内部锚点，后续导航原地交换。
- `<Navigate>` 水合输出为空，导航由客户端 effect 触发（服务端重定向请用守卫 +
  `router.ready` + HTTP 3xx）。

也可以在 `<Outlet router={router} />` 显式传 prop（嵌套布局由此自动向子级传递）；
但 `Link` 与 hooks 无法传 prop，建议统一走 `withSSRRouter`。客户端水合时按真实 URL
重建 router，路由表需与服务端一致。

**嵌套 `<Router>`**（微前端/子应用）可直接使用词法 JSX children——惰性物化让
children 在内层 Router 的渲染帧内求值并精确绑定；函数 children（thunk）作为兼容形态
仍然支持。不要依赖外层 router 捕获内层子树：

```tsx
<Router router={outer}>
  <Nav />
  <Router router={inner}>{() => <Outlet />}</Router>
</Router>
```

> ⚠️ 客户端的 `setActiveRouter` 是模块级全局信号，不要在服务端按请求调用——
> 并发请求会互相覆盖且压栈不清理。它只用于客户端 Router 挂载与测试。

## API

- **创建**：`createRouter(options)`（`mode: "path" | "hash" | "memory"`）、`getRouteProps`
- **组件**：`Router`、`Link`、`Outlet`、`Navigate`
- **Hooks**：`useRouter`、`tryUseRouter`、`useRoute`、`useParams`、`useQuery`、`useLocation`、`useIsActive`、`useMatch`、`useLoaderData`、`useNavigate`、`setActiveRouter`（仅客户端 / 测试）
- **数据**：路由 `loader` / `head`、`useLoaderData`、`notFound`、`router.loaderData` / `head` / `status` / `notFound`、`renderHead`、`serializeRouterData`、`renderRouterDataScript`
- **导航**：`useNavigate`、`redirect`、`redirectReplace`、`buildPath`
- **类型**：`defineRoutes`、`RoutePaths`、`RouteRecord`、`RouterPaths`（模块增强）、`RouteMeta`（模块增强）、`ReactiveSnapshot`
- **守卫**：`createAuthGuard`、`combineGuards`
- **历史**：`createPathHistory`、`createHashHistory`、`createMemoryHistory`
- **SSR**：`withSSRRouter`（`@kikojs/router/server`）

## 文档

- 官网：<https://kiko-js.github.io/kiko/>
- 源码：<https://github.com/kiko-js/kiko>
