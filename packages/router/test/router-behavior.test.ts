import "./setup"
import { describe, it, expect, beforeEach } from "bun:test"
import { createRouter } from "../src/router"
import { createMemoryHistory } from "../src/history"
import { notFound, redirect, redirectReplace } from "../src/utils"
import { serializeRouterData } from "../src/head"
import type { RouteRecord } from "../src/types"

function flushMicrotasks(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

async function drainMicrotasks(max = 30): Promise<void> {
  for (let i = 0; i < max; i++) await flushMicrotasks()
}

async function waitFor(check: () => boolean, maxTicks = 300): Promise<void> {
  for (let i = 0; i < maxTicks && !check(); i++) await flushMicrotasks()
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

function baseRoutes(): RouteRecord[] {
  return [
    { path: "/", component: () => document.createTextNode("home") },
    { path: "/a", component: () => document.createTextNode("a") },
    { path: "/b", component: () => document.createTextNode("b") },
  ]
}

describe("query parsing edge cases", () => {
  it("collects three or more repeated keys into one array", async () => {
    // First duplicate promotes to an array; later duplicates append to it.
    const router = createRouter({
      history: createMemoryHistory("/search?tag=a&tag=b&tag=c&q=1"),
      routes: [{ path: "/search", component: () => document.createTextNode("s") }],
    })
    await router.ready
    expect(router.query.get()).toEqual({ tag: ["a", "b", "c"], q: "1" })
    router.dispose()
  })

  it("decodes + / percent-encoded query keys and values; empty values become empty strings", async () => {
    const router = createRouter({
      history: createMemoryHistory("/search?q=a+b&name=%E7%94%A8%E6%88%B7&empty="),
      routes: [{ path: "/search", component: () => document.createTextNode("s") }],
    })
    await router.ready
    expect(router.query.get()).toEqual({ q: "a b", name: "用户", empty: "" })
    router.dispose()
  })
})

describe("loader control-flow results (returned, not thrown)", () => {
  it("loader returning a redirect descriptor redirects before commit", async () => {
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/old",
          loader: () => redirect("/new", { from: "loader" }),
          component: () => document.createTextNode("old"),
        },
        {
          path: "/new",
          loader: () => "new-data",
          component: () => document.createTextNode("new"),
        },
      ],
    })
    await router.ready
    await router.navigate("/old")
    expect(router.location.get().path).toBe("/new")
    expect(router.location.get().state).toEqual({ from: "loader" })
    expect(router.loaderData.get()).toEqual(["new-data"])
    router.dispose()
  })

  it("loader returning a notFound descriptor renders the catch-all 404", async () => {
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/users/:id",
          loader: () => notFound("user gone"),
          component: () => document.createTextNode("user"),
        },
        {
          path: "*",
          loader: ({ location }) => `not-found:${location.path}`,
          component: () => document.createTextNode("404"),
        },
      ],
    })
    await router.ready
    await router.navigate("/users/1")
    expect(router.status.get()).toBe(404)
    expect(router.notFound.get()).toBe(true)
    expect(router.currentRoute.get()?.path).toBe("*")
    // The notFound(data) payload becomes the catch-all's loader slot; the
    // catch-all's own loader is not run for a notFound-forced display chain.
    expect(router.loaderData.get()).toEqual(["user gone"])
    router.dispose()
  })

  it("loader returning a redirect descriptor with extra keys is data, not control flow", async () => {
    // A plain object that happens to have a `path` field is user data; only
    // helper descriptors or exact {path, replace?, state?} shapes redirect.
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/data",
          loader: () => ({ path: "/should-not-navigate", extra: 1 }),
          component: () => document.createTextNode("data"),
        },
        { path: "/should-not-navigate", component: () => document.createTextNode("wrong") },
      ],
    })
    await router.ready
    await router.navigate("/data")
    expect(router.location.get().path).toBe("/data")
    expect(router.loaderData.get()).toEqual([{ path: "/should-not-navigate", extra: 1 }])
    router.dispose()
  })

  it("loader returning an exact redirect-shaped object without the helper still redirects", async () => {
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/old",
          loader: () => ({ path: "/new", replace: true }),
          component: () => document.createTextNode("old"),
        },
        { path: "/new", component: () => document.createTextNode("new") },
      ],
    })
    await router.ready
    await router.navigate("/old")
    expect(router.location.get().path).toBe("/new")
    router.dispose()
  })
})

describe("loader control-flow via async resolve/reject", () => {
  it("async loader resolving to a redirect descriptor redirects", async () => {
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/old",
          loader: () => Promise.resolve(redirect("/new")),
          component: () => document.createTextNode("old"),
        },
        {
          path: "/new",
          loader: async () => "fresh",
          component: () => document.createTextNode("new"),
        },
      ],
    })
    await router.ready
    await router.navigate("/old")
    expect(router.location.get().path).toBe("/new")
    expect(router.loaderData.get()).toEqual(["fresh"])
    router.dispose()
  })

  it("async loader resolving to a notFound descriptor renders the 404 chain", async () => {
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/users/:id",
          loader: async () => notFound("missing"),
          component: () => document.createTextNode("user"),
        },
        { path: "*", component: () => document.createTextNode("404") },
      ],
    })
    await router.ready
    await router.navigate("/users/1")
    expect(router.status.get()).toBe(404)
    expect(router.matched.get().map(m => m.route.path)).toEqual(["*"])
    expect(router.loaderData.get()).toEqual(["missing"])
    router.dispose()
  })

  it("async loader rejecting with a redirect helper redirects", async () => {
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/old",
          loader: () => Promise.reject(redirectReplace("/new")),
          component: () => document.createTextNode("old"),
        },
        {
          path: "/new",
          loader: async () => "new",
          component: () => document.createTextNode("new"),
        },
      ],
    })
    await router.ready
    await router.navigate("/old")
    expect(router.location.get().path).toBe("/new")
    expect(router.loaderData.get()).toEqual(["new"])
    router.dispose()
  })

  it("async loader rejecting with notFound() renders the 404 chain", async () => {
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        {
          path: "/x",
          loader: () => Promise.reject(notFound("gone")),
          component: () => document.createTextNode("x"),
        },
        { path: "*", component: () => document.createTextNode("404") },
      ],
    })
    await router.ready
    expect(router.status.get()).toBe(404)
    expect(router.notFound.get()).toBe(true)
    expect(router.currentRoute.get()?.path).toBe("*")
    router.dispose()
  })
})

