# @kikojs/router

基于 `@kikojs/dom` 的声明式路由。支持 path / hash / memory 三种模式、嵌套路由、路由守卫、loader / action / 错误边界 / head / 状态码、导航 pending、invalidate / prefetch、SSR 与水合、`Link` / `Outlet` 导航原语与路由 hooks。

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
- loader 抛出非控制流错误时会 `reportError` 并记录到 `router.errors[index]`，但导航仍然
  提交 location（向后兼容）；路由定义 `errorComponent` 时由 `<Outlet>` 在该深度渲染错误
  组件（见下方“错误态与 errorComponent”）。
- SSR 在水合数据中携带 loader 结果：`serializeRouterData(router)` /
  `renderRouterDataScript(router)` 生成 `#kiko-router-data` 脚本，客户端自动扫描或通过
  `createRouter({ hydrationData })` 传入，路径与匹配链一致时直接采用，不重复执行 loader。

### action / submit / navigation

路由记录可定义 `action`，用于表单提交（`POST` 等）后写入数据并重跑 loader：

```tsx
import { useActionData, useNavigation, useSubmit } from "@kikojs/router"
import { computed } from "@kikojs/signal"

const routes = [
  {
    path: "/users",
    loader: () => listUsers(),
    action: async ({ request }) => {
      const form = await request.formData()
      const name = String(form.get("name") ?? "")
      if (!name) return { error: "name required" }
      await createUser(name)
      // 也可以 return / throw redirect("/users") 或 notFound()
    },
    component: () => {
      const data = useActionData<{ error?: string }>()
      const nav = useNavigation()
      const submit = useSubmit()
      return (
        <form
          onSubmit={e => {
            e.preventDefault()
            void submit("/users", { formData: new FormData(e.currentTarget) })
          }}
        >
          <input name="name" />
          <button disabled={computed(() => nav() === "submitting")}>Create</button>
          <p>{computed(() => data()?.error ?? "")}</p>
        </form>
      )
    },
  },
]
```

- **`action`**：签名 `(ctx) => unknown | Promise<unknown>`，`ctx = { request, params, query, location, route, router, signal }`。`request` 由客户端/服务端按目标 URL 构造（当前 `origin` + `base` + `fullPath`；SSR 无 `window.location` 时默认 `http://localhost`，可用 `createRouter({ origin })` 覆盖），支持 `await ctx.request.formData()`。`formData` 传 `FormData` 原样使用，传普通对象会按 key 转成 FormData（数组值重复 append，`undefined` 跳过）；`method` 默认 `POST`，`GET` / `HEAD` 不带请求体；`headers` 透传给 Request。
- **`router.submit(to, options?)`**：`options = { method?, formData?, headers?, replace?, state? }`，返回 `Promise<SubmitResult>`（`{ status: "committed" | "blocked" | "stale", location, actionData, actionError }`）。流程：`navigation = submitting` → 守卫 → **目标匹配链最深层（leaf）路由**的 action（leaf 无 action 则跳过）→ redirect/notFound 处理 → 重跑目标链 loader → 提交 URL / location / afterEach → `navigation = idle`。同 URL 提交且未传 `replace` 时不会新增历史条目（仍会重跑 action/loader 并触发 afterEach）。
- **控制流**：action 返回或抛出 `redirect()` / `redirectReplace()` 走重定向；返回或抛出 `notFound(data?)` 以 404 落定并渲染 catch-all（保留布局前缀 loader 数据，不运行失败 leaf 与 catch-all 的 loader，catch-all 槽位得到 `data`）。**返回值只有 helper 描述符才算控制流**：action 返回恰好含 `path` 字段的普通对象仍作为 `actionData` 提交（与 loader 的结构同形识别不同）；抛出的结构同形对象按控制流处理。
- **`useSubmit()`**：返回绑定的 `(to, options?) => Promise<SubmitResult>`；`SubmitResult` 用于判断 `status` / 读取 `actionData` / `actionError`。
- **导航状态**：`router.navigation` 是 `Signal.Computed<"idle" | "loading" | "submitting">`——初始加载与普通导航（含 push/replace/popstate/invalidate/等待在途 prefetch）为 `loading`，表单提交全程为 `submitting`（从 action 到 loader 重跑完成），空闲为 `idle`。`useNavigation()` 返回 `ReactiveSnapshot`，可直接放进 `computed` / effect / JSX 绑定。
- **action 数据**：成功返回值写入 `router.actionData`（无 action / 普通导航后为 `undefined`），通过 `useActionData<T>()` 响应式读取；action 抛出的非控制流错误写入 `router.actionError`（无错为 `null`）与 `router.errors[leafIndex]`，通过 `useActionError<T>()` 或错误组件读取。普通导航与提交会清除 action 状态，`invalidate()` 保留 action 状态。
- **SSR 提交**：服务端可在 `await router.ready` 之后直接 `await router.submit(to, options)`（如根据请求方法/表单调用），再渲染页面；`actionData` 会出现在 `useActionData()` 与水合数据中。

### 错误态与 errorComponent

