/** @jsxImportSource @kikojs/dom */
import "./setup"
import { describe, it, expect } from "bun:test"
import { computed } from "@kikojs/signal"
import { createRouter } from "../src/router"
import { createMemoryHistory } from "../src/history"
import { Outlet, Router } from "../src/components"
import { useLoaderData } from "../src/hooks"
import { notFound, redirect } from "../src/utils"
import { renderHead, renderRouterDataScript, serializeRouterData } from "../src/head"
import type { RouteRecord } from "../src/types"
import { render } from "@kikojs/dom"
import { renderToFragment, ssrRuntime } from "../../dom/src/ssr"
import { setSSRRuntime } from "@kikojs/dom"

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}
function mount(router: ReturnType<typeof createRouter>): HTMLElement {
  const container = document.createElement("div")
  render(
    <Router router={router}>
      <Outlet />
    </Router>,
    container,
  )
  return container
}

describe("router loader / useLoaderData", () => {
  it("blocks navigation until loader resolves and then shows the data", async () => {
    const { promise, resolve } = Promise.withResolvers<string>()
    let calls = 0
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/user/:id",
          loader: ({ params }) => {
            calls++
            return params.id === "1" ? "one" : promise
          },
          component: () => {
            const data = useLoaderData<string>()
            const view = computed(() => data())
            return document.createTextNode(`user:${view.get()}`)
          },
        },
      ],
    })
    const container = mount(router)
    await router.ready
    expect(container.textContent).toBe("home")

    // A loader that never resolves must hold the old page: the location,
    // rendered content and loaderData all stay on the previous route.
    const slow = router.navigate("/user/2")
    await flush()
    await flush()
    expect(router.location.get().path).toBe("/")
    expect(container.textContent).toBe("home")
    expect(router.loaderData.get()).toEqual([])

    // Once the loader resolves the navigation commits with its data.
    resolve("two")
    await slow
    expect(router.location.get().path).toBe("/user/2")
    expect(container.textContent).toBe("user:two")
    expect(router.loaderData.get()).toEqual(["two"])
    expect(calls).toBe(1)

    // A synchronously-resolving loader commits too. The route component is
    // reused (same route identity) so its eagerly-read text stays on the old
    // value while loaderData/location update for the new params.
    await router.navigate("/user/1")
    expect(router.location.get().path).toBe("/user/1")
    expect(router.loaderData.get()).toEqual(["one"])
    expect(calls).toBe(2)
    router.dispose()
  })

  it("re-runs loader on params change without recreating component; data updates reactively", async () => {
    let componentRuns = 0
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/user/:id",
          loader: ({ params }) => Promise.resolve(`data:${params.id}`),
          component: () => {
            componentRuns++
            const data = useLoaderData<string>()
            return <span>{computed(() => `[${data.get()}]`)}</span>
          },
        },
      ],
    })
    const container = mount(router)
    await router.ready
    await router.navigate("/user/1")
    expect(container.textContent).toBe("[data:1]")
    expect(componentRuns).toBe(1)

    await router.navigate("/user/2")
    await flush()
    expect(container.textContent).toBe("[data:2]")
    expect(componentRuns).toBe(1)
    router.dispose()
  })

  it("runs parent and child loaders in parallel before commit", async () => {
    const started: string[] = []
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        {
          path: "/",
          component: () => document.createTextNode("home"),
        },
        {
          path: "/app",
          loader: async () => {
            started.push("layout")
            return "layout-data"
          },
          component: () => document.createElement("div"),
          children: [
            {
              path: "page",
              loader: async () => {
                started.push("page")
                return "page-data"
              },
              component: () => document.createElement("div"),
            },
          ],
        },
      ],
    })
    await router.ready
    await router.navigate("/app/page")
    expect(started).toEqual(["layout", "page"])
    expect(router.loaderData.get()).toEqual(["layout-data", "page-data"])
    router.dispose()
  })

  it("loader can redirect before commit", async () => {
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/old",
          loader: () => {
            throw redirect("/new")
          },
          component: () => document.createTextNode("old"),
        },
        { path: "/new", loader: () => "new-data", component: () => document.createTextNode("new") },
      ],
    })
    await router.ready
    await router.navigate("/old")
    expect(router.location.get().path).toBe("/new")
    expect(router.loaderData.get()).toEqual(["new-data"])
    router.dispose()
  })

  it("aborts in-flight loader when superseded by a newer navigation", async () => {
    let aborted = false
    const { promise, resolve } = Promise.withResolvers<string>()
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/slow",
          loader: ({ signal }) => {
            signal.addEventListener("abort", () => {
              aborted = true
            })
            return promise
          },
          component: () => document.createTextNode("slow"),
        },
        { path: "/fast", component: () => document.createTextNode("fast") },
      ],
    })
    await router.ready
    const slow = router.navigate("/slow")
    await flush()
    const fast = router.navigate("/fast")
    await fast
    expect(router.location.get().path).toBe("/fast")
    expect(aborted).toBe(true)
    resolve("late")
    await slow
    expect(router.location.get().path).toBe("/fast")
    router.dispose()
  })
})

