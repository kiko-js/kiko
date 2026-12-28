import "./setup"
import { describe, it, expect, beforeEach } from "bun:test"
import { createRouter } from "../src/router"
import { Router, Outlet } from "../src/components"
import {
  setActiveRouter,
  tryUseRouter,
  useLocation,
  useParams,
  useQuery,
  useRoute,
  useRouter,
  useIsActive,
  useMatch,
  useNavigate,
  type ReactiveSnapshot,
} from "../src/hooks"
import { withFrame } from "../src/context"
import { navigateFrom } from "../src/utils"
import { cleanupWatchers } from "@kikojs/dom/jsx-runtime"
import type {
  RouteLocation,
  RouteParams,
  RouteQuery,
  RouteRecord,
  Router as RouterInstance,
} from "../src/types"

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

const routes: RouteRecord[] = [
  { path: "/", component: () => document.createTextNode("home") },
  { path: "/about", component: () => document.createTextNode("about") },
  { path: "/users/:id", component: () => document.createTextNode("user") },
  { path: "/search", component: () => document.createTextNode("search") },
]

// hooks 在渲染帧内调用（对应组件在 Router 渲染范围内的创建时刻）
function withRouter<T>(router: RouterInstance, fn: () => T): T {
  return withFrame({ router, depth: 0 }, fn)
}

