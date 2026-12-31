/** @jsxImportSource @kikojs/dom */
import "./setup"
import { describe, it, expect } from "bun:test"
import { computed, effect } from "@kikojs/signal"
import { render, setSSRRuntime } from "@kikojs/dom"
import { renderToFragment, ssrRuntime } from "../../dom/src/ssr"
import { createRouter } from "../src/router"
import { createMemoryHistory } from "../src/history"
import { serializeRouterData } from "../src/head"
import { Outlet, Router } from "../src/components"
import {
  useActionData,
  useActionError,
  useLoaderData,
  useNavigation,
  useRouteError,
  useSubmit,
} from "../src/hooks"
import { notFound, redirect } from "../src/utils"
import type { RouteErrorContext, RouteRecord } from "../src/types"

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

async function waitFor(check: () => boolean, maxTicks = 200): Promise<void> {
  for (let i = 0; i < maxTicks && !check(); i++) await flush()
}

/** Capture errors routed to globalThis.reportError instead of printing them. */
async function captureErrors<T>(
  fn: (reported: unknown[]) => Promise<T> | T,
): Promise<[T, unknown[]]> {
  const reported: unknown[] = []
  const prev = globalThis.reportError
  globalThis.reportError = (e: unknown) => reported.push(e)
  try {
    const result = await fn(reported)
    return [result, reported]
  } finally {
    globalThis.reportError = prev
  }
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

describe("router.submit / action data", () => {
  it("runs the leaf action with a Request body then reruns loaders, exposing actionData", async () => {
    const order: string[] = []
    let loaderCalls = 0
    let componentRuns = 0
    let pushes = 0
    const hooks: { submit?: ReturnType<typeof useSubmit> } = {}
    const current: { router?: ReturnType<typeof createRouter> } = {}
    const history = createMemoryHistory("/")
    const rawPush = history.push.bind(history)
    history.push = (path, state) => {
      pushes++
      rawPush(path, state)
    }
    const router = createRouter({
      history,
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/users/:id",
          action: async ({
            request,
            params,
            query,
            location,
            route,
            router: currentRouter,
            signal,
          }) => {
            order.push("action")
            expect(request.method).toBe("POST")
            expect(request.url).toBe("http://localhost/users/7?tab=active")
            if (order.length === 1) expect(request.headers.get("x-from")).toBe("test")
            expect(params.id).toBe("7")
            expect(query.tab).toBe("active")
            expect(location.path).toBe("/users/7")
            expect(route.path).toBe("/users/:id")
            expect(currentRouter).toBe(current.router!)
            expect(signal.aborted).toBe(false)
            const fd = await request.formData()
            return { name: fd.get("name"), tags: fd.getAll("tag") }
          },
          loader: ({ params, query }) => {
            loaderCalls++
            order.push("loader")
            return `load:${loaderCalls}:${params.id}:${String(query.tab ?? "")}`
          },
          component: () => {
            componentRuns++
            const data = useLoaderData<string>()
            const actionData = useActionData<{ name: unknown; tags: unknown[] }>()
            const nav = useNavigation()
            hooks.submit = useSubmit()
            return (
              <div>
                {computed(
                  () =>
                    `${data() ?? ""}|${String(actionData()?.name ?? "")}|${String(actionData()?.tags?.join(",") ?? "")}|${nav()}`,
                )}
              </div>
            )
          },
        },
      ],
    })
    current.router = router
    const container = mount(router)
    await router.ready
    const fd = new FormData()
    fd.append("name", "ada")
    fd.append("tag", "a")
    fd.append("tag", "b")
    const result = await router.submit("/users/7?tab=active", {
      formData: fd,
      headers: { "x-from": "test" },
    })
    expect(result.status).toBe("committed")
    expect(result.actionError).toBeNull()
    expect(result.actionData).toEqual({ name: "ada", tags: ["a", "b"] })
    expect(order).toEqual(["action", "loader"])
    expect(loaderCalls).toBe(1)
    expect(router.location.get().fullPath).toBe("/users/7?tab=active")
    expect(router.loaderData.get()).toEqual(["load:1:7:active"])
    expect(router.actionData.get()).toEqual({ name: "ada", tags: ["a", "b"] })
    expect(router.actionError.get()).toBeNull()
    expect(pushes).toBe(1)
    await flush()
    expect(container.textContent).toBe("load:1:7:active|ada|a,b|idle")
    expect(componentRuns).toBe(1)

    // A plain record is normalized to FormData; same-URL submit reruns the
    // action + loader without pushing a duplicate history entry or rebuilding.
    const second = await hooks.submit!("/users/7?tab=active", {
      formData: { name: "bob", tag: ["x", "y"] },
    })
    expect(second.status).toBe("committed")
    expect(second.actionData).toEqual({ name: "bob", tags: ["x", "y"] })
    expect(loaderCalls).toBe(2)
    expect(componentRuns).toBe(1)
    expect(pushes).toBe(1)
    await flush()
    expect(container.textContent).toBe("load:2:7:active|bob|x,y|idle")
    router.dispose()
  })

  it("skips the action when the leaf route has none and still reruns loaders", async () => {
    let loaderCalls = 0
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/plain",
          loader: () => `plain-${++loaderCalls}`,
          component: () => document.createTextNode("plain"),
        },
      ],
    })
    await router.ready
    const result = await router.submit("/plain", { formData: { a: "1" } })
    expect(result.status).toBe("committed")
    expect(result.actionData).toBeUndefined()
    expect(result.actionError).toBeNull()
    expect(router.actionData.get()).toBeUndefined()
    expect(router.actionError.get()).toBeNull()
    expect(loaderCalls).toBe(1)
    expect(router.loaderData.get()).toEqual(["plain-1"])
    router.dispose()
  })

  it("handles redirect and notFound control flow from actions", async () => {
    let newLoaderCalls = 0
    let goneLoaderCalls = 0
    let catchAllLoaderCalls = 0
    let actionCalls = 0
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/old",
          action: () => {
            actionCalls++
            return redirect("/new")
          },
          component: () => document.createTextNode("old"),
        },
        {
          path: "/old-throw",
          action: () => {
            actionCalls++
            throw redirect("/new")
          },
          component: () => document.createTextNode("old-throw"),
        },
        {
          path: "/new",
          loader: () => `new-${++newLoaderCalls}`,
          component: () => document.createTextNode("new"),
        },
        {
          path: "/gone",
          action: () => {
            actionCalls++
            throw notFound("gone-data")
          },
          loader: () => `gone-${++goneLoaderCalls}`,
          component: () => document.createTextNode("gone"),
        },
        {
          path: "/gone-return",
          action: () => {
            actionCalls++
            return notFound("returned-gone")
          },
          component: () => document.createTextNode("gone-return"),
        },
        {
          path: "*",
          loader: () => `404-${++catchAllLoaderCalls}`,
          component: () => document.createTextNode("404"),
        },
      ],
    })
    const container = mount(router)
    await router.ready
    const r1 = await router.submit("/old", { formData: { a: "1" } })
    expect(r1.status).toBe("committed")
    expect(r1.actionData).toBeUndefined()
    expect(router.location.get().path).toBe("/new")
    expect(router.loaderData.get()).toEqual(["new-1"])
    expect(newLoaderCalls).toBe(1)
    await router.submit("/old-throw")
    expect(router.location.get().path).toBe("/new")
    expect(newLoaderCalls).toBe(2)
    await router.submit("/gone")
    expect(router.location.get().path).toBe("/gone")
    expect(router.status.get()).toBe(404)
    expect(router.notFound.get()).toBe(true)
    expect(router.currentRoute.get()?.path).toBe("*")
    // action notFound behaves like leaf loader notFound: the failed leaf and
    // catch-all loaders do not run; the catch-all slot gets notFound(data).
    expect(goneLoaderCalls).toBe(0)
    expect(catchAllLoaderCalls).toBe(0)
    expect(router.loaderData.get()).toEqual(["gone-data"])
    // Returning notFound() (not throwing) is control flow as well.
    await router.submit("/gone-return")
    expect(router.location.get().path).toBe("/gone-return")
    expect(router.status.get()).toBe(404)
    expect(router.notFound.get()).toBe(true)
    expect(router.currentRoute.get()?.path).toBe("*")
    expect(router.loaderData.get()).toEqual(["returned-gone"])
    expect(goneLoaderCalls).toBe(0)
    expect(catchAllLoaderCalls).toBe(0)
    await flush()
    expect(container.textContent).toBe("404")
    expect(actionCalls).toBe(4)
    router.dispose()
  })

  it("treats non-helper return values as actionData, including path-shaped objects", async () => {
    let loaderCalls = 0
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/data",
          action: () => ({ path: "/should-not-navigate", extra: 1 }),
          loader: () => `data-${++loaderCalls}`,
          component: () => document.createTextNode("data"),
        },
        { path: "/should-not-navigate", component: () => document.createTextNode("wrong") },
      ],
    })
    await router.ready
    const result = await router.submit("/data")
    expect(result.status).toBe("committed")
    expect(router.location.get().path).toBe("/data")
    expect(result.actionData).toEqual({ path: "/should-not-navigate", extra: 1 })
    expect(router.actionData.get()).toEqual({ path: "/should-not-navigate", extra: 1 })
    expect(loaderCalls).toBe(1)
    expect(router.loaderData.get()).toEqual(["data-1"])
    router.dispose()
  })
})