describe("router notFound / status", () => {
  it("unmatched path renders catch-all with status 404", async () => {
    const router = createRouter({
      history: createMemoryHistory("/missing"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        { path: "*", component: () => document.createTextNode("404 page") },
      ],
    })
    await router.ready
    expect(router.status.get()).toBe(404)
    expect(router.notFound.get()).toBe(true)
    expect(router.currentRoute.get()?.path).toBe("*")
    const container = mount(router)
    expect(container.textContent).toBe("404 page")
    router.dispose()
  })

  it("loader throwing notFound renders catch-all while keeping layout loader data", async () => {
    let layoutAborted = false
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        {
          path: "/",
          loader: async ({ signal }) => {
            signal.addEventListener("abort", () => {
              layoutAborted = true
            })
            return "layout-data"
          },
          component: () => document.createElement("main"),
          children: [
            {
              path: "user/:id",
              loader: () => {
                throw notFound("missing user")
              },
              component: () => document.createTextNode("user"),
            },
            {
              path: "*",
              loader: () => "root-404",
              component: () => document.createTextNode("root 404"),
            },
          ],
        },
        {
          path: "/account",
          component: () => document.createElement("section"),
          children: [
            {
              path: "*",
              loader: () => "account-404",
              component: () => document.createTextNode("acct"),
            },
          ],
        },
      ],
    })
    await router.ready
    await router.navigate("/user/1")
    expect(router.status.get()).toBe(404)
    expect(router.notFound.get()).toBe(true)
    expect(router.currentRoute.get()?.path).toBe("*")
    // 布局前缀的 loader 不被 notFound 中止，数据保留；catch-all 叶子拿到 notFound(data)
    expect(layoutAborted).toBe(false)
    expect(router.loaderData.get()).toEqual(["layout-data", "missing user"])
    router.dispose()
  })

  it("ready exposes status and head for SSR", async () => {
    setSSRRuntime(ssrRuntime)
    try {
      const router = createRouter({
        history: createMemoryHistory("/missing"),
        routes: [
          {
            path: "/about",
            head: { title: "About" },
            component: () => <div />,
          },
          { path: "*", head: { title: "Not Found" }, component: () => <div /> },
        ],
      })
      const ready = await router.ready
      expect(ready.status).toBe(404)
      expect(ready.notFound).toBe(true)
      expect(ready.head?.title).toBe("Not Found")
      const html = await renderToFragment(() => <Outlet router={router} />)
      // The catch-all route is what actually renders for the missing path.
      expect(html).toBe("<div></div>")
      router.dispose()
    } finally {
      setSSRRuntime(null)
    }
  })
})