- `router.errors` 是按匹配深度的数组（`readonly (unknown | null)[]`，无错为 `null`）；loader 抛非控制流错误记录到对应深度并 `reportError`，action 抛错同时记录到 `router.errors[leafIndex]` 与 `router.actionError`。导航仍提交 location。
- 路由记录 `errorComponent?: (ctx) => Renderable`。`<Outlet>` 在对应深度存在 error 且该路由定义 `errorComponent` 时渲染它，否则保持原行为（继续渲染路由组件，错误仍可在 `router.errors` / `useRouteError()` 中读取）。
- 错误组件上下文 `ctx = { error, route, params, query, location, router, reset }`：`error` / `params` / `query` / `location` 均为响应式快照（错误更新时绑定原地刷新，错误组件函数只执行一次）；`route` 为当前路由记录；`reset()` 清除本层及更深错误并重跑 loader（可 await），成功后 `<Outlet>` 恢复渲染路由组件。
- `useRouteError(index?)` 读取当前匹配深度（或指定深度）的错误快照；`useActionError<T>()` 读取最近一次 action 错误。
- SSR 下同样生效：`await router.ready` 后 `renderToFragment`（或流式渲染）渲染 `errorComponent`；`serializeRouterData` 会在存在错误时携带 `errors` / `actionError` / `actionData` 可选字段，客户端采用水合数据后保持同一分支渲染而不重跑 loader。

### invalidate（重验证）

`await router.invalidate()` 重新执行当前 URL 匹配链的 loader 并提交新数据：保留 location / state 与组件实例（不重建路由组件），不运行守卫与 afterEach；更新 loaderData / head / errors / notFound（loader 抛出 notFound 会切换 catch-all，redirect 会发起导航）；期间 `navigation` 为 `loading`。同时清空 prefetch 缓存并中止在途 prefetch。

### prefetch

`await router.prefetch(to)` 预取目标匹配链的 loader（没有 loader 的路由链不缓存；不预热路由组件——本包无 lazy 路由字段）：

- 缓存键为目标的 `fullPath`（含 query / hash；不含 state），结果缓存整条 data phase（loader 数据 / errors / notFound 兜底 / head），供**下一次**导航到同一 `fullPath` 复用一次（消耗后删除；不同 query 不复用）；复用时不执行 loader / 函数 head。
- 并发 `prefetch` 同一 `fullPath` 会去重；在途 prefetch 会被随后发起的同路径导航等待并复用，不会重复跑 loader。
- 失败不抛出：loader 抛错会 `reportError` 并丢弃缓存（不写缓存），下一次导航重新执行 loader；`redirect()` / `notFound()` 结果会缓存并在下次导航时按控制流处理。
- `invalidate()` / `dispose()` 清空缓存并中止在途 prefetch；带 action 的 `submit` 不使用预取缓存并作废目标条目的缓存。
- SSR 无操作（仅影响内存缓存）；可用于预取即将进入的链接。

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
- 过期的异步结果会被丢弃（快速连续导航不会互相覆盖滚动）；
- **hash 自动滚动**：未配置 `scrollBehavior` 且导航目标带 `#id` 时，router 在导航提交后的下一帧
  查找 `#id` 元素并 `scrollIntoView`；找不到元素时静默忽略，SSR（无 `window`）为无操作。
  配置了 `scrollBehavior` 时完全由钩子接管，不再自动滚动。

## SSR（服务端渲染）

`@kikojs/router` 的组件可以在 kiko 的 SSR 字符串模式下安全渲染，不会因为触碰
`document` / `window` 而抛错：

- **`Router`**：透传给其 children（内容已在 JSX 求值期序列化）；不触碰 active 栈。
- **`Outlet`**：静态渲染当前深度匹配的路由组件，嵌套布局按 SSR 帧栈解析深度；
  拿不到 router 时输出空（与客户端“无 router 渲染空”语义一致）。
- **`Link`**：输出静态 `<a href>`（模式 / base 按请求作用域内的 active router 解析）。
- **`Navigate`**：导航是客户端副作用，SSR 输出为空。
- **错误 / action 状态**：`await router.ready` 后 `<Outlet>` 会在 loader/action 错误深度渲染
  `errorComponent`；loader 抛 `notFound()` 仍走 catch-all 并令 `router.ready.status === 404`。
  服务端可在 ready 后直接 `await router.submit(...)` 执行 action，再渲染页面；
  `serializeRouterData` 在存在错误 / action 状态时输出可选字段供客户端水合采用。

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

- **创建**：`createRouter(options)`（`mode: "path" | "hash" | "memory"`、`origin?`）、`getRouteProps`、`getRouteErrorProps`
- **组件**：`Router`、`Link`、`Outlet`、`Navigate`
- **Hooks**：`useRouter`、`tryUseRouter`、`useRoute`、`useParams`、`useQuery`、`useLocation`、`useIsActive`、`useMatch`、`useLoaderData`、`useNavigate`、`useNavigation`、`useSubmit`、`useRouteError`、`useActionData`、`useActionError`、`setActiveRouter`（仅客户端 / 测试）
- **数据**：路由 `loader` / `action` / `errorComponent` / `head`、`useLoaderData`、`useActionData`、`useActionError`、`useRouteError`、`notFound`、`redirect`、`router.loaderData` / `actionData` / `actionError` / `errors` / `navigation` / `head` / `status` / `notFound`、`renderHead`、`serializeRouterData`、`renderRouterDataScript`、`renderRouterDataScriptFromData`
- **导航**：`useNavigate`、`useSubmit`、`router.navigate` / `submit` / `invalidate` / `prefetch`、`redirect`、`redirectReplace`、`buildPath`
- **类型**：`defineRoutes`、`RoutePaths`、`RouteRecord`、`RouterPaths`（模块增强）、`RouteMeta`（模块增强）、`ReactiveSnapshot`、`ActionContext`、`RouteAction`、`RouteErrorContext`、`RouteErrorComponent`、`NavigationState`、`SubmitOptions`、`SubmitResult`
- **守卫**：`createAuthGuard`、`combineGuards`
- **历史**：`createPathHistory`、`createHashHistory`、`createMemoryHistory`
- **SSR**：`withSSRRouter`（`@kikojs/router/server`）

## 文档

- 官网：<https://kiko-js.github.io/kiko/>
- 源码：<https://github.com/kiko-js/kiko>