describe("navigation / submitting state", () => {
  it("tracks loading for initial and programmatic loader pipelines", async () => {
    const initialGate = Promise.withResolvers<string>()
    const initialRouter = createRouter({
      history: createMemoryHistory("/slow"),
      routes: [
        {
          path: "/slow",
          loader: () => initialGate.promise,
          component: () => document.createTextNode("s"),
        },
      ],
    })
    expect(initialRouter.navigation.get()).toBe("loading")
    initialGate.resolve("init")
    await initialRouter.ready
    expect(initialRouter.navigation.get()).toBe("idle")
    initialRouter.dispose()

    const navGate = Promise.withResolvers<string>()
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/slow",
          loader: () => navGate.promise,
          component: () => document.createTextNode("s"),
        },
      ],
    })
    await router.ready
    expect(router.navigation.get()).toBe("idle")
    const going = router.navigate("/slow")
    expect(router.navigation.get()).toBe("loading")
    await flush()
    expect(router.navigation.get()).toBe("loading")
    expect(router.location.get().path).toBe("/")
    navGate.resolve("later")
    await going
    expect(router.navigation.get()).toBe("idle")
    expect(router.location.get().path).toBe("/slow")
    router.dispose()
  })

  it("exposes submitting while the action and the rerun loader are pending", async () => {
    const actionGate = Promise.withResolvers<{ ok: number }>()
    const loaderGate = Promise.withResolvers<string>()
    const hooks: { submit?: ReturnType<typeof useSubmit> } = {}
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        {
          path: "/",
          component: () => {
            const nav = useNavigation()
            return <p>{computed(() => nav())}</p>
          },
        },
        {
          path: "/form",
          action: () => actionGate.promise,
          loader: () => loaderGate.promise,
          component: () => {
            const nav = useNavigation()
            hooks.submit = useSubmit()
            return <p>{computed(() => `form:${nav()}`)}</p>
          },
        },
      ],
    })
    const container = mount(router)
    await router.ready
    const states: string[] = []
    const stop = effect(() => {
      states.push(router.navigation.get())
    })
    const submitPromise = router.submit("/form", { formData: { a: "1" } })
    expect(router.navigation.get()).toBe("submitting")
    await flush()
    expect(container.textContent).toBe("submitting")
    expect(states).toContain("submitting")
    actionGate.resolve({ ok: 1 })
    await flush()
    // The rerun loader is still pending: the submission stays submitting and
    // the previous page remains visible.
    expect(router.navigation.get()).toBe("submitting")
    expect(router.location.get().path).toBe("/")
    loaderGate.resolve("loaded")
    const result = await submitPromise
    expect(result.status).toBe("committed")
    expect(result.actionData).toEqual({ ok: 1 })
    expect(router.navigation.get()).toBe("idle")
    await flush()
    expect(container.textContent).toBe("form:idle")
    expect(states).toContain("idle")
    const second = await hooks.submit!("/form", { formData: { a: "2" } })
    expect(second.status).toBe("committed")
    expect(router.navigation.get()).toBe("idle")
    stop()
    router.dispose()
  })
})

