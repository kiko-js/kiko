/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll, afterAll } from "bun:test"
import { Router, Link, Outlet, Navigate } from "../src/components"
import { createRouter } from "../src/router"
import { createMemoryHistory } from "../src/history"
import { setSSRRuntime, hydrate, type Renderable } from "@kikojs/dom"
import { createSignal, onCleanup } from "@kikojs/signal"
import { renderToFragment, ssrRuntime } from "../../dom/src/ssr"

// SSR（字符串运行时，src 实例）产出 HTML → 客户端 hydrate（dist 实例，与
// components.tsx 的 trackCleanup/ watching 同一模块实例）采纳。afterAll 复位
// SSR 运行时，避免毒化本进程其他测试。

function flushMicrotasks(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

async function drainMicrotasks(max = 20): Promise<void> {
  for (let i = 0; i < max; i++) {
    await flushMicrotasks()
  }
}

const Home = (): Renderable => <h1>Home</h1>
const About = (): Renderable => <h1>About</h1>

beforeAll(async () => {
  await import("./setup")
})

afterAll(() => {
  setSSRRuntime(null)
})

function mount(html: string): HTMLElement {
  const container = document.createElement("div")
  container.innerHTML = html
  document.body.appendChild(container)
  return container
}

describe("router hydration", () => {
  it("hydrates Router/Link/Outlet: activeClass applies, clicks navigate in place", async () => {
    const routes = [
      { path: "/", component: Home },
      { path: "/about", component: About },
    ]
    const serverRouter = createRouter({ history: createMemoryHistory("/about"), routes })
    setSSRRuntime(ssrRuntime)
    const html = await renderToFragment(() => (
      <Router router={serverRouter}>
        <Link to="/" activeClass="on">
          Home
        </Link>
        <Link to="/about" activeClass="on">
          About
        </Link>
        <Outlet router={serverRouter} />
      </Router>
    ))
    setSSRRuntime(null)

    const container = mount(html)
    const clientRouter = createRouter({ history: createMemoryHistory("/about"), routes })
    const stop = hydrate(
      () => (
        <Router router={clientRouter}>
          <Link to="/" activeClass="on" exact>
            Home
          </Link>
          <Link to="/about" activeClass="on">
            About
          </Link>
          <Outlet router={clientRouter} />
        </Router>
      ),
      container,
    )
    await drainMicrotasks()

    // 采纳后补上响应式部分：激活态高亮
    const links = container.querySelectorAll("a")
    expect(links.length).toBe(2)
    expect(links[0]!.classList.contains("on")).toBe(false)
    expect(links[1]!.classList.contains("on")).toBe(true)

    // 点击拦截生效：SPA 导航（不整页跳转），Outlet 原地换内容
    links[0]!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
    await drainMicrotasks()
    expect(clientRouter.location.get().path).toBe("/")
    expect(container.querySelector("h1")?.textContent).toBe("Home")

    stop()
  })

  it("hydrates nested layouts and keeps swapping after navigation", async () => {
    const Layout = (): Renderable => (
      <main>
        <Outlet />
      </main>
    )
    const routes = [
      {
        path: "/",
        component: Layout,
        children: [{ path: "users", component: (): Renderable => <p>users list</p> }],
      },
    ]
    const serverRouter = createRouter({ history: createMemoryHistory("/users"), routes })
    setSSRRuntime(ssrRuntime)
    const html = await renderToFragment(() => <Outlet router={serverRouter} />)
    setSSRRuntime(null)
    expect(html).toBe("<main><p>users list</p></main>")

    const container = mount(html)
    const clientRouter = createRouter({ history: createMemoryHistory("/users"), routes })
    const stop = hydrate(() => <Outlet router={clientRouter} />, container)
    await drainMicrotasks()
    expect(container.querySelector("main p")?.textContent).toBe("users list")

    clientRouter.push("/")
    await drainMicrotasks()
    // 根路由没有 layout —— Outlet 换出整个已采纳分支
    expect(container.querySelector("main p")).toBeNull()
    stop()
  })

  it("hydrate disposer disposes the router", async () => {
    const routes = [{ path: "/", component: Home }]
    const serverRouter = createRouter({ history: createMemoryHistory("/"), routes })
    setSSRRuntime(ssrRuntime)
    const html = await renderToFragment(() => (
      <Router router={serverRouter}>
        <Outlet router={serverRouter} />
      </Router>
    ))
    setSSRRuntime(null)

    const container = mount(html)
    const clientRouter = createRouter({ history: createMemoryHistory("/"), routes })
    let disposed = false
    const rawDispose = clientRouter.dispose.bind(clientRouter)
    clientRouter.dispose = () => {
      disposed = true
      rawDispose()
    }
    const stop = hydrate(
      () => (
        <Router router={clientRouter}>
          <Outlet router={clientRouter} />
        </Router>
      ),
      container,
    )
    expect(disposed).toBe(false)
    stop()
    // 回归：水合模式的清理挂水合根（子树会被 Outlet 交换移走，挂节点上会丢）
    expect(disposed).toBe(true)
  })

  it("hydrates Navigate: adopts nothing, navigates after Router body runs", async () => {
    const routes = [
      { path: "/", component: Home },
      { path: "/about", component: About },
    ]
    const serverRouter = createRouter({ history: createMemoryHistory("/"), routes })
    setSSRRuntime(ssrRuntime)
    const html = await renderToFragment(() => (
      <Router router={serverRouter}>
        <Navigate to="/about" />
      </Router>
    ))
    setSSRRuntime(null)
    expect(html).toBe("")

    const container = mount(html)
    const clientRouter = createRouter({ history: createMemoryHistory("/"), routes })
    const stop = hydrate(
      () => (
        <Router router={clientRouter}>
          <Navigate to="/about" />
        </Router>
      ),
      container,
    )
    await drainMicrotasks()
    expect(clientRouter.location.get().path).toBe("/about")
    stop()
  })

  it("disposes route component cleanups after hydration when navigating away", async () => {
    let cleaned = 0
    const PageA = (): Renderable => {
      onCleanup(() => {
        cleaned++
      })
      return <h1>A</h1>
    }
    const routes = [
      { path: "/a", component: PageA },
      { path: "/home", component: Home },
    ]
    const serverRouter = createRouter({ history: createMemoryHistory("/a"), routes })
    setSSRRuntime(ssrRuntime)
    const html = await renderToFragment(() => (
      <Router router={serverRouter}>
        <Outlet router={serverRouter} />
      </Router>
    ))
    setSSRRuntime(null)
    expect(html).toContain("<h1>A</h1>")

    const container = mount(html)
    const clientRouter = createRouter({ history: createMemoryHistory("/a"), routes })
    const stop = hydrate(
      () => (
        <Router router={clientRouter}>
          <Outlet router={clientRouter} />
        </Router>
      ),
      container,
    )
    await drainMicrotasks()
    expect(cleaned).toBe(0)
    await clientRouter.navigate("/home")
    await drainMicrotasks()
    expect(container.querySelector("h1")?.textContent).toBe("Home")
    // 回归：水合采纳的组件体 cleanup 必须随路由切走释放
    expect(cleaned).toBe(1)
    stop()
  })

  it("keeps the Outlet alive when the first hydrated route renders empty", async () => {
    const Empty = (): Renderable => null
    const routes = [
      { path: "/empty", component: Empty },
      { path: "/home", component: Home },
    ]
    const serverRouter = createRouter({ history: createMemoryHistory("/empty"), routes })
    setSSRRuntime(ssrRuntime)
    const html = await renderToFragment(() => <Outlet router={serverRouter} />)
    setSSRRuntime(null)
    expect(html).toBe("")

    const container = mount(html)
    const clientRouter = createRouter({ history: createMemoryHistory("/empty"), routes })
    const stop = hydrate(() => <Outlet router={clientRouter} />, container)
    await drainMicrotasks()

    await clientRouter.navigate("/home")
    await drainMicrotasks()
    expect(clientRouter.location.get().path).toBe("/home")
    expect(container.querySelector("h1")?.textContent).toBe("Home")
    stop()
  })

  it("reports a hydrated Navigate whose target fails to resolve (redirect loop)", async () => {
    const routes = [
      { path: "/", component: Home },
      { path: "/a", redirect: "/b" },
      { path: "/b", redirect: "/a" },
    ]
    const serverRouter = createRouter({ history: createMemoryHistory("/"), routes })
    setSSRRuntime(ssrRuntime)
    const html = await renderToFragment(() => (
      <Router router={serverRouter}>
        <Navigate to="/a" />
      </Router>
    ))
    setSSRRuntime(null)
    expect(html).toBe("")

    const container = mount(html)
    const clientRouter = createRouter({ history: createMemoryHistory("/"), routes })
    const reported: unknown[] = []
    const prev = globalThis.reportError
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const stop = hydrate(
        () => (
          <Router router={clientRouter}>
            <Navigate to="/a" />
          </Router>
        ),
        container,
      )
      for (let i = 0; i < 200 && reported.length === 0; i++) await flushMicrotasks()
      expect(reported.length).toBeGreaterThan(0)
      expect((reported[0] as Error).message).toMatch(/Too many redirects/)
      expect(clientRouter.location.get().path).toBe("/")
      stop()
    } finally {
      globalThis.reportError = prev
      serverRouter.dispose()
      clientRouter.dispose()
    }
  })

  it("hydrates a keepAlive route and keeps the adopted state when navigating away and back", async () => {
    const count = createSignal(1)
    let runs = 0
    const PageA = (): Renderable => {
      runs++
      return <div>{["a:", count]}</div>
    }
    const PageB = (): Renderable => <div>B</div>
    const routes = [
      { path: "/a", component: PageA, keepAlive: true },
      { path: "/b", component: PageB },
    ]
    const serverRouter = createRouter({ history: createMemoryHistory("/a"), routes })
    setSSRRuntime(ssrRuntime)
    const html = await renderToFragment(() => (
      <Router router={serverRouter}>
        <Outlet router={serverRouter} />
      </Router>
    ))
    setSSRRuntime(null)
    expect(html).toBe("<div>a:<!---->1</div>")

    const container = mount(html)
    const clientRouter = createRouter({ history: createMemoryHistory("/a"), routes })
    const stop = hydrate(
      () => (
        <Router router={clientRouter}>
          <Outlet router={clientRouter} />
        </Router>
      ),
      container,
    )
    await drainMicrotasks()
    count.set(7)
    await drainMicrotasks()
    expect(container.textContent).toBe("a:7")

    // Navigate away: the branch is retained offscreen, so navigating back
    // restores the adopted nodes with their live signal binding (7, not 1).
    await clientRouter.navigate("/b")
    await drainMicrotasks()
    expect(container.textContent).toBe("B")
    const runsBeforeReturn = runs
    await clientRouter.navigate("/a")
    await drainMicrotasks()
    expect(container.textContent).toBe("a:7")
    // No new component run when the cached branch is reinserted.
    expect(runs).toBe(runsBeforeReturn)
    stop()
    serverRouter.dispose()
    clientRouter.dispose()
  })

  it("hydrated Outlet without a reachable router renders empty and does not crash", async () => {
    const container = mount("")
    const stop = hydrate(() => <Outlet />, container)
    await drainMicrotasks()
    expect(container.textContent).toBe("")
    stop()
  })
})
