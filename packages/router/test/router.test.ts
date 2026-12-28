import "./setup"
import { describe, it, expect, beforeEach } from "bun:test"
import { effect } from "@kikojs/signal"
import { createRouter } from "../src/router"
import { createMemoryHistory } from "../src/history"
import type { RouteRecord } from "../src/types"

function flushMicrotasks(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

function drainMicrotasks(max = 20): Promise<void> {
  const queue: Promise<void>[] = []
  for (let i = 0; i < max; i++) {
    queue.push(flushMicrotasks())
  }
  return Promise.all(queue).then(() => undefined)
}

/** Poll microtask ticks until `check` holds — navigation pipelines have
 * variable depth (guard → commit → guard), a fixed drain under-counts. */
async function waitFor(check: () => boolean, maxTicks = 200): Promise<void> {
  for (let i = 0; i < maxTicks && !check(); i++) {
    await flushMicrotasks()
  }
}

function createRoutes(): RouteRecord[] {
  return [
    { path: "/", component: () => document.createTextNode("home") },
    { path: "/about", component: () => document.createTextNode("about") },
    {
      path: "/users/:id",
      component: () => document.createTextNode("user"),
      children: [{ path: "profile", component: () => document.createTextNode("profile") }],
    },
    { path: "/search", component: () => document.createTextNode("search") },
    { path: "/old", redirect: "/about" },
  ]
}

describe("createRouter path mode", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
  })

  it("initializes with current path", () => {
    window.history.replaceState(null, "", "/about")
    const router = createRouter({ mode: "path", routes: createRoutes() })
    expect(router.location.get().path).toBe("/about")
    router.dispose()
  })

  it("navigates to a path", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    router.push("/about")
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/about")
    expect(window.location.pathname).toBe("/about")
    router.dispose()
  })

  it("replaces current path without adding a history entry", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const before = window.history.length
    router.replace("/about")
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/about")
    // replace must overwrite the current entry instead of pushing a new one.
    expect(window.history.length).toBe(before)
    router.dispose()
  })

  it("parses params", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    router.push("/users/42")
    await flushMicrotasks()
    expect(router.params.get()).toEqual({ id: "42" })
    expect(router.currentRoute.get()?.path).toBe("/users/:id")
    router.dispose()
  })

  it("decodes percent-encoded route params", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    router.push("/users/a%20b%2Fc")
    await flushMicrotasks()
    expect(router.params.get()).toEqual({ id: "a b/c" })
    router.dispose()
  })

  it("parses query", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    router.push("/search?q=hello&tag=a&tag=b")
    await flushMicrotasks()
    expect(router.query.get().q).toBe("hello")
    expect(router.query.get().tag).toEqual(["a", "b"])
    router.dispose()
  })

  it("redirects via route redirect", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    router.push("/old")
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/about")
    router.dispose()
  })

  it("runs global beforeEach guard", async () => {
    const visited: string[] = []
    const router = createRouter({
      mode: "path",
      routes: createRoutes(),
      beforeEach: to => {
        visited.push(to.path)
        return true
      },
    })
    router.push("/about")
    await flushMicrotasks()
    expect(visited).toContain("/about")
    router.dispose()
  })

  it("blocks navigation when guard returns false", async () => {
    const router = createRouter({
      mode: "path",
      routes: createRoutes(),
      beforeEach: to => to.path !== "/about",
    })
    router.push("/about")
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/")
    router.dispose()
  })

  it("redirects when guard returns string", async () => {
    const router = createRouter({
      mode: "path",
      routes: createRoutes(),
      beforeEach: to => (to.path === "/forbidden" ? "/" : true),
    })
    router.push("/forbidden")
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/")
    router.dispose()
  })

  it("runs afterEach hook", async () => {
    const visited: string[] = []
    const router = createRouter({
      mode: "path",
      routes: createRoutes(),
      afterEach: [to => visited.push(to.path)],
    })
    router.push("/about")
    await flushMicrotasks()
    expect(visited).toContain("/about")
    router.dispose()
  })

  it("matches nested routes", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    router.push("/users/99/profile")
    await flushMicrotasks()
    expect(router.params.get()).toEqual({ id: "99" })
    expect(router.matched.get().map(r => r.route.path)).toEqual(["/users/:id", "profile"])
    router.dispose()
  })

  it("matches nested routes under a root / route (regression)", async () => {
    // 根路由 "/" 的 prefixRegex 只消费 "/"：修复前 consumed 被剥成空串，
    // slice(-1) 吃掉剩余路径的首字符，children 永远匹配不上。
    const router = createRouter({
      mode: "path",
      routes: [
        {
          path: "/",
          component: () => document.createTextNode("layout"),
          children: [{ path: "inner", component: () => document.createTextNode("inner") }],
        },
      ],
    })
    router.push("/inner")
    await flushMicrotasks()
    expect(router.matched.get().map(r => r.route.path)).toEqual(["/", "inner"])
    router.dispose()
  })

  it("runs route-level beforeEnter guard and blocks", async () => {
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        { path: "/admin", beforeEnter: () => false, component: () => document.createTextNode("x") },
      ],
    })
    router.push("/admin")
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/")
    router.dispose()
  })

  it("route-level beforeEnter can redirect via string", async () => {
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "/admin",
          beforeEnter: () => "/",
          component: () => document.createTextNode("x"),
        },
      ],
    })
    router.push("/admin")
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/")
    router.dispose()
  })

  it("runs beforeLeave on the old route and can block navigation", async () => {
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/", beforeLeave: () => false, component: () => document.createTextNode("home") },
        { path: "/about", component: () => document.createTextNode("about") },
      ],
    })
    router.push("/about")
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/")
    router.dispose()
  })

  it("beforeLeave receives the navigation target", async () => {
    const targets: string[] = []
    const router = createRouter({
      mode: "path",
      routes: [
        {
          path: "/",
          beforeLeave: to => {
            targets.push(to.path)
            return true
          },
          component: () => document.createTextNode("home"),
        },
        { path: "/about", component: () => document.createTextNode("about") },
      ],
    })
    router.push("/about")
    await flushMicrotasks()
    expect(targets).toEqual(["/about"])
    expect(router.location.get().path).toBe("/about")
    router.dispose()
  })

  it("supports function redirect", async () => {
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/old", redirect: () => "/new", component: () => document.createTextNode("x") },
        { path: "/new", component: () => document.createTextNode("new") },
      ],
    })
    router.push("/old")
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/new")
    router.dispose()
  })

  it("throws after too many redirects instead of looping forever", async () => {
    const reported: unknown[] = []
    const prevReport = globalThis.reportError
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const router = createRouter({
        mode: "path",
        routes: [
          { path: "/a", redirect: "/b", component: () => document.createTextNode("a") },
          { path: "/b", redirect: "/a", component: () => document.createTextNode("b") },
        ],
      })
      router.push("/a")
      for (let i = 0; i < 20; i++) await flushMicrotasks()
      expect(reported.length).toBeGreaterThan(0)
      expect((reported[0] as Error).message).toMatch(/Too many redirects/)
      router.dispose()
    } finally {
      globalThis.reportError = prevReport
    }
  })

  it("passes state through navigate and location", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    router.push("/about", { from: "test" })
    await flushMicrotasks()
    expect(router.location.get().state).toEqual({ from: "test" })
    router.dispose()
  })

  it("runs guards on initial load and redirects before first paint", async () => {
    window.history.replaceState(null, "", "/admin")
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        { path: "/login", component: () => document.createTextNode("login") },
        { path: "/admin", component: () => document.createTextNode("admin") },
      ],
      beforeEach: to => (to.path === "/admin" ? "/login" : true),
    })
    // 深链初始即命中受保护页面：首帧 location 是 /admin，
    // 守卫在微任务中落地重定向（早于浏览器绘制）。
    expect(router.location.get().path).toBe("/admin")
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/login")
    expect(window.location.pathname).toBe("/login")
    router.dispose()
  })

  it("keeps the initial location when guards pass", async () => {
    window.history.replaceState(null, "", "/about")
    const router = createRouter({ mode: "path", routes: createRoutes() })
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/about")
    router.dispose()
  })

  it("applies route-level redirect on initial load", async () => {
    window.history.replaceState(null, "", "/")
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/", redirect: "/home", component: () => document.createTextNode("x") },
        { path: "/home", component: () => document.createTextNode("home") },
      ],
    })
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/home")
    router.dispose()
  })

  it("discards a stale initial-guard redirect once navigation started", async () => {
    window.history.replaceState(null, "", "/admin")
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        { path: "/login", component: () => document.createTextNode("login") },
        { path: "/admin", component: () => document.createTextNode("admin") },
      ],
      beforeEach: async to => {
        await Promise.resolve() // 延迟守卫，制造竞态窗口
        return to.path === "/admin" ? "/login" : true
      },
    })
    // 初始守卫未返回时用户先导航——初始守卫的迟到重定向必须被丢弃
    router.push("/home")
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/home")
    router.dispose()
  })

  it("back/forward/go delegate to history (popstate drives location)", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    router.push("/about")
    await flushMicrotasks()
    router.push("/search")
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/search")
    // happy-dom 的 history.back() 会更新 location 但不派发 popstate；
    // 手动派发模拟浏览器历史导航（与 history.test.ts 同模式）。
    router.back()
    expect(window.location.pathname).toBe("/about")
    window.dispatchEvent(new Event("popstate"))
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/about")
    router.forward()
    expect(window.location.pathname).toBe("/search")
    window.dispatchEvent(new Event("popstate"))
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/search")
    router.go(-1)
    expect(window.location.pathname).toBe("/about")
    window.dispatchEvent(new Event("popstate"))
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/about")
    router.dispose()
  })

  it("navigate accepts a number (history delta)", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    router.push("/about")
    await flushMicrotasks()
    router.navigate(-1)
    expect(window.location.pathname).toBe("/")
    window.dispatchEvent(new Event("popstate"))
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/")
    router.dispose()
  })

  it("dispose stops listening to history", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    router.push("/about")
    await flushMicrotasks()
    router.dispose()
    window.history.pushState(null, "", "/search")
    window.dispatchEvent(new Event("popstate"))
    await flushMicrotasks()
    // dispose 后 popstate 不再更新 location
    expect(router.location.get().path).toBe("/about")
  })

  it("query-only navigation does not recompute matched/params (path signal decoupling)", async () => {
    window.history.replaceState(null, "", "/search?q=1")
    const router = createRouter({ mode: "path", routes: createRoutes() })
    let matchedRuns = 0
    let paramsRuns = 0
    const stopMatched = effect(() => {
      router.matched.get()
      matchedRuns++
    })
    const stopParams = effect(() => {
      router.params.get()
      paramsRuns++
    })
    expect(matchedRuns).toBe(1)
    expect(paramsRuns).toBe(1)

    // query-only：location 变了但 path 没变，matched/params 不应重算
    router.push("/search?q=2")
    await drainMicrotasks()
    expect(matchedRuns).toBe(1)
    expect(paramsRuns).toBe(1)

    // path 真正变化才重算
    router.push("/about")
    await drainMicrotasks()
    expect(matchedRuns).toBe(2)
    expect(paramsRuns).toBe(2)

    stopMatched()
    stopParams()
    router.dispose()
  })
})