describe("route errors / errorComponent", () => {
  it("records action errors, renders errorComponent, and resets on retry", async () => {
    let loaderRuns = 0
    let componentRuns = 0
    const captured: { ctx?: RouteErrorContext; reset?: () => Promise<void> } = {}
    const [outcome, reported] = await captureErrors(async () => {
      const router = createRouter({
        history: createMemoryHistory("/"),
        routes: [
          { path: "/", component: () => document.createTextNode("home") },
          {
            path: "/boom",
            action: () => {
              throw new Error("bad action")
            },
            loader: () => {
              loaderRuns++
              return "load-ok"
            },
            component: () => {
              componentRuns++
              return document.createTextNode("boom page")
            },
            errorComponent: ctx => {
              captured.ctx = ctx
              captured.reset = ctx.reset
              return <p>{computed(() => `ERR:${(ctx.error() as Error | null)?.message ?? ""}`)}</p>
            },
          },
        ],
      })
      const container = mount(router)
      await router.ready
      const submitResult = await router.submit("/boom", { formData: { x: "1" } })
      await flush()
      return { router, container, submitResult }
    })
    const { router, container, submitResult } = outcome
    const error = router.actionError.get()
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe("bad action")
    expect(submitResult.status).toBe("committed")
    expect(submitResult.actionError).toBe(error)
    expect(submitResult.actionData).toBeUndefined()
    expect(router.errors.get()[0]).toBe(error)
    expect(loaderRuns).toBe(1)
    expect(componentRuns).toBe(0)
    expect(reported.map(e => (e as Error).message)).toContain("bad action")
    expect(container.textContent).toBe("ERR:bad action")
    expect(captured.ctx?.route.path).toBe("/boom")
    expect(typeof captured.ctx?.reset).toBe("function")
    await captured.reset!()
    await flush()
    expect(router.errors.get()).toEqual([null])
    expect(router.actionError.get()).toBeNull()
    expect(loaderRuns).toBe(2)
    expect(componentRuns).toBe(1)
    expect(container.textContent).toBe("boom page")
    router.dispose()
  })

  it("keeps component rendering on action errors without errorComponent and exposes useActionError", async () => {
    const [outcome, reported] = await captureErrors(async () => {
      const router = createRouter({
        history: createMemoryHistory("/"),
        routes: [
          { path: "/", component: () => document.createTextNode("home") },
          {
            path: "/boom2",
            action: () => {
              throw new Error("err2")
            },
            loader: () => "l2",
            component: () => {
              const actionError = useActionError<Error>()
              const actionData = useActionData()
              return (
                <p>
                  {computed(
                    () => `E:${actionError()?.message ?? "none"}:${String(actionData() ?? "none")}`,
                  )}
                </p>
              )
            },
          },
        ],
      })
      const container = mount(router)
      await router.ready
      await router.submit("/boom2")
      await flush()
      return { router, container }
    })
    const { router, container } = outcome
    expect(container.textContent).toBe("E:err2:none")
    expect(router.errors.get()[0]).toBeInstanceOf(Error)
    expect(reported.map(e => (e as Error).message)).toContain("err2")
    await router.navigate("/")
    await flush()
    expect(router.actionError.get()).toBeNull()
    expect(router.errors.get()).toEqual([null])
    expect(container.textContent).toBe("home")
    router.dispose()
  })

  it("records loader errors, renders errorComponent with context, and reset retries the loader", async () => {
    let loaderCalls = 0
    let componentRuns = 0
    const captured: { ctx?: RouteErrorContext; reset?: () => Promise<void> } = {}
    const reported: unknown[] = []
    const prevReport = globalThis.reportError
    globalThis.reportError = (e: unknown) => reported.push(e)
    let cleanup: (() => void) | null = null
    try {
      const router = createRouter({
        history: createMemoryHistory("/"),
        routes: [
          { path: "/", component: () => document.createTextNode("home") },
          {
            path: "/flaky/:id",
            loader: ({ params }) => {
              loaderCalls++
              if (loaderCalls === 1) throw new Error("load failed")
              return `ok-${params.id}`
            },
            component: () => {
              componentRuns++
              const data = useLoaderData<string>()
              return <span>{computed(() => `OK:${data() ?? "?"}`)}</span>
            },
            errorComponent: ctx => {
              captured.ctx = ctx
              captured.reset = ctx.reset
              const hookError = useRouteError<Error>()
              return (
                <p>
                  {computed(
                    () =>
                      `ERR:${(ctx.error() as Error | null)?.message ?? ""}|${hookError()?.message ?? ""}`,
                  )}
                </p>
              )
            },
          },
          {
            path: "/plain-err",
            loader: () => {
              throw new Error("plain fail")
            },
            component: () => document.createTextNode("plain component"),
          },
        ],
      })
      const container = mount(router)
      cleanup = () => router.dispose()
      await router.ready
      await router.navigate("/flaky/42?x=1")
      await flush()
      const error = router.errors.get()[0]
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe("load failed")
      expect(reported.map(e => (e as Error).message)).toContain("load failed")
      expect(loaderCalls).toBe(1)
      expect(componentRuns).toBe(0)
      expect(container.textContent).toBe("ERR:load failed|load failed")
      expect(captured.ctx?.route.path).toBe("/flaky/:id")
      expect(captured.ctx?.params.id).toBe("42")
      expect(captured.ctx?.query.x).toBe("1")
      expect(captured.ctx?.location.path).toBe("/flaky/42")
      expect(router.location.get().fullPath).toBe("/flaky/42?x=1")
      await captured.reset!()
      await flush()
      expect(loaderCalls).toBe(2)
      expect(componentRuns).toBe(1)
      expect(router.errors.get()).toEqual([null])
      expect(router.loaderData.get()).toEqual(["ok-42"])
      expect(container.textContent).toBe("OK:ok-42")
      // A route without errorComponent keeps the legacy behavior: error recorded,
      // location committed, route component still rendered.
      await router.navigate("/plain-err")
      await flush()
      expect(router.errors.get()[0]).toBeInstanceOf(Error)
      expect(router.location.get().path).toBe("/plain-err")
      expect(container.textContent).toBe("plain component")
      expect(reported.map(e => (e as Error).message)).toContain("plain fail")
    } finally {
      globalThis.reportError = prevReport
      cleanup?.()
    }
  })
})

