/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll, afterAll } from "bun:test"
import { Router, Link, Outlet, Navigate } from "../src/components"
import { createRouter } from "../src/router"
import { createMemoryHistory } from "../src/history"
import { useLoaderData, useRouter } from "../src/hooks"
import { withSSRRouter } from "../src/server"
import { setSSRRuntime, type Renderable } from "@kikojs/dom"
import { renderToFragment, ssrRuntime } from "../../dom/src/ssr"

// 服务端渲染分支：router 组件通过 @kikojs/dom 的 getSSRRuntime 判断 SSR 模式，
// 因此必须把运行时注册到「dist 实例」（setSSRRuntime 从 @kikojs/dom 导入），
// 与组件读取的 getSSRRuntime 是同一对。afterAll 复位，避免毒化本进程其他测试。
beforeAll(async () => {
  await import("./setup")
  setSSRRuntime(ssrRuntime)
})

afterAll(() => {
  setSSRRuntime(null)
})

const Home = (): Renderable => <h1>Home</h1>

describe("router SSR", () => {
  it("Router renders its children without touching the DOM", async () => {
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [{ path: "/", component: Home }],
    })
    const html = await renderToFragment(() => (
      <Router router={router}>
        <section class="s">
          <b>passthrough</b>
        </section>
      </Router>
    ))
    expect(html).toBe('<section class="s"><b>passthrough</b></section>')
  })

  it("Outlet renders the matched route statically (explicit router)", async () => {
    const router = createRouter({
      history: createMemoryHistory("/about"),
      routes: [
        { path: "/", component: Home },
        { path: "/about", component: () => <p>About</p> },
      ],
    })
    const html = await renderToFragment(() => <Outlet router={router} />)
    expect(html).toBe("<p>About</p>")
  })

  it("Outlet renders nothing (no crash) when no router is reachable", async () => {
    const html = await renderToFragment(() => <Outlet />)
    expect(html).toBe("")
  })

  it("nested layouts resolve depth via the SSR frame stack", async () => {
    const Layout = (): Renderable => (
      <main>
        <Outlet />
      </main>
    )
    const router = createRouter({
      history: createMemoryHistory("/users"),
      routes: [
        {
          path: "/",
          component: Layout,
          children: [{ path: "users", component: () => <p>users list</p> }],
        },
      ],
    })
    const html = await renderToFragment(() => <Outlet router={router} />)
    expect(html).toBe("<main><p>users list</p></main>")
  })

  it("Link falls back to the raw `to` when no router is reachable", async () => {
    const html = await renderToFragment(() => <Link to="/about">About</Link>)
    expect(html).toBe('<a href="/about">About</a>')
  })

  it("Navigate renders nothing on the server", async () => {
    const html = await renderToFragment(() => <Navigate to="/x" />)
    expect(html).toBe("")
  })

  it("withSSRRouter resolves Link href per request scope (no setActiveRouter)", async () => {
    const router = createRouter({
      base: "/app",
      history: createMemoryHistory("/users"),
      routes: [
        { path: "/", component: Home, children: [{ path: "users", component: () => <p>U</p> }] },
      ],
    })
    const html = await withSSRRouter(router, () =>
      renderToFragment(() => <Link to="/users/1">U1</Link>),
    )
    expect(html).toBe('<a href="/app/users/1">U1</a>')
  })

  it("withSSRRouter resolves Outlet and hooks without a preset router", async () => {
    let seenMode = ""
    const Users = (): Renderable => {
      seenMode = useRouter().mode
      return <p>users</p>
    }
    const router = createRouter({
      history: createMemoryHistory("/users"),
      routes: [
        { path: "/", component: Home },
        { path: "/users", component: Users },
      ],
    })
    const html = await withSSRRouter(router, () => renderToFragment(() => <Outlet />))
    expect(html).toBe("<p>users</p>")
    expect(seenMode).toBe("memory")
  })

  it("concurrent renders keep each request's router isolated across awaits", async () => {
    const routerA = createRouter({
      base: "/a",
      history: createMemoryHistory("/a/"),
      routes: [
        { path: "/", component: Home, children: [{ path: "about", component: () => <p>A</p> }] },
      ],
    })
    const routerB = createRouter({
      base: "/b",
      history: createMemoryHistory("/b/"),
      routes: [
        { path: "/", component: Home, children: [{ path: "about", component: () => <p>B</p> }] },
      ],
    })
    // 请求 A 的组件在渲染中途挂起，等请求 B 完整渲染完再恢复——
    // 恢复后仍必须解析到 A 的 router（base /a），不能读到 B 或 null。
    const { promise: gate, resolve: release } = Promise.withResolvers<void>()
    const Nav = async (): Promise<Renderable> => {
      await gate
      return <Link to="/about">About</Link>
    }
    const renderA = withSSRRouter(routerA, () => renderToFragment(() => <Nav />))
    const renderB = withSSRRouter(routerB, () => renderToFragment(() => <Nav />))
    release()
    const [a, b] = await Promise.all([renderA, renderB])
    expect(a).toBe('<a href="/a/about">About</a>')
    expect(b).toBe('<a href="/b/about">About</a>')
  })

  it("Router propagates its router to direct children (Outlet/Link/hooks)", async () => {
    let seenPath = ""
    const Users = (): Renderable => {
      seenPath = useRouter().location.get().path
      return <p>users</p>
    }
    const Layout = (): Renderable => (
      <main>
        <Outlet />
      </main>
    )
    const router = createRouter({
      base: "/app",
      history: createMemoryHistory("/users"),
      routes: [
        {
          path: "/",
          component: Layout,
          children: [{ path: "users", component: Users }],
        },
      ],
    })
    const html = await renderToFragment(() => (
      <Router router={router}>
        <Outlet />
        <Link to="/about">About</Link>
      </Router>
    ))
    expect(html).toBe('<main><p>users</p></main><a href="/app/about">About</a>')
    expect(seenPath).toBe("/users")
  })

  it("Router propagates its router to nested layout children", async () => {
    const Layout = (): Renderable => (
      <main>
        <Link to="/users">Users</Link>
        <Outlet />
      </main>
    )
    const router = createRouter({
      history: createMemoryHistory("/users"),
      routes: [
        { path: "/", component: Layout, children: [{ path: "users", component: () => <p>U</p> }] },
      ],
    })
    const html = await renderToFragment(() => (
      <Router router={router}>
        <Outlet />
      </Router>
    ))
    expect(html).toBe('<main><a href="/users">Users</a><p>U</p></main>')
  })

  it("Outlet renders empty until the initial loader resolves, then renders the data", async () => {
    // SSR must await router.ready before rendering; rendering early must not
    // execute the route component with a stale/undefined data snapshot.
    const { promise, resolve } = Promise.withResolvers<string>()
    let runs = 0
    const User = (): Renderable => {
      runs++
      const data = useLoaderData<string>()
      return <p>{data() ?? "loading"}</p>
    }
    const router = createRouter({
      history: createMemoryHistory("/u/1"),
      routes: [
        {
          path: "/u/:id",
          loader: ({ params }) => {
            void params
            return promise
          },
          component: User,
        },
      ],
    })
    const before = await renderToFragment(() => <Outlet router={router} />)
    expect(before).toBe("")
    expect(runs).toBe(0)
    resolve("DATA")
    await router.ready
    const after = await renderToFragment(() => <Outlet router={router} />)
    expect(after).toBe("<p>DATA</p>")
    expect(runs).toBe(1)
    router.dispose()
  })

  it("component-less layout routes pass through to the child route", async () => {
    const router = createRouter({
      history: createMemoryHistory("/admin/users"),
      routes: [
        {
          path: "/",
          children: [
            {
              path: "admin",
              children: [{ path: "users", component: () => <p>admin users</p> }],
            },
          ],
        },
      ],
    })
    const html = await renderToFragment(() => <Outlet router={router} />)
    expect(html).toBe("<p>admin users</p>")
  })
})