describe("router hooks", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
    // activeRouter 是模块级信号，跨测试残留会污染一次性绑定
    setActiveRouter(null)
  })

  it("useRouter throws outside Router and returns the scoped router inside", () => {
    expect(() => useRouter()).toThrow(/inside a Router/)

    const router = createRouter({ mode: "path", routes })
    expect(withRouter(router, () => useRouter())).toBe(router)
    expect(withRouter(router, () => tryUseRouter())).toBe(router)

    // Router 渲染范围外捕获不到 router
    expect(tryUseRouter()).toBeNull()
    router.dispose()
  })

  it("useParams/useQuery/useLocation expose live reactive snapshots", async () => {
    window.history.replaceState(null, "", "/users/42?tab=a&tag=x&tag=y#frag")
    const router = createRouter({ mode: "path", routes })

    const params = withRouter(router, () => useParams())
    const query = withRouter(router, () => useQuery())
    const location = withRouter(router, () => useLocation())

    expect(params.get()).toEqual({ id: "42" })
    expect(params.id).toBe("42")
    expect(params()).toEqual({ id: "42" })

    expect(query.get()).toEqual({ tab: "a", tag: ["x", "y"] })
    expect(query.tab).toBe("a")
    expect(query.tag).toEqual(["x", "y"])

    expect(location.get().path).toBe("/users/42")
    expect(location.path).toBe("/users/42")
    expect(location.hash).toBe("frag")
    expect(location.fullPath).toBe("/users/42?tab=a&tag=x&tag=y#frag")

    router.push("/search?q=hi")
    await drainMicrotasks()

    expect(params.get()).toEqual({})
    expect(query.get()).toEqual({ q: "hi" })
    expect(location.get().path).toBe("/search")

    router.dispose()
  })

  it("useRoute returns a live aggregate snapshot", async () => {
    window.history.replaceState(null, "", "/users/7")
    const router = createRouter({ mode: "path", routes })

    const route = withRouter(router, () => useRoute())
    expect(route.route?.path).toBe("/users/:id")
    expect(route.matched.map((m: { route: RouteRecord }) => m.route.path)).toEqual(["/users/:id"])
    expect(route.params).toEqual({ id: "7" })
    expect(route.location.path).toBe("/users/7")

    router.push("/about")
    await drainMicrotasks()

    expect(route.route?.path).toBe("/about")
    expect(route.params).toEqual({})
    expect(route.location.path).toBe("/about")

    router.dispose()
  })

  it("useNavigate (curried) returns a navigate function bound to the router", async () => {
    const router = createRouter({ mode: "path", routes })

    const navigate = navigateFrom(router)
    await navigate("/about")
    expect(router.location.get().path).toBe("/about")

    await navigate("/search", { replace: true, state: { from: "test" } })
    expect(router.location.get().path).toBe("/search")
    expect(router.location.get().state).toEqual({ from: "test" })

    router.dispose()
  })

  it("hooks work inside a route rendered by Router/Outlet", async () => {
    type Captured = {
      params: ReactiveSnapshot<RouteParams>
      query: ReactiveSnapshot<RouteQuery>
      location: ReactiveSnapshot<RouteLocation>
      route: ReturnType<typeof useRoute>
      navigate: ReturnType<typeof useNavigate>
    }
    let captured: Captured | null = null

    const Page = (): Node => {
      const router = useRouter()
      captured = {
        params: useParams(),
        query: useQuery(),
        location: useLocation(),
        route: useRoute(),
        navigate: navigateFrom(router),
      }
      return document.createTextNode("page")
    }

    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/", component: Page },
        { path: "/users/:id", component: Page },
      ],
    })
    const tree = withFrame({ router, depth: 0 }, () => Router({ router, children: Outlet({}) }))
    await drainMicrotasks()

    expect(tree.textContent).toBe("page")
    expect(captured!.params.get()).toEqual({})

    router.push("/users/9?x=1")
    await drainMicrotasks()
    expect(captured!.params.get()).toEqual({ id: "9" })
    expect(captured!.query.get()).toEqual({ x: "1" })

    await captured!.navigate("/")
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/")

    cleanupWatchers(tree)
  })

  it("R13: useIsActive is reactive and segment-aware", async () => {
    window.history.replaceState(null, "", "/users/42")
    const router = createRouter({ mode: "path", routes })

    const active = withRouter(router, () => useIsActive("/users", { exact: true }))
    expect(active.get()).toBe(false)

    // 非 exact：/users 前缀匹配 /users/42
    const loose = withRouter(router, () => useIsActive("/users"))
    expect(loose.get()).toBe(true)

    router.push("/about")
    await drainMicrotasks()
    expect(active.get()).toBe(false)
    expect(loose.get()).toBe(false)

    router.push("/users/7")
    await drainMicrotasks()
    expect(active.get()).toBe(false) // exact 不匹配 /users/7
    expect(loose.get()).toBe(true) // 前缀匹配

    router.dispose()
  })

  it("R13: useMatch is reactive and returns params", async () => {
    window.history.replaceState(null, "", "/users/42")
    const router = createRouter({ mode: "path", routes })

    const match = withRouter(router, () => useMatch("/users/:id"))
    expect(match.get()).toEqual({ id: "42" })

    router.push("/about")
    await drainMicrotasks()
    expect(match.get()).toBeNull()

    router.push("/users/99")
    await drainMicrotasks()
    expect(match.get()).toEqual({ id: "99" })

    router.dispose()
  })

  it("P10: useNavigate hook reads the scoped router", async () => {
    const router = createRouter({ mode: "path", routes })

    const navigate = withRouter(router, () => useNavigate())
    await navigate("/about")
    expect(router.location.get().path).toBe("/about")

    await navigate("/search", { replace: true })
    expect(router.location.get().path).toBe("/search")

    router.dispose()
  })

  it("reactive snapshots are safe for null/primitive values and support object introspection", async () => {
    window.history.replaceState(null, "", "/users/42?tab=a&tag=x&tag=y")
    const router = createRouter({ mode: "path", routes })

    const params = withRouter(router, () => useParams())
    expect(Object.keys(params)).toEqual(["id"])
    const spread: Record<string, unknown> = { ...params }
    expect(spread).toEqual({ id: "42" })
    expect(JSON.stringify(params)).toBe('{"id":"42"}')
    expect("id" in params).toBe(true)
    expect("missing" in params).toBe(false)

    // useMatch miss returns null: reading fields / spreading must not throw.
    const miss = withRouter(router, () => useMatch("/nope/:id"))
    expect(miss.get()).toBeNull()
    expect((miss as Record<string, unknown>).id).toBeUndefined()
    const missSpread: Record<string, unknown> = { ...miss }
    expect(missSpread).toEqual({})
    expect(JSON.stringify(miss)).toBe("null")

    // useIsActive returns a primitive: reading fields is safe too.
    const active = withRouter(router, () => useIsActive("/users"))
    expect(active.get()).toBe(true)
    expect((active as unknown as Record<string, unknown>).foo).toBeUndefined()
    expect("length" in active).toBe(false)

    router.dispose()
  })

  it("separate useMatch calls for the same pattern stay in sync across navigation", async () => {
    window.history.replaceState(null, "", "/users/1")
    const router = createRouter({ mode: "path", routes })
    // Two independently created snapshots must both track the router path —
    // a cached/shared mutable matcher state would make them drift.
    const first = withRouter(router, () => useMatch("/users/:id"))
    const second = withRouter(router, () => useMatch("/users/:id"))
    expect(first.get()).toEqual({ id: "1" })
    expect(second.get()).toEqual({ id: "1" })
    router.push("/users/42")
    await drainMicrotasks()
    expect(first.get()).toEqual({ id: "42" })
    expect(second.get()).toEqual({ id: "42" })
    router.push("/about")
    await drainMicrotasks()
    expect(first.get()).toBeNull()
    expect(second.get()).toBeNull()
    router.dispose()
  })
})