describe("guard result validation", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
  })

  it("reports an invalid global beforeEach result", async () => {
    const reported: unknown[] = []
    const prevReport = globalThis.reportError
    globalThis.reportError = (e: unknown) => reported.push(e)
    let router: ReturnType<typeof createRouter> | undefined
    try {
      router = createRouter({
        mode: "path",
        routes: createRoutes(),
        beforeEach: () => ({}) as never,
      })
      router.push("/about")
      await drainMicrotasks()
      expect(reported.length).toBeGreaterThan(0)
      expect((reported[0] as Error).message).toMatch(/Invalid guard result/)
      expect(router.location.get().path).toBe("/")
    } finally {
      globalThis.reportError = prevReport
      router?.dispose()
    }
  })

  it("reports an invalid route-level beforeEnter result", async () => {
    const reported: unknown[] = []
    const prevReport = globalThis.reportError
    globalThis.reportError = (e: unknown) => reported.push(e)
    let router: ReturnType<typeof createRouter> | undefined
    try {
      router = createRouter({
        mode: "path",
        routes: [
          { path: "/", component: () => document.createTextNode("home") },
          {
            path: "/admin",
            beforeEnter: () => ({}) as never,
            component: () => document.createTextNode("admin"),
          },
        ],
      })
      router.push("/admin")
      await drainMicrotasks()
      expect(reported.length).toBeGreaterThan(0)
      expect((reported[0] as Error).message).toMatch(/Invalid guard result/)
      expect(router.location.get().path).toBe("/")
    } finally {
      globalThis.reportError = prevReport
      router?.dispose()
    }
  })
})