describe("router.invalidate", () => {
  it("reruns loaders without rebuilding components, preserving location/state and skipping afterEach", async () => {
    let loaderCalls = 0
    let componentRuns = 0
    let afterCalls = 0
    const secondGate = Promise.withResolvers<string>()
    const router = createRouter({
      history: createMemoryHistory("/"),
      afterEach: () => {
        afterCalls++
      },
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/data/:id",
          loader: ({ params }) => {
            loaderCalls++
            if (loaderCalls === 2) return secondGate.promise
            return `v${loaderCalls}:${params.id}`
          },
          component: () => {
            componentRuns++
            const data = useLoaderData<string>()
            return <span>{computed(() => `data:${data() ?? "?"}`)}</span>
          },
        },
      ],
    })
    const container = mount(router)
    await router.ready
    await router.navigate("/data/9", { state: { keep: true } })
    await flush()
    expect(container.textContent).toBe("data:v1:9")
    expect(componentRuns).toBe(1)
    expect(afterCalls).toBe(1)
    const before = router.location.get()
    const revalidating = router.invalidate()
    await flush()
    expect(router.navigation.get()).toBe("loading")
    expect(router.location.get().fullPath).toBe("/data/9")
    expect(router.location.get().state).toEqual({ keep: true })
    expect(container.textContent).toBe("data:v1:9")
    secondGate.resolve("v2:9")
    await revalidating
    expect(router.navigation.get()).toBe("idle")
    await flush()
    expect(loaderCalls).toBe(2)
    expect(componentRuns).toBe(1)
    expect(router.loaderData.get()).toEqual(["v2:9"])
    expect(container.textContent).toBe("data:v2:9")
    expect(afterCalls).toBe(1)
    expect(router.location.get().fullPath).toBe("/data/9")
    expect(router.location.get().state).toEqual({ keep: true })
    expect(router.location.get().key).toBe(before.key)
    router.dispose()
  })
})