describe("loader errors", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
  })

  it("sync loader throw reports the error and commits with undefined data", async () => {
    const [router, reported] = await captureErrors(async () => {
      const r = createRouter({
        history: createMemoryHistory("/"),
        routes: [
          { path: "/", component: () => document.createTextNode("home") },
          {
            path: "/boom",
            loader: () => {
              throw new Error("sync loader failure")
            },
            component: () => document.createTextNode("boom"),
          },
        ],
      })
      await r.ready
      await r.navigate("/boom")
      return r
    })
    // The navigation still lands so the route component can render its own
    // error handling; the loader error is surfaced through reportError.
    expect(router.location.get().path).toBe("/boom")
    expect(router.loaderData.get()).toEqual([undefined])
    expect(reported.map(e => (e as Error).message)).toContain("sync loader failure")
    router.dispose()
  })

  it("async loader rejection reports the error and still commits", async () => {
    const [router, reported] = await captureErrors(async () => {
      const r = createRouter({
        history: createMemoryHistory("/"),
        routes: [
          { path: "/", component: () => document.createTextNode("home") },
          {
            path: "/reject",
            loader: () => Promise.reject(new Error("async loader failure")),
            component: () => document.createTextNode("reject"),
          },
        ],
      })
      await r.ready
      await r.navigate("/reject")
      return r
    })
    expect(router.location.get().path).toBe("/reject")
    expect(router.loaderData.get()).toEqual([undefined])
    expect(reported.map(e => (e as Error).message)).toContain("async loader failure")
    router.dispose()
  })

  it("a loader rejected after its signal aborted does not spam reportError", async () => {
    const { promise: rejected, reject } = Promise.withResolvers<string>()
    let sawAbort = false
    const [router, reported] = await captureErrors(async () => {
      const r = createRouter({
        history: createMemoryHistory("/"),
        routes: [
          { path: "/", component: () => document.createTextNode("home") },
          {
            path: "/slow",
            loader: ({ signal }) => {
              signal.addEventListener("abort", () => {
                sawAbort = true
              })
              return rejected
            },
            component: () => document.createTextNode("slow"),
          },
          {
            path: "/fast",
            loader: () => "fast-data",
            component: () => document.createTextNode("fast"),
          },
        ],
      })
      await r.ready
      const slowNav = r.navigate("/slow")
      // Let the guard phase finish and the loader actually start before it is
      // superseded, otherwise the abort listener is never installed in time.
      await drainMicrotasks()
      const fastNav = r.navigate("/fast")
      await fastNav
      reject(new Error("late rejection after abort"))
      await slowNav
      return r
    })
    expect(sawAbort).toBe(true)
    expect(router.location.get().path).toBe("/fast")
    expect(router.loaderData.get()).toEqual(["fast-data"])
    expect(reported).toEqual([])
    router.dispose()
  })

  it("a slow loader resolving after a newer navigation is ignored", async () => {
    let resolveSlow!: (v: string) => void
    const slow = new Promise<string>(r => {
      resolveSlow = r
    })
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        { path: "/slow", loader: () => slow, component: () => document.createTextNode("slow") },
        {
          path: "/fast",
          loader: () => "fast-data",
          component: () => document.createTextNode("fast"),
        },
      ],
    })
    await router.ready
    const slowNav = router.navigate("/slow")
    const fastNav = router.navigate("/fast")
    await fastNav
    resolveSlow("late")
    await slowNav
    expect(router.location.get().path).toBe("/fast")
    expect(router.loaderData.get()).toEqual(["fast-data"])
    router.dispose()
  })
})

describe("stale concurrent guards", () => {
  it("a slow guard resolving after a newer navigation cannot override it", async () => {
    let releaseFirst!: (v: boolean) => void
    const first = new Promise<boolean>(r => {
      releaseFirst = r
    })
    let calls = 0
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: baseRoutes(),
      beforeEach: to => {
        calls++
        if (to.path === "/a") return first
        return true
      },
    })
    await router.ready
    const slowNav = router.navigate("/a")
    await router.navigate("/b")
    expect(router.location.get().path).toBe("/b")
    // The older guard's late "allow" must not re-commit /a over /b.
    releaseFirst(true)
    await slowNav
    expect(router.location.get().path).toBe("/b")
    expect(calls).toBeGreaterThan(0)
    router.dispose()
  })

  it("a stale guard redirect is discarded after a newer navigation commits", async () => {
    let releaseFirst!: (v: string) => void
    const first = new Promise<string>(r => {
      releaseFirst = r
    })
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: baseRoutes(),
      beforeEach: to => (to.path === "/a" ? first : true),
    })
    await router.ready
    const slowNav = router.navigate("/a")
    await router.navigate("/b")
    releaseFirst("/")
    await slowNav
    expect(router.location.get().path).toBe("/b")
    router.dispose()
  })
})