describe("popstate guards and hooks", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
  })

  it("runs afterEach on an accepted popstate", async () => {
    const visited: string[] = []
    const router = createRouter({
      mode: "path",
      routes: createRoutes(),
      afterEach: [to => visited.push(to.path)],
    })
    window.history.pushState(null, "", "/about")
    window.dispatchEvent(new Event("popstate"))
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/about")
    expect(visited).toContain("/about")
    router.dispose()
  })

  it("blocks a protected popstate and does not run afterEach", async () => {
    const visited: string[] = []
    const router = createRouter({
      mode: "path",
      routes: createRoutes(),
      beforeEach: to => to.path !== "/about",
      afterEach: [to => visited.push(to.path)],
    })
    window.history.pushState(null, "", "/about")
    window.dispatchEvent(new Event("popstate"))
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/")
    expect(window.location.pathname).toBe("/")
    expect(visited).toEqual([])

    // happy-dom 不会为 history.go(-1) 自动派发 popstate；模拟浏览器的补偿事件。
    window.dispatchEvent(new Event("popstate"))
    await drainMicrotasks()

    // 补偿事件后，下一次真实 popstate 不应被吞掉。
    window.history.pushState(null, "", "/search")
    window.dispatchEvent(new Event("popstate"))
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/search")
    router.dispose()
  })

  it("redirects a protected popstate and runs afterEach with the target", async () => {
    const visited: string[] = []
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        { path: "/login", component: () => document.createTextNode("login") },
        { path: "/admin", component: () => document.createTextNode("admin") },
      ],
      beforeEach: to => (to.path === "/admin" ? "/login" : true),
      afterEach: [to => visited.push(to.path)],
    })
    window.history.pushState(null, "", "/admin")
    window.dispatchEvent(new Event("popstate"))
    await waitFor(() => router.location.get().path === "/login")
    expect(router.location.get().path).toBe("/login")
    expect(window.location.pathname).toBe("/login")
    expect(visited).toContain("/login")
    router.dispose()
  })

  it("reads state from history on popstate", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    // a real history entry carries an arbitrary state object; the popstate
    // handler must read it via history.getState() instead of ignoring it.
    window.history.pushState({ token: "abc" }, "", "/about")
    window.dispatchEvent(new Event("popstate"))
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/about")
    expect(router.location.get().state).toEqual({ token: "abc" })
    router.dispose()
  })
})

