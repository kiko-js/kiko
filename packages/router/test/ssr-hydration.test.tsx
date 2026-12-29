/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "bun:test"
import { Router, Outlet } from "../src/components"
import { createRouter } from "../src/router"
import { createMemoryHistory } from "../src/history"
import { useLoaderData } from "../src/hooks"
import { renderHead, renderRouterDataScript } from "../src/head"
import { setSSRRuntime, hydrate, type Renderable } from "@kikojs/dom"
import { renderToFragment, ssrRuntime } from "../../dom/src/ssr"
import type { RouteRecord } from "../src/types"

function flushMicrotasks(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

async function drainMicrotasks(max = 40): Promise<void> {
  for (let i = 0; i < max; i++) await flushMicrotasks()
}

function resetDocument(): void {
  document.head.innerHTML = ""
  document.body.innerHTML = ""
  document.title = ""
}

beforeAll(async () => {
  await import("./setup")
})

afterAll(() => {
  setSSRRuntime(null)
})

beforeEach(() => {
  resetDocument()
})

// 这些用例把 SSR 产出的 head / data script 写进进程级 document；运行器不带
// `--isolate` 时后续测试文件会看见残留的 #kiko-router-data 并误走水合。
// 每个用例结束后同样清理，保持文件间不共享页面状态。
afterEach(() => {
  resetDocument()
})

/**
 * Simulate the production full-page flow: render head + body + data script on
 * the server, place them in the document, then construct the client router with
 * auto-scanned hydration data and hydrate the app.
 */
async function runSSRThenHydrate(options: {
  routes: () => RouteRecord[]
  path: string
  clientRoutes?: () => RouteRecord[]
}) {
  const serverRoutes = options.routes()
  const serverRouter = createRouter({
    history: createMemoryHistory(options.path),
    routes: serverRoutes,
  })
  await serverRouter.ready
  const headHtml = renderHead(serverRouter)
  const dataScript = renderRouterDataScript(serverRouter)
  setSSRRuntime(ssrRuntime)
  let body = ""
  try {
    body = await renderToFragment(() => (
      <Router router={serverRouter}>
        <Outlet router={serverRouter} />
      </Router>
    ))
  } finally {
    setSSRRuntime(null)
  }

  // Assemble the page exactly as the server would emit it.
  document.head.innerHTML = headHtml
  document.body.innerHTML = `<div id="app">${body}</div>${dataScript}`
  const container = document.getElementById("app") as HTMLElement

  const clientRoutes = options.clientRoutes ? options.clientRoutes() : serverRoutes
  const clientRouter = createRouter({
    history: createMemoryHistory(options.path),
    routes: clientRoutes,
  })
  const stop = hydrate(
    () => (
      <Router router={clientRouter}>
        <Outlet router={clientRouter} />
      </Router>
    ),
    container,
  )
  await drainMicrotasks()
  return { serverRouter, clientRouter, container, stop, headHtml, dataScript }
}

const Home = (): Renderable => <h1>Home</h1>

describe("SSR head + router data → client hydration", () => {
  it("server emits head and data script; client adopts both without re-running loaders", async () => {
    let serverLoaderCalls = 0
    let clientLoaderCalls = 0
    let renders = 0
    const User = () => {
      renders++
      const data = useLoaderData<string>()
      return <p>{`loaded:${data()}`}</p>
    }
    const serverRoutes: RouteRecord[] = [
      { path: "/", component: Home },
      {
        path: "/user/:id",
        loader: ({ params }) => {
          serverLoaderCalls++
          return `user-${params.id}`
        },
        head: ({ data }) => ({
          title: `User ${String(data)}`,
          meta: [{ name: "description", content: `Profile of ${String(data)}` }],
        }),
        component: User,
      },
    ]
    const serverRouter = createRouter({
      history: createMemoryHistory("/user/42"),
      routes: serverRoutes,
    })
    await serverRouter.ready
    const headHtml = renderHead(serverRouter)
    const dataScript = renderRouterDataScript(serverRouter)
    setSSRRuntime(ssrRuntime)
    let body = ""
    try {
      body = await renderToFragment(() => (
        <Router router={serverRouter}>
          <Outlet router={serverRouter} />
        </Router>
      ))
    } finally {
      setSSRRuntime(null)
    }
    document.head.innerHTML = headHtml
    document.body.innerHTML = `<div id="app">${body}</div>${dataScript}`
    const container = document.getElementById("app") as HTMLElement

    const clientRouter = createRouter({
      history: createMemoryHistory("/user/42"),
      routes: [
        { path: "/", component: Home },
        {
          path: "/user/:id",
          loader: ({ params }) => {
            clientLoaderCalls++
            return `client-${params.id}`
          },
          head: ({ data }) => ({
            title: `User ${String(data)}`,
            meta: [{ name: "description", content: `Profile of ${String(data)}` }],
          }),
          component: User,
        },
      ],
    })
    const stop = hydrate(
      () => (
        <Router router={clientRouter}>
          <Outlet router={clientRouter} />
        </Router>
      ),
      container,
    )
    await drainMicrotasks()

    // Server ran its loader once and produced the matching head + script.
    expect(serverLoaderCalls).toBe(1)
    expect(serverRouter.head.get()?.title).toBe("User user-42")
    // Client adopted serialized data: no second loader run, same rendered data.
    expect(clientLoaderCalls).toBe(0)
    expect(clientRouter.loaderData.get()).toEqual(["user-42"])
    expect(clientRouter.head.get()).toEqual({
      title: "User user-42",
      meta: [{ name: "description", content: "Profile of user-42" }],
    })
    // DOM adopted the SSR markup and head tags without duplication.
    expect(container.textContent).toBe("loaded:user-42")
    expect(document.title).toBe("User user-42")
    expect(document.head.querySelectorAll('meta[name="description"]').length).toBe(1)
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute("content")).toBe(
      "Profile of user-42",
    )
    // The route component runs once on the server and once on the client to
    // adopt the existing nodes; it does not re-run when navigation happens or
    // when the same location is hydrated.
    expect(renders).toBe(2)
    stop()
    serverRouter.dispose()
    clientRouter.dispose()
  })

  it("client hydration falls back to its own loader when serialized data is stale", async () => {
    let clientCalls = 0
    // Server rendered /user/1; the client URL is /user/2 (e.g. a stale page
    // restored from cache). The mismatched serialized data must be ignored and
    // the client loader must run for the real location.
    const serverRoutes: RouteRecord[] = [
      { path: "/", component: Home },
      {
        path: "/user/:id",
        loader: ({ params }) => `server-${params.id}`,
        component: () => <p>user</p>,
      },
    ]
    const serverRouter = createRouter({
      history: createMemoryHistory("/user/1"),
      routes: serverRoutes,
    })
    await serverRouter.ready
    const dataScript = renderRouterDataScript(serverRouter)
    setSSRRuntime(ssrRuntime)
    const body = await renderToFragment(() => (
      <Router router={serverRouter}>
        <Outlet router={serverRouter} />
      </Router>
    ))
    setSSRRuntime(null)
    document.body.innerHTML = `<div id="app">${body}</div>${dataScript}`
    const container = document.getElementById("app") as HTMLElement

    const clientRouter = createRouter({
      history: createMemoryHistory("/user/2"),
      routes: [
        { path: "/", component: Home },
        {
          path: "/user/:id",
          loader: ({ params }) => {
            clientCalls++
            return `client-${params.id}`
          },
          // Same static markup as the server so the only observable change is
          // the loader data (the location mismatch must not trigger hydration
          // text-mismatch noise).
          component: () => <p>user</p>,
        },
      ],
    })
    const stop = hydrate(
      () => (
        <Router router={clientRouter}>
          <Outlet router={clientRouter} />
        </Router>
      ),
      container,
    )
    await drainMicrotasks()
    // Location mismatch → client runs its own loader and shows its own data.
    expect(clientCalls).toBe(1)
    expect(clientRouter.loaderData.get()).toEqual(["client-2"])
    expect(container.textContent).toBe("user")
    stop()
    serverRouter.dispose()
    clientRouter.dispose()
  })

  it("adopts a 404/notFound SSR result including the head and catch-all chain", async () => {
    let clientLoaderCalls = 0
    const serverRoutes: RouteRecord[] = [
      { path: "/", component: Home },
      {
        path: "/users/:id",
        loader: () => {
          throw new Error("should not run on server for /missing")
        },
        component: () => <p>user</p>,
      },
      {
        path: "*",
        loader: () => "missing",
        head: { title: "Not Found" },
        component: () => <p>404 page</p>,
      },
    ]
    const serverRouter = createRouter({
      history: createMemoryHistory("/missing"),
      routes: serverRoutes,
    })
    await serverRouter.ready
    const headHtml = renderHead(serverRouter)
    const dataScript = renderRouterDataScript(serverRouter)
    setSSRRuntime(ssrRuntime)
    const body = await renderToFragment(() => (
      <Router router={serverRouter}>
        <Outlet router={serverRouter} />
      </Router>
    ))
    setSSRRuntime(null)
    document.head.innerHTML = headHtml
    document.body.innerHTML = `<div id="app">${body}</div>${dataScript}`
    const container = document.getElementById("app") as HTMLElement

    const clientRouter = createRouter({
      history: createMemoryHistory("/missing"),
      routes: [
        { path: "/", component: Home },
        {
          path: "/users/:id",
          loader: () => {
            clientLoaderCalls++
            return "client"
          },
          component: () => <p>user</p>,
        },
        {
          path: "*",
          loader: () => {
            clientLoaderCalls++
            return "client-404"
          },
          head: { title: "Not Found" },
          component: () => <p>404 page</p>,
        },
      ],
    })
    const stop = hydrate(
      () => (
        <Router router={clientRouter}>
          <Outlet router={clientRouter} />
        </Router>
      ),
      container,
    )
    await drainMicrotasks()
    expect(clientLoaderCalls).toBe(0)
    expect(clientRouter.status.get()).toBe(404)
    expect(clientRouter.notFound.get()).toBe(true)
    expect(clientRouter.loaderData.get()).toEqual(["missing"])
    expect(container.textContent).toBe("404 page")
    expect(document.title).toBe("Not Found")
    stop()
    serverRouter.dispose()
    clientRouter.dispose()
  })

  it("restores document.title / meta to the pre-mount state when the hydrated Router unmounts", async () => {
    const routes: RouteRecord[] = [
      {
        path: "/",
        head: { title: "Home", meta: [{ name: "description", content: "home" }] },
        component: Home,
      },
    ]
    const { serverRouter, clientRouter, stop } = await runSSRThenHydrate({
      path: "/",
      routes: () => routes,
    })
    expect(document.title).toBe("Home")
    expect(document.head.querySelector('meta[name="description"]')).not.toBeNull()
    stop()
    // Hydration cleanup must remove the adopted head nodes; the page must not
    // keep route-specific metadata after the app is torn down.
    expect(document.head.querySelector('meta[name="description"]')).toBeNull()
    serverRouter.dispose()
    clientRouter.dispose()
  })
})