describe("guard redirects and guard result validation", () => {
  it("beforeLeave returning a redirect target navigates there after the leave guard", async () => {
    const order: string[] = []
    const router = createRouter({
      history: createMemoryHistory("/a"),
      routes: [
        {
          path: "/a",
          beforeLeave: () => {
            order.push("leave:a")
            return "/c"
          },
          component: () => document.createTextNode("a"),
        },
        {
          path: "/b",
          beforeEnter: () => {
            order.push("enter:b")
            return true
          },
          component: () => document.createTextNode("b"),
        },
        {
          path: "/c",
          beforeEnter: () => {
            order.push("enter:c")
            return true
          },
          component: () => document.createTextNode("c"),
        },
      ],
    })
    await router.ready
    await router.navigate("/b")
    expect(router.location.get().path).toBe("/c")
    // The target's beforeEnter never runs; the redirect target's guard does.
    expect(order).toEqual(["leave:a", "enter:c"])
    router.dispose()
  })

  it("global guard redirect wins over beforeLeave redirect and still runs beforeLeave", async () => {
    const order: string[] = []
    const router = createRouter({
      history: createMemoryHistory("/a"),
      routes: [
        {
          path: "/a",
          beforeLeave: () => {
            order.push("leave:a")
            return "/leave-target"
          },
          component: () => document.createTextNode("a"),
        },
        { path: "/x", component: () => document.createTextNode("x") },
        { path: "/global-target", component: () => document.createTextNode("g") },
        { path: "/leave-target", component: () => document.createTextNode("l") },
      ],
      beforeEach: to => {
        if (to.path === "/x") {
          order.push("global")
          return "/global-target"
        }
        return true
      },
    })
    await router.ready
    await router.navigate("/x")
    expect(router.location.get().path).toBe("/global-target")
    // Leave guards still run for the requested target; the first redirect wins.
    expect(order).toEqual(["global", "leave:a"])
    router.dispose()
  })

  it("guard returning a redirect descriptor carries state and replace through", async () => {
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: baseRoutes(),
      beforeEach: to => (to.path === "/a" ? { path: "/b", state: { why: "redirect" } } : true),
    })
    await router.ready
    await router.navigate("/a")
    expect(router.location.get().path).toBe("/b")
    expect(router.location.get().state).toEqual({ why: "redirect" })
    router.dispose()
  })

  it("guard returning a descriptor with a non-string path is rejected as invalid", async () => {
    const [router, reported] = await captureErrors(async () => {
      const r = createRouter({
        history: createMemoryHistory("/"),
        routes: baseRoutes(),
        beforeEach: () => ({ path: 123 }) as never,
      })
      await r.ready
      return r
    })
    expect(router.location.get().path).toBe("/")
    expect(reported.length).toBeGreaterThan(0)
    expect(reported[0]).toBeInstanceOf(TypeError)
    expect((reported[0] as Error).message).toMatch(/Invalid guard result/)
    router.dispose()
  })

  it("guard throw rejects navigate() and keeps the current location", async () => {
    const router = createRouter({
      history: createMemoryHistory("/a"),
      routes: baseRoutes(),
      beforeEach: to => {
        if (to.path === "/b") throw new Error("guard exploded")
        return true
      },
    })
    await router.ready
    await expect(router.navigate("/b")).rejects.toThrow("guard exploded")
    expect(router.location.get().path).toBe("/a")
    router.dispose()
  })

  it("guard throw from push() is reported instead of becoming an unhandled rejection", async () => {
    const [router, reported] = await captureErrors(async () => {
      const r = createRouter({
        history: createMemoryHistory("/a"),
        routes: baseRoutes(),
        beforeEach: to => {
          if (to.path === "/b") throw new Error("guard exploded")
          return true
        },
      })
      await r.ready
      r.push("/b")
      await drainMicrotasks()
      return r
    })
    expect(router.location.get().path).toBe("/a")
    expect(reported.map(e => (e as Error).message)).toContain("guard exploded")
    router.dispose()
  })

  it("beforeEnter redirect runs after parent-level guards", async () => {
    const order: string[] = []
    const router = createRouter({
      history: createMemoryHistory("/a"),
      routes: [
        { path: "/a", component: () => document.createTextNode("a") },
        {
          path: "/admin",
          beforeEnter: () => {
            order.push("enter:admin")
            return "/login"
          },
          children: [],
          component: () => document.createTextNode("admin"),
        },
        { path: "/login", component: () => document.createTextNode("login") },
      ],
      beforeEach: () => {
        order.push("global")
        return true
      },
    })
    await router.ready
    order.length = 0
    await router.navigate("/admin")
    expect(router.location.get().path).toBe("/login")
    // The redirect target re-runs the global guard chain (only the leave
    // guards are skipped on redirects).
    expect(order).toEqual(["global", "enter:admin", "global"])
    router.dispose()
  })
})

describe("status codes, unknown routes and malformed paths", () => {
  it("route status overrides the default 200", async () => {
    const router = createRouter({
      history: createMemoryHistory("/forbidden"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/forbidden",
          status: 403,
          component: () => document.createTextNode("forbidden"),
        },
      ],
    })
    await router.ready
    expect(router.status.get()).toBe(403)
    expect(router.notFound.get()).toBe(false)
    router.dispose()
  })

  it("catch-all route default status is 404 but can override (e.g. 410)", async () => {
    const router = createRouter({
      history: createMemoryHistory("/gone"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        { path: "*", status: 410, component: () => document.createTextNode("gone") },
      ],
    })
    await router.ready
    expect(router.status.get()).toBe(410)
    // notFound is specifically derived from status === 404.
    expect(router.notFound.get()).toBe(false)
    router.dispose()
  })

  it("unknown path without a catch-all yields 404, empty match and an empty currentRoute", async () => {
    const router = createRouter({
      history: createMemoryHistory("/does-not-exist"),
      routes: [{ path: "/", component: () => document.createTextNode("home") }],
    })
    await router.ready
    expect(router.status.get()).toBe(404)
    expect(router.notFound.get()).toBe(true)
    expect(router.matched.get()).toEqual([])
    expect(router.currentRoute.get()).toBeNull()
    router.dispose()
  })

  it("malformed percent encoding in a path param falls back to raw text without throwing", async () => {
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/users/:id", component: () => document.createTextNode("user") },
        { path: "/files/*", component: () => document.createTextNode("files") },
      ],
    })
    await router.ready
    await router.navigate("/users/100%")
    expect(router.params.get()).toEqual({ id: "100%" })
    await router.navigate("/files/a%20b")
    expect(router.params.get()).toEqual({ "*": "a b" })
    // Empty segment is not a valid parameter value.
    await router.navigate("/users/")
    expect(router.status.get()).toBe(404)
    router.dispose()
  })

  it("a hash-only navigation works and is not mistaken for a path change", async () => {
    const router = createRouter({
      history: createMemoryHistory("/a#one"),
      routes: baseRoutes(),
    })
    await router.ready
    await router.navigate("/a#two")
    expect(router.location.get().hash).toBe("two")
    expect(router.currentRoute.get()?.path).toBe("/a")
    expect(router.location.get().fullPath).toBe("/a#two")
    router.dispose()
  })
})