describe("navigation dedup (R5 first half)", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
  })

  it("does not push a duplicate history entry for the same fullPath", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    router.push("/about")
    await flushMicrotasks()
    const lenAfterFirst = window.history.length
    // same fullPath, not replace → commit early-returns (no second pushState)
    router.push("/about")
    await flushMicrotasks()
    expect(window.history.length).toBe(lenAfterFirst)
    // a single back therefore returns to the root, not to a duplicated entry
    router.back()
    expect(window.location.pathname).toBe("/")
    window.dispatchEvent(new Event("popstate"))
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/")
    router.dispose()
  })

  it("query-only change still navigates (fullPath differs)", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    router.push("/search?q=one")
    await flushMicrotasks()
    const lenAfterFirst = window.history.length
    router.push("/search?q=two")
    await flushMicrotasks()
    // distinct fullPath → a new history entry is created
    expect(window.history.length).toBe(lenAfterFirst + 1)
    expect(router.query.get().q).toBe("two")
    router.dispose()
  })
})

describe("createRouter hash mode", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "#/")
  })

  it("initializes with current hash", () => {
    window.location.hash = "#/about"
    const router = createRouter({ mode: "hash", routes: createRoutes() })
    expect(router.location.get().path).toBe("/about")
    router.dispose()
  })

  it("navigates via hash", async () => {
    const router = createRouter({ mode: "hash", routes: createRoutes() })
    router.push("/about")
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/about")
    expect(window.location.hash).toBe("#/about")
    router.dispose()
  })
})