describe("router.prefetch", () => {
  it("reuses cached loader data once per fullPath and invalidate clears the cache", async () => {
    let loaderCalls = 0
    let componentRuns = 0
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/p",
          loader: ({ query }) => {
            loaderCalls++
            return `p-${String(query.x ?? "none")}-${loaderCalls}`
          },
          component: () => {
            componentRuns++
            const data = useLoaderData<string>()
            return <span>{computed(() => data() ?? "")}</span>
          },
        },
      ],
    })
    const container = mount(router)
    await router.ready
    await router.prefetch("/p?x=1")
    expect(loaderCalls).toBe(1)
    // Cache key includes the full path: a different query does not reuse it.
    await router.navigate("/p?x=2")
    expect(loaderCalls).toBe(2)
    expect(router.loaderData.get()).toEqual(["p-2-2"])
    // Navigating to the prefetched fullPath reuses the cached phase (once).
    await router.navigate("/p?x=1")
    expect(loaderCalls).toBe(2)
    expect(router.loaderData.get()).toEqual(["p-1-1"])
    await flush()
    expect(container.textContent).toBe("p-1-1")
    expect(componentRuns).toBe(1)
    // The entry was consumed by that navigation; a later visit reruns loaders.
    await router.navigate("/")
    await router.navigate("/p?x=1")
    expect(loaderCalls).toBe(3)
    expect(router.loaderData.get()).toEqual(["p-1-3"])
    // invalidate() clears remaining prefetch cache entries.
    await router.navigate("/")
    await router.prefetch("/p?x=1")
    expect(loaderCalls).toBe(4)
    await router.invalidate()
    await router.navigate("/p?x=1")
    expect(loaderCalls).toBe(5)
    expect(router.loaderData.get()).toEqual(["p-1-5"])
    router.dispose()
  })

  it("deduplicates concurrent prefetch calls and lets a pending navigation await them", async () => {
    const gate = Promise.withResolvers<string>()
    let loaderCalls = 0
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/slow",
          loader: () => {
            loaderCalls++
            return gate.promise
          },
          component: () => document.createTextNode("slow"),
        },
      ],
    })
    await router.ready
    const p1 = router.prefetch("/slow")
    const p2 = router.prefetch("/slow")
    await flush()
    expect(loaderCalls).toBe(1)
    const nav = router.navigate("/slow")
    await flush()
    expect(loaderCalls).toBe(1)
    gate.resolve("slow-data")
    await Promise.all([p1, p2, nav])
    expect(loaderCalls).toBe(1)
    expect(router.location.get().path).toBe("/slow")
    expect(router.loaderData.get()).toEqual(["slow-data"])
    router.dispose()
  })

  it("reports prefetch failures without rejecting and discards the cache", async () => {
    let loaderCalls = 0
    const [outcome, reported] = await captureErrors(async reported => {
      const router = createRouter({
        history: createMemoryHistory("/"),
        routes: [
          { path: "/", component: () => document.createTextNode("home") },
          {
            path: "/fail",
            loader: () => {
              loaderCalls++
              throw new Error("prefetch fail")
            },
            component: () => document.createTextNode("fail"),
          },
        ],
      })
      await router.ready
      await expect(router.prefetch("/fail")).resolves.toBeUndefined()
      expect(loaderCalls).toBe(1)
      expect(reported.map(e => (e as Error).message)).toContain("prefetch fail")
      await router.navigate("/fail")
      expect(loaderCalls).toBe(2)
      return router
    })
    const router = outcome
    expect(router.location.get().path).toBe("/fail")
    expect(router.errors.get()[0]).toBeInstanceOf(Error)
    expect(
      reported.filter(e => (e as Error).message === "prefetch fail").length,
    ).toBeGreaterThanOrEqual(2)
    router.dispose()
  })
})