describe("afterEach registration and navigation failure reporting", () => {
  it("afterEach returns an unsubscribe that stops future notifications", async () => {
    const seen: string[] = []
    const router = createRouter({ history: createMemoryHistory("/"), routes: baseRoutes() })
    await router.ready
    const stop = router.afterEach(to => seen.push(to.path))
    await router.navigate("/a")
    expect(seen).toEqual(["/a"])
    stop()
    await router.navigate("/b")
    expect(seen).toEqual(["/a"])
    // Removing an already-removed hook is a no-op.
    expect(() => stop()).not.toThrow()
    router.dispose()
  })

  it("beforeEach unsubscribe stops an existing guard from running", async () => {
    const calls: string[] = []
    const router = createRouter({ history: createMemoryHistory("/"), routes: baseRoutes() })
    await router.ready
    const stop = router.beforeEach(to => {
      calls.push(to.path)
      return true
    })
    await router.navigate("/a")
    stop()
    await router.navigate("/b")
    expect(calls).toEqual(["/a"])
    router.dispose()
  })

  it("replace() reports a rejected navigation (redirect loop) instead of throwing", async () => {
    const [router, reported] = await captureErrors(async () => {
      const r = createRouter({
        history: createMemoryHistory("/a"),
        routes: [
          { path: "/a", redirect: "/b" },
          { path: "/b", redirect: "/a" },
        ],
      })
      await r.ready
      r.replace("/a")
      await drainMicrotasks()
      return r
    })
    expect(reported.length).toBeGreaterThan(0)
    expect((reported[0] as Error).message).toMatch(/Too many redirects/)
    router.dispose()
  })
})

describe("head function errors", () => {
  it("a throwing head function is reported but the navigation still commits", async () => {
    const [router, reported] = await captureErrors(async () => {
      const r = createRouter({
        history: createMemoryHistory("/"),
        routes: [
          { path: "/", component: () => document.createTextNode("home") },
          {
            path: "/bad-head",
            head: async () => {
              throw new Error("head boom")
            },
            component: () => document.createTextNode("bad"),
          },
        ],
      })
      await r.ready
      await r.navigate("/bad-head")
      return r
    })
    expect(router.location.get().path).toBe("/bad-head")
    expect(router.head.get()).toBeNull()
    expect(reported.map(e => (e as Error).message)).toContain("head boom")
    router.dispose()
  })

  it("a head function throwing redirect()/notFound() is ignored silently (not reported)", async () => {
    const [router, reported] = await captureErrors(async () => {
      const r = createRouter({
        history: createMemoryHistory("/"),
        routes: [
          { path: "/", component: () => document.createTextNode("home") },
          {
            path: "/head-redirect",
            head: async () => {
              throw redirect("/elsewhere")
            },
            component: () => document.createTextNode("hr"),
          },
          {
            path: "/head-not-found",
            head: async () => {
              throw notFound("x")
            },
            component: () => document.createTextNode("hn"),
          },
          { path: "/elsewhere", component: () => document.createTextNode("e") },
        ],
      })
      await r.ready
      await r.navigate("/head-redirect")
      await r.navigate("/head-not-found")
      return r
    })
    // Control-flow helpers in a head function have no effect (head is data),
    // and must not be reported as errors either.
    expect(router.location.get().path).toBe("/head-not-found")
    expect(reported).toEqual([])
    router.dispose()
  })

  it("merges static parent head with an async child head", async () => {
    const router = createRouter({
      history: createMemoryHistory("/u/1"),
      routes: [
        {
          path: "/",
          head: { title: "Root", meta: [{ name: "app", content: "demo" }] },
          loader: () => "layout",
          component: () => document.createTextNode("layout"),
          children: [
            {
              path: "u/:id",
              loader: ({ params }) => `u-${params.id}`,
              head: async ({ data }) => ({ title: `User ${String(data)}` }),
              component: () => document.createTextNode("u"),
            },
          ],
        },
      ],
    })
    await router.ready
    // Async evaluation must not drop the sibling static head's meta entry.
    expect(router.head.get()).toEqual({
      title: "User u-1",
      meta: [{ name: "app", content: "demo" }],
    })
    router.dispose()
  })

  it("merges async head functions in parent→child order and passes loader data", async () => {
    const router = createRouter({
      history: createMemoryHistory("/users/9"),
      routes: [
        {
          path: "/users",
          head: async () => ({ title: "Users", meta: [{ name: "section", content: "users" }] }),
          component: () => document.createTextNode("layout"),
          children: [
            {
              path: ":id",
              loader: ({ params }) => `user-${params.id}`,
              head: async ({ data, params, query }) => ({
                title: `User ${params.id} ${String(data)}`,
                meta: [
                  { name: "user", content: String(data) },
                  { name: "q", content: String(query.tab) },
                ],
              }),
              component: () => document.createTextNode("user"),
            },
          ],
        },
      ],
    })
    await router.ready
    await router.navigate("/users/9?tab=info")
    expect(router.head.get()).toEqual({
      title: "User 9 user-9",
      meta: [
        { name: "section", content: "users" },
        { name: "user", content: "user-9" },
        { name: "q", content: "info" },
      ],
    })
    router.dispose()
  })
})