describe("partial nested match falls back to catch-all", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
  })

  it("appends the catch-all when a nested level leaves an unmatched remainder", async () => {
    // /users matches (prefix) but no child consumes /unknown — before the fix
    // matches.length > 0 suppressed the catch-all and the deep Outlet
    // silently rendered nothing.
    const router = createRouter({
      mode: "path",
      routes: [
        {
          path: "/users",
          component: () => document.createTextNode("users"),
          children: [{ path: "list", component: () => document.createTextNode("list") }],
        },
        { path: "*", component: () => document.createTextNode("not-found") },
      ],
    })
    router.push("/users/unknown")
    await flushMicrotasks()
    const list = router.matched.get()
    expect(list[list.length - 1]!.route.path).toBe("*")
    router.push("/users/list")
    await flushMicrotasks()
    expect(router.matched.get().some(m => m.route.path === "*")).toBe(false)
    router.dispose()
  })
})

describe("popstate redirect re-runs guards on the target", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
  })

  it("target beforeEnter guard runs when popstate lands on a redirecting route", async () => {
    const guardTargets: string[] = []
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        { path: "/about", component: () => document.createTextNode("about") },
        { path: "/old", redirect: "/secret" },
        {
          path: "/secret",
          component: () => document.createTextNode("secret"),
          beforeEnter: to => {
            guardTargets.push(to.path)
            return "/about"
          },
        },
      ],
    })
    // / → /secret (redirected to /about) → back lands on /old via popstate.
    router.push("/secret")
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/about")
    router.back()
    await waitFor(() => router.location.get().path === "/about")
    // Popstate hit /old → redirect → commit → /secret's beforeEnter must run
    // and bounce to /about again (guard saw the redirect target).
    expect(guardTargets).toContain("/secret")
    expect(router.location.get().path).toBe("/about")
    router.dispose()
  })
})

describe("initial redirect chain", () => {
  it("runs the redirect target's beforeEnter guard and does not enter a blocked target", async () => {
    window.history.replaceState(null, "", "/admin")
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/admin", redirect: "/secret", component: () => document.createTextNode("admin") },
        {
          path: "/secret",
          beforeEnter: () => false,
          component: () => document.createTextNode("secret"),
        },
      ],
    })
    const ready = await router.ready
    expect(ready.path).toBe("/admin")
    expect(router.location.get().path).toBe("/admin")
    // The blocked redirect target must not have replaced the initial entry.
    expect(window.location.pathname).toBe("/admin")
    router.dispose()
  })

  it("follows a chain of redirects and settles ready on the final location", async () => {
    window.history.replaceState(null, "", "/admin")
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/admin", redirect: "/login", component: () => document.createTextNode("admin") },
        { path: "/login", redirect: "/denied", component: () => document.createTextNode("login") },
        { path: "/denied", component: () => document.createTextNode("denied") },
      ],
    })
    const ready = await router.ready
    expect(ready.path).toBe("/denied")
    expect(router.location.get().path).toBe("/denied")
    expect(window.location.pathname).toBe("/denied")
    router.dispose()
  })

  it("applies the redirect target's own redirect guard chain", async () => {
    window.history.replaceState(null, "", "/old")
    const guardCalls: string[] = []
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/old", redirect: "/secret" },
        {
          path: "/secret",
          beforeEnter: to => {
            guardCalls.push(to.path)
            return "/login"
          },
        },
        { path: "/login", component: () => document.createTextNode("login") },
      ],
    })
    const ready = await router.ready
    expect(guardCalls).toEqual(["/secret"])
    expect(ready.path).toBe("/login")
    expect(router.location.get().path).toBe("/login")
    router.dispose()
  })

  it("stops an infinite initial redirect chain with the redirect-depth error", async () => {
    window.history.replaceState(null, "", "/a")
    const reported: unknown[] = []
    const prevReport = globalThis.reportError
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const router = createRouter({
        mode: "path",
        routes: [
          { path: "/a", redirect: "/b" },
          { path: "/b", redirect: "/a" },
        ],
      })
      await router.ready
      expect(reported.length).toBeGreaterThan(0)
      expect((reported[0] as Error).message).toMatch(/Too many redirects/)
      router.dispose()
    } finally {
      globalThis.reportError = prevReport
    }
  })
})