describe("router head", () => {
  it("merges parent/child head and updates document.head on navigation", async () => {
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        {
          path: "/",
          head: { title: "Home", meta: [{ name: "description", content: "root" }] },
          component: () => document.createTextNode("home"),
        },
        {
          path: "/post/:id",
          head: ({ data, params }: { data: unknown; params: Record<string, string> }) => ({
            title: `Post ${params.id}`,
            meta: [{ name: "description", content: String(data) }],
          }),
          loader: ({ params }) => `content-${params.id}`,
          component: () => document.createTextNode("post"),
        },
      ],
    })
    mount(router)
    await router.ready
    await flush()
    expect(document.title).toBe("Home")
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute("content")).toBe(
      "root",
    )

    await router.navigate("/post/7")
    await flush()
    expect(document.title).toBe("Post 7")
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute("content")).toBe(
      "content-7",
    )
    // 只有一份，重复更新不累积
    expect(document.head.querySelectorAll('meta[name="description"]').length).toBe(1)

    // The same head is also serializable for SSR via renderHead(router).
    expect(renderHead(router)).toBe(
      '<title>Post 7</title><meta name="description" content="content-7">',
    )
    router.dispose()
  })
})

describe("router hydration data", () => {
  it("serializes and adopts loader data / status / head without re-running loaders", async () => {
    let loaderCalls = 0
    const makeRoutes = (): RouteRecord[] => [
      { path: "/", component: () => document.createTextNode("home") },
      {
        path: "/user/:id",
        loader: ({ params }) => {
          loaderCalls++
          return `user-${params.id}`
        },
        head: ({ data }: { data: unknown }) => ({ title: `T-${String(data)}` }),
        component: () => {
          const data = useLoaderData<string>()
          return document.createTextNode(data() ?? "")
        },
      },
    ]
    const serverRouter = createRouter({
      history: createMemoryHistory("/user/3"),
      routes: makeRoutes(),
    })
    await serverRouter.ready
    const serialized = serializeRouterData(serverRouter)
    expect(serialized.data).toEqual([{ index: 0, value: "user-3" }])
    expect(serialized.status).toBe(200)
    expect(loaderCalls).toBe(1)
    serverRouter.dispose()

    let clientLoaderCalls = 0
    const clientRouter = createRouter({
      history: createMemoryHistory("/user/3"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/user/:id",
          loader: () => {
            clientLoaderCalls++
            return "client"
          },
          head: ({ data }: { data: unknown }) => ({ title: `T-${String(data)}` }),
          component: () => {
            const data = useLoaderData<string>()
            return document.createTextNode(`c:${data()}`)
          },
        },
      ],
      hydrationData: serialized,
    })
    const ready = await clientRouter.ready
    expect(clientLoaderCalls).toBe(0)
    expect(clientRouter.loaderData.get()).toEqual(["user-3"])
    expect(ready.head?.title).toBe("T-user-3")
    clientRouter.dispose()

    // The serialized payload is JSON-safe: it survives the data-script
    // round-trip (renderRouterDataScript → JSON.parse) and still adopts.
    const script = renderRouterDataScript(serverRouter)
    const json = script.slice(
      '<script id="kiko-router-data" type="application/json">'.length,
      -"</script>".length,
    )
    clientLoaderCalls = 0
    const roundTripped = createRouter({
      history: createMemoryHistory("/user/3"),
      routes: makeRoutes(),
      hydrationData: json,
    })
    await roundTripped.ready
    expect(clientLoaderCalls).toBe(0)
    expect(roundTripped.loaderData.get()).toEqual(["user-3"])
    roundTripped.dispose()
  })

  it("ignores hydration data for a different location", async () => {
    const router = createRouter({
      history: createMemoryHistory("/other"),
      routes: [
        { path: "/other", loader: () => "fresh", component: () => document.createTextNode("o") },
      ],
      hydrationData: {
        v: 1,
        location: "/previous",
        matched: [{ path: "/other", params: {} }],
        data: [{ index: 0, value: "stale" }],
        status: 200,
      },
    })
    await router.ready
    expect(router.loaderData.get()).toEqual(["fresh"])
    router.dispose()
  })
})