describe("loader control-flow races", () => {
  it("a parent loader redirect arriving after a child notFound redirects (not 404)", async () => {
    // Child notFound aborts deeper loaders and starts waiting for the layout
    // prefix; the layout loader then throws redirect. Redirect has priority:
    // the navigation must land on the redirect target with status 200.
    const { promise: parentGate, resolve: releaseParent } = Promise.withResolvers<string>()
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/x",
          loader: () =>
            parentGate.then(() => {
              throw redirect("/dest")
            }),
          component: () => document.createTextNode("x"),
          children: [
            {
              path: "y",
              loader: () => {
                throw notFound("nope")
              },
              component: () => document.createTextNode("y"),
            },
          ],
        },
        { path: "/dest", loader: () => "D", component: () => document.createTextNode("dest") },
        { path: "*", component: () => document.createTextNode("404") },
      ],
    })
    await router.ready
    const nav = router.navigate("/x/y")
    await drainMicrotasks()
    releaseParent("go")
    await nav
    expect(router.location.get().path).toBe("/dest")
    expect(router.status.get()).toBe(200)
    expect(router.loaderData.get()).toEqual(["D"])
    expect(router.matched.get().map(m => m.route.path)).toEqual(["/dest"])
    router.dispose()
  })

  it("a child notFound wins when the parent layout loader resolves normally", async () => {
    const { promise: parentGate, resolve: releaseParent } = Promise.withResolvers<string>()
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/x",
          loader: () => parentGate.then(() => "layout-data"),
          component: () => document.createTextNode("x"),
          children: [
            {
              path: "y",
              loader: () => {
                throw notFound("nope")
              },
              component: () => document.createTextNode("y"),
            },
            {
              path: "*",
              loader: () => "fallback",
              component: () => document.createTextNode("404"),
            },
          ],
        },
      ],
    })
    await router.ready
    const nav = router.navigate("/x/y")
    await drainMicrotasks()
    releaseParent("go")
    await nav
    // The layout loader's data is preserved; the catch-all leaf gets notFound's
    // payload, and the layout prefix stays in the display chain.
    expect(router.status.get()).toBe(404)
    expect(router.notFound.get()).toBe(true)
    expect(router.matched.get().map(m => m.route.path)).toEqual(["/x", "*"])
    expect(router.loaderData.get()).toEqual(["layout-data", "nope"])
    router.dispose()
  })
})

describe("popstate data phase", () => {
  it("runs loaders and head on external history navigation before updating location", async () => {
    const history = createMemoryHistory("/a")
    const after: string[] = []
    const router = createRouter({
      history,
      routes: [
        { path: "/a", component: () => document.createTextNode("a") },
        {
          path: "/b",
          loader: () => "B-data",
          head: ({ data }) => ({ title: `T-${String(data)}` }),
          component: () => document.createTextNode("b"),
        },
      ],
      afterEach: to => after.push(to.path),
    })
    await router.ready
    history.push("/b")
    await waitFor(() => router.location.get().path === "/b")
    expect(router.loaderData.get()).toEqual(["B-data"])
    expect(router.head.get()).toEqual({ title: "T-B-data" })
    expect(after).toEqual(["/b"])
    router.dispose()
  })

  it("redirect from an external loader goes through the commit pipeline", async () => {
    const history = createMemoryHistory("/a")
    const router = createRouter({
      history,
      routes: [
        { path: "/a", component: () => document.createTextNode("a") },
        {
          path: "/old",
          loader: async () => {
            throw redirect("/new")
          },
          component: () => document.createTextNode("old"),
        },
        { path: "/new", loader: () => "N", component: () => document.createTextNode("new") },
      ],
    })
    await router.ready
    history.push("/old")
    await waitFor(() => router.location.get().path === "/new")
    expect(router.loaderData.get()).toEqual(["N"])
    router.dispose()
  })

  it("notFound from an external loader renders the catch-all chain", async () => {
    const history = createMemoryHistory("/a")
    const router = createRouter({
      history,
      routes: [
        { path: "/a", component: () => document.createTextNode("a") },
        {
          path: "/nf",
          loader: () => {
            throw notFound("gone")
          },
          component: () => document.createTextNode("nf"),
        },
        { path: "*", component: () => document.createTextNode("404") },
      ],
    })
    await router.ready
    history.push("/nf")
    await waitFor(() => router.location.get().path === "/nf")
    expect(router.notFound.get()).toBe(true)
    expect(router.status.get()).toBe(404)
    expect(router.currentRoute.get()?.path).toBe("*")
    router.dispose()
  })

  it("a throwing external guard is reported and does not break later navigation", async () => {
    const history = createMemoryHistory("/a")
    const [router, reported] = await captureErrors(async () => {
      const r = createRouter({
        history,
        routes: [
          { path: "/a", component: () => document.createTextNode("a") },
          { path: "/b", component: () => document.createTextNode("b") },
        ],
        beforeEach: to => {
          if (to.path === "/b") throw new Error("popstate guard boom")
          return true
        },
      })
      await r.ready
      history.push("/b")
      await drainMicrotasks()
      return r
    })
    expect(router.location.get().path).toBe("/a")
    expect(reported.map(e => (e as Error).message)).toContain("popstate guard boom")
    router.dispose()
  })

  it("a blocked external navigation rolls back to the previous entry", async () => {
    const history = createMemoryHistory("/a")
    const router = createRouter({
      history,
      routes: [
        { path: "/a", component: () => document.createTextNode("a") },
        { path: "/b", component: () => document.createTextNode("b") },
      ],
      beforeEach: to => to.path !== "/b",
    })
    await router.ready
    history.push("/b")
    await waitFor(() => history.location.get().path === "/a")
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/a")
    router.dispose()
  })
})