describe("guard ordering", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
  })

  it("runs global beforeEach → beforeLeave (child→parent) → beforeEnter (parent→child)", async () => {
    const order: string[] = []
    const router = createRouter({
      history: createMemoryHistory("/a/child"),
      routes: [
        {
          path: "/a",
          beforeLeave: () => {
            order.push("leave:parent")
            return true
          },
          children: [
            {
              path: "child",
              beforeLeave: () => {
                order.push("leave:child")
                return true
              },
              component: () => document.createTextNode("a-child"),
            },
          ],
        },
        {
          path: "/b",
          beforeEnter: () => {
            order.push("enter:parent")
            return true
          },
          children: [
            {
              path: "child",
              beforeEnter: () => {
                order.push("enter:child")
                return true
              },
              component: () => document.createTextNode("b-child"),
            },
          ],
        },
      ],
      beforeEach: () => {
        order.push("global")
        return true
      },
    })
    await router.ready
    order.length = 0
    await router.navigate("/b/child")
    expect(router.location.get().path).toBe("/b/child")
    expect(order).toEqual(["global", "leave:child", "leave:parent", "enter:parent", "enter:child"])
    router.dispose()
  })

  it("runs beforeLeave before a redirecting target's guards", async () => {
    const order: string[] = []
    const router = createRouter({
      history: createMemoryHistory("/a"),
      routes: [
        {
          path: "/a",
          beforeLeave: () => {
            order.push("leave:a")
            return true
          },
          component: () => document.createTextNode("a"),
        },
        {
          path: "/old",
          redirect: "/new",
        },
        {
          path: "/new",
          beforeEnter: () => {
            order.push("enter:new")
            return true
          },
          component: () => document.createTextNode("new"),
        },
      ],
    })
    await router.ready
    order.length = 0
    await router.navigate("/old")
    expect(router.location.get().path).toBe("/new")
    // The leave guard runs before the redirect is followed; the redirected
    // target then runs its own entry guards.
    expect(order).toEqual(["leave:a", "enter:new"])
    router.dispose()
  })

  it("does not run beforeLeave on the initial navigation", async () => {
    const leaves: string[] = []
    const router = createRouter({
      history: createMemoryHistory("/a"),
      routes: [
        {
          path: "/a",
          beforeLeave: () => {
            leaves.push("/a")
            return true
          },
          component: () => document.createTextNode("a"),
        },
      ],
    })
    await router.ready
    expect(leaves).toEqual([])
    router.dispose()
  })
})

describe("blocked popstate compensation at the first history entry", () => {
  it("does not leak the suppression and still syncs the next external navigation", async () => {
    const history = createMemoryHistory("/blocked")
    const router = createRouter({
      history,
      routes: [
        { path: "/blocked", component: () => document.createTextNode("blocked") },
        { path: "/about", component: () => document.createTextNode("about") },
        { path: "/other", component: () => document.createTextNode("other") },
      ],
      beforeEach: to => to.path !== "/blocked",
    })
    await router.ready
    expect(router.location.get().path).toBe("/blocked")

    // External navigation to /about succeeds.
    history.push("/about")
    await waitFor(() => router.location.get().path === "/about")
    expect(router.location.get().path).toBe("/about")

    // Going back to entry 0 (/blocked) is blocked; history.go(-1) at entry 0
    // produces no event (memory clamps), so a counter-based suppression
    // would leak and swallow the next external navigation.
    history.back()
    await waitFor(() => history.location.get().path === "/blocked")
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/about")

    // The next external push must be processed normally.
    history.push("/other")
    await waitFor(() => router.location.get().path === "/other")
    expect(router.location.get().path).toBe("/other")
    router.dispose()
  })
})