describe("concurrent navigation cancellation", () => {
  it("superseding a submitting pipeline with a navigation aborts the action and commits the newer route", async () => {
    const actionGate = Promise.withResolvers<{ late: boolean }>()
    const seen: { signal?: AbortSignal } = {}
    let loaderCalls = 0
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/slow-action",
          action: ({ signal }) => {
            seen.signal = signal
            return actionGate.promise
          },
          loader: () => {
            loaderCalls++
            return "slow-data"
          },
          component: () => document.createTextNode("slow"),
        },
        {
          path: "/fast",
          loader: () => {
            loaderCalls++
            return "fast-data"
          },
          component: () => document.createTextNode("fast"),
        },
      ],
    })
    await router.ready
    const submitPromise = router.submit("/slow-action", { formData: { a: "1" } })
    await flush()
    expect(router.navigation.get()).toBe("submitting")
    expect(seen.signal).toBeDefined()
    await router.navigate("/fast")
    expect(router.location.get().path).toBe("/fast")
    expect(seen.signal!.aborted).toBe(true)
    actionGate.resolve({ late: true })
    const result = await submitPromise
    expect(result.status).toBe("stale")
    expect(router.location.get().path).toBe("/fast")
    expect(router.loaderData.get()).toEqual(["fast-data"])
    expect(router.actionData.get()).toBeUndefined()
    expect(router.navigation.get()).toBe("idle")
    expect(loaderCalls).toBe(1)
    router.dispose()
  })
})