describe("dispose during active navigation", () => {
  it("aborts in-flight loaders when the router is disposed", async () => {
    let aborted = false
    const { promise, reject } = Promise.withResolvers<string>()
    const [router, reported] = await captureErrors(() =>
      createRouter({
        history: createMemoryHistory("/a"),
        routes: [
          { path: "/a", component: () => document.createTextNode("a") },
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
        ],
      }),
    )
    await router.ready
    const nav = router.navigate("/slow")
    await drainMicrotasks()
    router.dispose()
    expect(aborted).toBe(true)
    reject(new Error("aborted"))
    await nav
    // An aborted loader rejection is not reported as an error.
    expect(reported).toEqual([])
  })

  // Regression: dispose() must invalidate in-flight navigations (guards /
  // loaders / redirects) even if an aborted promise still settles. Otherwise a
  // late loader resolution commits into a disposed router: location updates,
  // history is written and afterEach fires on a dead router.

  it("a loader resolving after dispose commits nothing (location, history, data, afterEach)", async () => {
    const history = createMemoryHistory("/a")
    const after: string[] = []
    const { promise, resolve } = Promise.withResolvers<string>()
    const router = createRouter({
      history,
      routes: [
        { path: "/a", component: () => document.createTextNode("a") },
        { path: "/slow", loader: () => promise, component: () => document.createTextNode("slow") },
      ],
      afterEach: to => after.push(to.path),
    })
    await router.ready
    const nav = router.navigate("/slow")
    await drainMicrotasks()
    router.dispose()
    resolve("late")
    await nav

    expect(router.location.get().path).toBe("/a")
    expect(history.location.get().path).toBe("/a")
    expect(router.loaderData.get()).toEqual([])
    expect(after).toEqual([])
  })

  it("a loader rejecting after dispose is not reported as an error", async () => {
    const { promise, reject } = Promise.withResolvers<string>()
    const [router, reported] = await captureErrors(() =>
      createRouter({
        history: createMemoryHistory("/a"),
        routes: [
          { path: "/a", component: () => document.createTextNode("a") },
          {
            path: "/slow",
            loader: () => promise,
            component: () => document.createTextNode("slow"),
          },
        ],
      }),
    )
    await router.ready
    const nav = router.navigate("/slow")
    await drainMicrotasks()
    router.dispose()
    reject(new Error("late rejection after dispose"))
    await nav
    // The rejection belongs to a cancelled pipeline and must stay silent.
    expect(reported).toEqual([])
    expect(router.location.get().path).toBe("/a")
  })

  it("dispose during a guard await discards both an allow and a redirect result", async () => {
    // Allow case: guard settles true after dispose → the navigation must not
    // commit (no history write, no afterEach).
    const allowHistory = createMemoryHistory("/a")
    const allowAfter: string[] = []
    const allowGate = Promise.withResolvers<boolean>()
    const allowRouter = createRouter({
      history: allowHistory,
      routes: [
        { path: "/a", component: () => document.createTextNode("a") },
        { path: "/b", component: () => document.createTextNode("b") },
      ],
      beforeEach: to => (to.path === "/b" ? allowGate.promise : true),
      afterEach: to => allowAfter.push(to.path),
    })
    await allowRouter.ready
    const allowNav = allowRouter.navigate("/b")
    await drainMicrotasks()
    allowRouter.dispose()
    allowGate.resolve(true)
    await allowNav
    expect(allowRouter.location.get().path).toBe("/a")
    expect(allowHistory.location.get().path).toBe("/a")
    expect(allowAfter).toEqual([])

    // Redirect case: guard settles a redirect target after dispose → must not
    // follow the redirect or touch history.
    const redirectHistory = createMemoryHistory("/a")
    const redirectAfter: string[] = []
    const redirectGate = Promise.withResolvers<string>()
    const redirectRouter = createRouter({
      history: redirectHistory,
      routes: [
        { path: "/a", component: () => document.createTextNode("a") },
        { path: "/b", component: () => document.createTextNode("b") },
        { path: "/c", component: () => document.createTextNode("c") },
      ],
      beforeEach: to => (to.path === "/b" ? redirectGate.promise : true),
      afterEach: to => redirectAfter.push(to.path),
    })
    await redirectRouter.ready
    const redirectNav = redirectRouter.navigate("/b")
    await drainMicrotasks()
    redirectRouter.dispose()
    redirectGate.resolve("/c")
    await redirectNav
    expect(redirectRouter.location.get().path).toBe("/a")
    expect(redirectHistory.location.get().path).toBe("/a")
    expect(redirectAfter).toEqual([])
  })

  it("a loader redirect arriving after dispose does not navigate", async () => {
    const history = createMemoryHistory("/a")
    const after: string[] = []
    const { promise, resolve } = Promise.withResolvers<unknown>()
    const router = createRouter({
      history,
      routes: [
        { path: "/a", component: () => document.createTextNode("a") },
        { path: "/old", loader: () => promise, component: () => document.createTextNode("old") },
        { path: "/new", component: () => document.createTextNode("new") },
      ],
      afterEach: to => after.push(to.path),
    })
    await router.ready
    const nav = router.navigate("/old")
    await drainMicrotasks()
    router.dispose()
    resolve({ path: "/new" })
    await nav
    expect(router.location.get().path).toBe("/a")
    expect(history.location.get().path).toBe("/a")
    expect(after).toEqual([])
  })

  it("path-mode dispose during a loader leaves the browser URL untouched", async () => {
    window.history.replaceState(null, "", "/a")
    const after: string[] = []
    const { promise, resolve } = Promise.withResolvers<string>()
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/a", component: () => document.createTextNode("a") },
        { path: "/slow", loader: () => promise, component: () => document.createTextNode("slow") },
      ],
      afterEach: to => after.push(to.path),
    })
    await router.ready
    const nav = router.navigate("/slow")
    await drainMicrotasks()
    router.dispose()
    resolve("late")
    await nav
    // No history.pushState / replaceState may have run for the dead navigation.
    expect(window.location.pathname).toBe("/a")
    expect(router.location.get().path).toBe("/a")
    expect(after).toEqual([])
  })

  it("dispose during the initial loader still resolves ready with the current location", async () => {
    // ready must settle (not hang) when the router is disposed mid-initial-pipe;
    // the disposed pipeline must not adopt the late loader result.
    const { promise, resolve } = Promise.withResolvers<string>()
    const router = createRouter({
      history: createMemoryHistory("/slow"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/slow",
          loader: () => promise,
          head: { title: "Slow" },
          component: () => document.createTextNode("slow"),
        },
      ],
    })
    await drainMicrotasks()
    router.dispose()
    resolve("late")
    const ready = await router.ready
    // ready still resolves with the (uncommitted) initial location, and the
    // disposed pipeline did not write the late loader result anywhere.
    expect(ready.path).toBe("/slow")
    expect(ready.status).toBe(200)
    expect(router.loaderData.get()).toEqual([])
  })

  // Regression: a disposed router is inert. In-flight pipelines were already
  // invalidated by dispose()'s sequence bump; these tests cover *new*
  // navigations started after dispose (fresh sequence ids), which must not
  // write history, move the URL, update location, or fire afterEach.

  it("navigate/push/replace started after dispose are all no-ops (memory history)", async () => {
    const history = createMemoryHistory("/a")
    const writes: string[] = []
    const rawPush = history.push.bind(history)
    const rawReplace = history.replace.bind(history)
    history.push = (path, state) => {
      writes.push(`push:${path}`)
      rawPush(path, state)
    }
    history.replace = (path, state) => {
      writes.push(`replace:${path}`)
      rawReplace(path, state)
    }
    const after: string[] = []
    const router = createRouter({
      history,
      routes: [
        { path: "/a", component: () => document.createTextNode("a") },
        { path: "/b", component: () => document.createTextNode("b") },
      ],
      afterEach: to => after.push(to.path),
    })
    await router.ready
    router.dispose()

    await router.navigate("/b")
    router.push("/b")
    router.replace("/b")
    await drainMicrotasks()

    // No history adapter calls at all (not just "same final path").
    expect(writes).toEqual([])
    expect(history.location.get().path).toBe("/a")
    expect(router.location.get().path).toBe("/a")
    expect(after).toEqual([])
  })

  it("push/replace after dispose leave a path-mode browser URL untouched", async () => {
    window.history.replaceState(null, "", "/a")
    const after: string[] = []
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/a", component: () => document.createTextNode("a") },
        { path: "/b", component: () => document.createTextNode("b") },
      ],
      afterEach: to => after.push(to.path),
    })
    await router.ready
    router.dispose()

    await router.navigate("/b")
    router.push("/b")
    router.replace("/b")
    await drainMicrotasks()

    // The real browser history must not be written by a dead router.
    expect(window.location.pathname).toBe("/a")
    expect(window.location.search).toBe("")
    expect(router.location.get().path).toBe("/a")
    expect(after).toEqual([])
  })

  it("numeric navigate/go/back/forward after dispose do not touch history", async () => {
    const history = createMemoryHistory("/a")
    history.push("/b")
    const goDeltas: number[] = []
    const rawGo = history.go.bind(history)
    history.go = delta => {
      goDeltas.push(delta)
      rawGo(delta)
    }
    const router = createRouter({
      history,
      routes: [
        { path: "/a", component: () => document.createTextNode("a") },
        { path: "/b", component: () => document.createTextNode("b") },
      ],
    })
    await router.ready
    expect(history.location.get().path).toBe("/b")
    router.dispose()

    await router.navigate(-1)
    router.go(1)
    router.back()
    router.forward()
    await drainMicrotasks()

    // The numeric APIs short-circuit before history.go is called.
    expect(goDeltas).toEqual([])
    expect(history.location.get().path).toBe("/b")
    expect(router.location.get().path).toBe("/b")
  })

  it("a redirect-target navigation started after dispose does not follow the redirect", async () => {
    const history = createMemoryHistory("/a")
    const after: string[] = []
    const router = createRouter({
      history,
      routes: [
        { path: "/a", component: () => document.createTextNode("a") },
        { path: "/old", redirect: "/new" },
        { path: "/new", component: () => document.createTextNode("new") },
      ],
      afterEach: to => after.push(to.path),
    })
    await router.ready
    router.dispose()

    await router.navigate("/old")
    router.push("/old")
    await drainMicrotasks()

    expect(router.location.get().path).toBe("/a")
    expect(history.location.get().path).toBe("/a")
    expect(after).toEqual([])
  })

  it("ready stays resolved after dispose and dispose is idempotent", async () => {
    const history = createMemoryHistory("/a")
    const router = createRouter({
      history,
      routes: [{ path: "/a", component: () => document.createTextNode("a") }],
    })
    const ready = await router.ready
    expect(ready.path).toBe("/a")
    expect(ready.status).toBe(200)
    router.dispose()
    // Disposing again must not throw or change anything.
    expect(() => router.dispose()).not.toThrow()
    const afterDispose = await router.ready
    expect(afterDispose.path).toBe("/a")
    expect(afterDispose.status).toBe(200)
    // A post-dispose navigation still leaves the resolved ready snapshot alone.
    await router.navigate("/a")
    expect((await router.ready).path).toBe("/a")
  })
})