describe("global hook registration details", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
  })

  it("accepts a single afterEach function", async () => {
    const visited: string[] = []
    const router = createRouter({
      mode: "path",
      routes: createRoutes(),
      afterEach: to => visited.push(to.path),
    })
    router.push("/about")
    await flushMicrotasks()
    expect(visited).toEqual(["/about"])
    router.dispose()
  })

  it("iterates a snapshot when a beforeEach removes itself", async () => {
    const calls: string[] = []
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const removeFirst = router.beforeEach(() => {
      calls.push("first")
      removeFirst()
      return true
    })
    router.beforeEach(() => {
      calls.push("second")
      return true
    })
    router.push("/about")
    await flushMicrotasks()
    expect(calls).toEqual(["first", "second"])
    calls.length = 0
    router.push("/search")
    await flushMicrotasks()
    expect(calls).toEqual(["second"])
    router.dispose()
  })

  it("iterates a snapshot when a beforeEach registers another guard", async () => {
    const calls: string[] = []
    const router = createRouter({ mode: "path", routes: createRoutes() })
    let added = false
    router.beforeEach(() => {
      calls.push("first")
      if (!added) {
        added = true
        router.beforeEach(() => {
          calls.push("late")
          return true
        })
      }
      return true
    })
    router.push("/about")
    await flushMicrotasks()
    expect(calls).toEqual(["first"])
    calls.length = 0
    router.push("/search")
    await flushMicrotasks()
    expect(calls).toEqual(["first", "late"])
    router.dispose()
  })

  it("does not mutate the caller's beforeEach/afterEach arrays", async () => {
    const beforeCalls: string[] = []
    const afterCalls: string[] = []
    const before = [
      () => {
        beforeCalls.push("before")
        return true
      },
    ]
    const after = [
      () => {
        afterCalls.push("after")
      },
    ]
    const router = createRouter({
      mode: "path",
      routes: createRoutes(),
      beforeEach: before,
      afterEach: after,
    })
    // Registering/removing router-level hooks must not splice the arrays the
    // caller still owns (they may be shared/reused).
    const stop = router.beforeEach(() => true)
    stop()
    expect(before.length).toBe(1)
    expect(after.length).toBe(1)
    // The original hooks still work after the router-level mutations.
    await router.ready
    beforeCalls.length = 0
    afterCalls.length = 0
    await router.navigate("/about")
    expect(router.location.get().path).toBe("/about")
    expect(beforeCalls).toEqual(["before"])
    expect(afterCalls).toEqual(["after"])
    router.dispose()
    // Leave the shared window history at a known location for following tests.
    window.history.replaceState(null, "", "/")
  })
})

describe("applyScroll error isolation", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
  })

  it("reports a throwing scrollTo and keeps navigating", async () => {
    const reported: unknown[] = []
    const prevReport = globalThis.reportError
    globalThis.reportError = (e: unknown) => reported.push(e)
    const prevScrollTo = window.scrollTo
    window.scrollTo = (() => {
      throw new Error("scroll failed")
    }) as unknown as typeof window.scrollTo
    try {
      const router = createRouter({
        mode: "path",
        routes: createRoutes(),
        scrollBehavior: () => ({ top: 10 }),
      })
      await router.navigate("/about")
      for (let i = 0; i < 10; i++) await flushMicrotasks()
      expect(router.location.get().path).toBe("/about")
      expect(reported.length).toBeGreaterThan(0)
      expect((reported[0] as Error).message).toBe("scroll failed")
      router.dispose()
    } finally {
      globalThis.reportError = prevReport
      window.scrollTo = prevScrollTo
    }
  })
})