describe("hash auto-scroll", () => {
  it("scrolls to the hash target when no scrollBehavior is configured", async () => {
    let scrollCalls = 0
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/page",
          component: () => {
            const section = document.createElement("section")
            section.id = "section"
            section.scrollIntoView = (() => {
              scrollCalls++
            }) as unknown as typeof section.scrollIntoView
            return section
          },
        },
      ],
    })
    const container = mount(router)
    document.body.appendChild(container)
    try {
      await router.ready
      await router.navigate("/page#section")
      await waitFor(() => scrollCalls > 0)
      expect(scrollCalls).toBeGreaterThan(0)
    } finally {
      router.dispose()
      container.remove()
    }
  })
})

describe("SSR error/action states", () => {
  it("renders errorComponent for a loader error under renderToFragment", async () => {
    const [router, reported] = await captureErrors(async () => {
      const r = createRouter({
        history: createMemoryHistory("/err"),
        routes: [
          {
            path: "/err",
            loader: () => {
              throw new Error("ssr load fail")
            },
            component: () => <p>route</p>,
            errorComponent: ctx => (
              <p>{`SSR-ERR:${(ctx.error() as Error | null)?.message ?? ""}`}</p>
            ),
          },
        ],
      })
      await r.ready
      return r
    })
    expect(reported.map(e => (e as Error).message)).toContain("ssr load fail")
    setSSRRuntime(ssrRuntime)
    try {
      const html = await renderToFragment(() => <Outlet router={router} />)
      expect(html).toBe("<p>SSR-ERR:ssr load fail</p>")
    } finally {
      setSSRRuntime(null)
      router.dispose()
    }
  })

  it("runs action submissions on the server and renders actionData via useActionData", async () => {
    const seen: { url?: string; body?: string } = {}
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => <p>home</p> },
        {
          path: "/login",
          action: async ({ request }) => {
            seen.url = request.url
            const fd = await request.formData()
            seen.body = String(fd.get("user") ?? "")
            return { user: seen.body }
          },
          component: () => {
            const actionData = useActionData<{ user: string }>()
            return <p>{`login:${String(actionData()?.user ?? "")}`}</p>
          },
        },
      ],
    })
    await router.ready
    const result = await router.submit("/login", { formData: { user: "ada" } })
    expect(result.status).toBe("committed")
    expect(result.actionData).toEqual({ user: "ada" })
    expect(router.location.get().path).toBe("/login")
    expect(seen.url).toBe("http://localhost/login")
    expect(seen.body).toBe("ada")
    setSSRRuntime(ssrRuntime)
    try {
      const html = await renderToFragment(() => <Outlet router={router} />)
      expect(html).toBe("<p>login:ada</p>")
    } finally {
      setSSRRuntime(null)
      router.dispose()
    }
  })

  it("is a no-op for hash auto-scroll without a window", async () => {
    const originalWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = undefined
    try {
      const router = createRouter({
        history: createMemoryHistory("/page#section"),
        routes: [{ path: "/page", component: () => <p>page</p> }],
      })
      await router.ready
      expect(router.location.get().hash).toBe("section")
      router.dispose()
    } finally {
      ;(globalThis as { window?: unknown }).window = originalWindow
    }
  })

  it("renders the catch-all and 404 status for a loader notFound on the server", async () => {
    const router = createRouter({
      history: createMemoryHistory("/missing"),
      routes: [
        { path: "/", component: () => <p>home</p> },
        {
          path: "/missing",
          loader: () => {
            throw notFound("gone")
          },
          component: () => <p>missing</p>,
        },
        { path: "*", component: () => <p>404 page</p> },
      ],
    })
    const ready = await router.ready
    expect(ready.status).toBe(404)
    expect(ready.notFound).toBe(true)
    setSSRRuntime(ssrRuntime)
    try {
      const html = await renderToFragment(() => <Outlet router={router} />)
      expect(html).toBe("<p>404 page</p>")
    } finally {
      setSSRRuntime(null)
      router.dispose()
    }
  })

  it("serializes and adopts route errors in hydration data", async () => {
    const makeRoutes = (calls: { count: number }): RouteRecord[] => [
      {
        path: "/err",
        loader: () => {
          calls.count++
          throw new Error("hydrate err")
        },
        component: () => <p>route</p>,
        errorComponent: ctx => <p>{`HYD:${(ctx.error() as Error | null)?.message ?? ""}`}</p>,
      },
    ]
    const serverCalls = { count: 0 }
    const [server, reported] = await captureErrors(async () => {
      const r = createRouter({
        history: createMemoryHistory("/err"),
        routes: makeRoutes(serverCalls),
      })
      await r.ready
      return r
    })
    expect(reported.length).toBeGreaterThan(0)
    const serialized = serializeRouterData(server)
    expect(serialized.errors).toEqual([
      { index: 0, error: { name: "Error", message: "hydrate err" } },
    ])
    const clientCalls = { count: 0 }
    const client = createRouter({
      history: createMemoryHistory("/err"),
      routes: makeRoutes(clientCalls),
      hydrationData: serialized,
    })
    await client.ready
    expect(clientCalls.count).toBe(0)
    expect(client.errors.get()[0]).toEqual({ name: "Error", message: "hydrate err" })
    setSSRRuntime(ssrRuntime)
    try {
      const html = await renderToFragment(() => <Outlet router={client} />)
      expect(html).toBe("<p>HYD:hydrate err</p>")
    } finally {
      setSSRRuntime(null)
      server.dispose()
      client.dispose()
    }
  })
})