describe("hydration-data adoption edge cases", () => {
  it("ignores malformed hydration JSON and re-runs the loader", async () => {
    let calls = 0
    const router = createRouter({
      history: createMemoryHistory("/u/1"),
      routes: [
        {
          path: "/u/:id",
          loader: () => {
            calls++
            return "fresh"
          },
          component: () => document.createTextNode("u"),
        },
      ],
      hydrationData: "{not valid json",
    })
    await router.ready
    expect(calls).toBe(1)
    expect(router.loaderData.get()).toEqual(["fresh"])
    router.dispose()

    const wrongVersion = createRouter({
      history: createMemoryHistory("/u/1"),
      routes: [
        {
          path: "/u/:id",
          loader: () => {
            calls++
            return "fresh"
          },
          component: () => document.createTextNode("u"),
        },
      ],
      hydrationData: { v: 2 } as never,
    })
    await wrongVersion.ready
    expect(calls).toBe(2)
    expect(wrongVersion.loaderData.get()).toEqual(["fresh"])
    wrongVersion.dispose()
  })

  it("rejects hydration data whose matched chain does not match the route table", async () => {
    let calls = 0
    const router = createRouter({
      history: createMemoryHistory("/u/1"),
      routes: [
        {
          path: "/u/:id",
          loader: () => {
            calls++
            return "fresh"
          },
          component: () => document.createTextNode("u"),
        },
      ],
      hydrationData: {
        v: 1,
        location: "/u/1",
        matched: [{ path: "/u/:id", params: { id: "different" } }],
        data: [{ index: 0, value: "stale" }],
        status: 200,
      },
    })
    await router.ready
    expect(calls).toBe(1)
    expect(router.loaderData.get()).toEqual(["fresh"])
    router.dispose()
  })

  it("adopts a notFound loader result without a catch-all (natural chain + fixed 404)", async () => {
    const serverRoutes: RouteRecord[] = [
      { path: "/", component: () => document.createTextNode("home") },
      {
        path: "/x",
        loader: () => {
          throw notFound("gone")
        },
        component: () => document.createTextNode("x"),
      },
    ]
    const server = createRouter({ history: createMemoryHistory("/x"), routes: serverRoutes })
    await server.ready
    const data = serializeRouterData(server)
    expect(data.notFound).toBe(true)
    server.dispose()

    let calls = 0
    const client = createRouter({
      history: createMemoryHistory("/x"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/x",
          loader: () => {
            calls++
            return "client"
          },
          component: () => document.createTextNode("x"),
        },
      ],
      hydrationData: data,
    })
    const ready = await client.ready
    expect(calls).toBe(0)
    expect(ready.status).toBe(404)
    expect(client.notFound.get()).toBe(true)
    // The natural chain is kept; only the fixed 404 status marks it as notFound.
    expect(client.matched.get().map(m => m.route.path)).toEqual(["/x"])
    client.dispose()
  })

  it("adopts a notFound fallback chain that replaced the leaf with a nested catch-all", async () => {
    const makeRoutes = (count: number[]): RouteRecord[] => [
      { path: "/", component: () => document.createTextNode("home") },
      {
        path: "/users",
        loader: () => {
          count[0]!++
          return "layout"
        },
        component: () => document.createTextNode("layout"),
        children: [
          {
            path: ":id",
            loader: () => {
              count[0]!++
              return "user"
            },
            component: () => document.createTextNode("user"),
          },
          {
            path: "*",
            loader: () => {
              count[0]!++
              return "fallback"
            },
            component: () => document.createTextNode("404"),
          },
        ],
      },
    ]
    const serverCount = [0]
    const server = createRouter({
      history: createMemoryHistory("/users/7"),
      routes: makeRoutes(serverCount),
    })
    await server.ready
    // Force a loader-thrown notFound via a dedicated table so the serialized
    // chain contains the nested catch-all display chain.
    const notFoundRoutes: RouteRecord[] = [
      {
        path: "/users",
        loader: () => "layout",
        component: () => document.createTextNode("layout"),
        children: [
          {
            path: ":id",
            loader: () => {
              throw notFound("user gone")
            },
            component: () => document.createTextNode("user"),
          },
          {
            path: "*",
            loader: () => "fallback",
            component: () => document.createTextNode("404"),
          },
        ],
      },
    ]
    const server2 = createRouter({
      history: createMemoryHistory("/users/7"),
      routes: notFoundRoutes,
    })
    await server2.ready
    const data = serializeRouterData(server2)
    expect(data.matched.map(m => m.path)).toEqual(["/users", "*"])
    expect(data.notFound).toBe(true)
    server.dispose()
    server2.dispose()

    const clientCount = [0]
    const client = createRouter({
      history: createMemoryHistory("/users/7"),
      routes: notFoundRoutes.map(route => ({
        ...route,
        loader: route.loader
          ? () => {
              clientCount[0]!++
              return "client"
            }
          : undefined,
        children: route.children?.map(child => ({
          ...child,
          loader: child.loader
            ? () => {
                clientCount[0]!++
                return "client"
              }
            : undefined,
        })),
      })),
      hydrationData: data,
    })
    const ready = await client.ready
    expect(clientCount[0]).toBe(0)
    expect(ready.status).toBe(404)
    expect(client.notFound.get()).toBe(true)
    expect(client.matched.get().map(m => m.route.path)).toEqual(["/users", "*"])
    expect(client.loaderData.get()).toEqual(["layout", "user gone"])
    client.dispose()
  })
})
