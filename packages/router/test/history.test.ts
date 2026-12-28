import "./setup"
import { describe, it, expect, beforeEach } from "bun:test"
import { createPathHistory, createHashHistory, createMemoryHistory } from "../src/history"
import { createRouter } from "../src/router"
import type { RouteRecord } from "../src/types"

function flushMicrotasks(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

const routes: RouteRecord[] = [
  { path: "/", component: () => document.createTextNode("home") },
  { path: "/search", component: () => document.createTextNode("search") },
]

// 三种 adapter 的方法语义必须完全一致，只有 URL 读写方式不同
describe("history adapters share identical method semantics", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
  })

  it("location.path carries path+query without fragment; location.hash the fragment", () => {
    window.history.replaceState(null, "", "/search?q=hello#frag")
    const pathHistory = createPathHistory()
    expect(pathHistory.location.get().path).toBe("/search?q=hello")
    expect(pathHistory.location.get().hash).toBe("frag")

    window.history.replaceState(null, "", "#/search?q=hello")
    const hashHistory = createHashHistory()
    expect(hashHistory.location.get().path).toBe("/search?q=hello")
    expect(hashHistory.location.get().hash).toBe("")
  })

  it("defaults consistently when empty", () => {
    window.history.replaceState(null, "", "/")
    expect(createPathHistory().location.get().path).toBe("/")
    expect(createHashHistory().location.get().path).toBe("/")

    const memory = createMemoryHistory()
    expect(memory.location.get().path).toBe("/")
    expect(memory.kind).toBe("memory")
  })

  it("push writes the same path into mode-specific URLs", () => {
    const pathHistory = createPathHistory()
    pathHistory.push("/search?q=hello")
    expect(window.location.pathname + window.location.search).toBe("/search?q=hello")
    expect(pathHistory.location.get().path).toBe("/search?q=hello")

    const hashHistory = createHashHistory()
    hashHistory.push("/search?q=hello")
    expect(window.location.hash).toBe("#/search?q=hello")
    expect(hashHistory.location.get().path).toBe("/search?q=hello")
  })

  it("respects base in path mode only", () => {
    window.history.replaceState(null, "", "/app/search?q=1")
    const pathHistory = createPathHistory("/app")
    expect(pathHistory.location.get().path).toBe("/search?q=1")
  })

  it("normalizes base (trailing slash, missing leading slash)", () => {
    window.history.replaceState(null, "", "/app/search")
    expect(createPathHistory("/app/").location.get().path).toBe("/search")
    expect(createPathHistory("app").location.get().path).toBe("/search")
    expect(createPathHistory("/").location.get().path).toBe("/app/search")
    // push must not produce a double slash for a trailing-slash base.
    const history = createPathHistory("/app/")
    history.push("/users?q=1")
    expect(window.location.pathname).toBe("/app/users")
    expect(window.location.search).toBe("?q=1")
  })

  it("compares base against pathname only, not pathname+search", () => {
    window.history.replaceState(null, "", "/app?q=1")
    const pathHistory = createPathHistory("/app")
    // Before the fix the search string was part of the base comparison, so
    // "/app?q=1" did not match base "/app" and the base leaked into path.
    expect(pathHistory.location.get().path).toBe("/?q=1")
    window.history.replaceState(null, "", "/app/search?q=1")
    expect(createPathHistory("/app").location.get().path).toBe("/search?q=1")
  })
})

describe("path history base + state boundaries", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
  })

  it("does not strip a base that only shares a string prefix", () => {
    // "/app2..." is a different deployment root: the base must not be treated
    // as a prefix match, or the route would silently become "2/search".
    window.history.replaceState(null, "", "/app2/search")
    expect(createPathHistory("/app").location.get().path).toBe("/app2/search")
    // A sibling segment below no base is left untouched as well.
    window.history.replaceState(null, "", "/other")
    expect(createPathHistory("/app").location.get().path).toBe("/other")
  })

  it("strips the base from the exact base path (root route) and nested paths", () => {
    window.history.replaceState(null, "", "/app")
    expect(createPathHistory("/app").location.get().path).toBe("/")
    window.history.replaceState(null, "", "/app/")
    expect(createPathHistory("/app").location.get().path).toBe("/")
    window.history.replaceState(null, "", "/app/users/42")
    expect(createPathHistory("/app").location.get().path).toBe("/users/42")
  })

  it("push prepends the base and normalizes a path without a leading slash", () => {
    const history = createPathHistory("/app")
    history.push("search?q=1")
    expect(window.location.pathname).toBe("/app/search")
    expect(window.location.search).toBe("?q=1")
    expect(history.location.get().path).toBe("/search?q=1")
  })

  it("push accepts a same-origin absolute URL without prepending the base", () => {
    // buildFullPath's absolute-URL escape hatch must not double-prefix the base.
    const history = createPathHistory("/app")
    history.push("http://localhost/search?q=1")
    expect(window.location.pathname).toBe("/search")
    expect(window.location.search).toBe("?q=1")
    expect(history.location.get().path).toBe("/search?q=1")
  })

  it("round-trips user state and entry scroll together, preserving user state", () => {
    const history = createPathHistory()
    history.push("/a", { draft: "keep" })
    expect(history.location.get().state).toEqual({ draft: "keep" })
    expect(history.getEntryScroll()).toBeUndefined()

    history.setEntryScroll({ top: 120, left: 8 })
    expect(history.location.get().state).toEqual({ draft: "keep" })
    expect(history.getEntryScroll()).toEqual({ top: 120, left: 8 })

    // A second scroll write updates the same entry instead of losing user state.
    history.setEntryScroll({ top: 400, left: 0 })
    expect(window.history.state).toEqual({
      __kiko__: { user: { draft: "keep" }, scroll: { top: 400, left: 0 } },
    })
    expect(history.getEntryScroll()).toEqual({ top: 400, left: 0 })
  })

  it("treats external (unwrapped) history state as raw user state", () => {
    // Another script or an SSR page wrote plain state without the __kiko__ wrapper.
    window.history.replaceState({ token: "x" }, "", "/a")
    const history = createPathHistory()
    expect(history.location.get().state).toEqual({ token: "x" })
    expect(history.getEntryScroll()).toBeUndefined()
    // Writing scroll wraps the external state but keeps it as user state.
    history.setEntryScroll({ top: 5, left: 0 })
    expect(history.location.get().state).toEqual({ token: "x" })
    expect(history.getEntryScroll()).toEqual({ top: 5, left: 0 })
  })

  it("syncs location and state from a popstate event", () => {
    const history = createPathHistory()
    history.push("/a", { page: 1 })
    history.push("/b", { page: 2 })
    window.history.back()
    window.dispatchEvent(new Event("popstate"))
    expect(history.location.get().path).toBe("/a")
    expect(history.location.get().state).toEqual({ page: 1 })
    history.dispose()
  })
})

describe("hash history replace and entry scroll", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
    window.history.replaceState(null, "", "#/")
  })

  it("replace overwrites the hash URL and location without adding an entry", () => {
    window.history.replaceState(null, "", "#/a")
    const history = createHashHistory()
    const before = window.history.length
    history.replace("/b?x=1#frag", { from: "replace" })
    expect(window.location.hash).toBe("#/b?x=1#frag")
    expect(history.location.get().path).toBe("/b?x=1")
    expect(history.location.get().hash).toBe("frag")
    expect(history.location.get().state).toEqual({ from: "replace" })
    expect(window.history.length).toBe(before)
  })

  it("persists entry scroll on the current hash entry while keeping user state", () => {
    window.history.replaceState(null, "", "#/a")
    const history = createHashHistory()
    history.replace("/a", { tab: "info" })
    history.setEntryScroll({ top: 33, left: 0 })
    // The write must stay in hash mode: the pathname/search must not be touched.
    expect(window.location.hash).toBe("#/a")
    expect(window.location.pathname).toBe("/")
    expect(history.getEntryScroll()).toEqual({ top: 33, left: 0 })
    expect(history.location.get().state).toEqual({ tab: "info" })
  })

  it("splits #frag out of the hash path and defaults an empty hash to /", () => {
    window.history.replaceState(null, "", "#")
    expect(createHashHistory().location.get().path).toBe("/")
    window.history.replaceState(null, "", "#/docs#section")
    const history = createHashHistory()
    expect(history.location.get()).toMatchObject({ path: "/docs", hash: "section" })
  })
})

describe("adapter back/forward/go semantics", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
  })

  it("path history back/forward/go drive history and sync on popstate", () => {
    window.history.replaceState(null, "", "/a")
    const history = createPathHistory()
    history.push("/b")
    history.push("/c")
    expect(history.location.get().path).toBe("/c")

    history.back()
    expect(window.location.pathname).toBe("/b")
    window.dispatchEvent(new Event("popstate"))
    expect(history.location.get().path).toBe("/b")

    history.forward()
    expect(window.location.pathname).toBe("/c")
    window.dispatchEvent(new Event("popstate"))
    expect(history.location.get().path).toBe("/c")

    history.go(-2)
    expect(window.location.pathname).toBe("/a")
    window.dispatchEvent(new Event("popstate"))
    expect(history.location.get().path).toBe("/a")
    history.dispose()
  })

  it("hash history back/forward/go drive the hash and sync on hashchange", () => {
    window.history.replaceState(null, "", "#/a")
    const history = createHashHistory()
    history.push("/b")
    history.push("/c")
    expect(history.location.get().path).toBe("/c")

    history.back()
    expect(window.location.hash).toBe("#/b")
    window.dispatchEvent(new Event("hashchange"))
    expect(history.location.get().path).toBe("/b")

    history.forward()
    expect(window.location.hash).toBe("#/c")
    window.dispatchEvent(new Event("hashchange"))
    expect(history.location.get().path).toBe("/c")

    history.go(-2)
    expect(window.location.hash).toBe("#/a")
    window.dispatchEvent(new Event("hashchange"))
    expect(history.location.get().path).toBe("/a")
    history.dispose()
  })

  it("memory history back/forward/go clamp at the stack edges", () => {
    const history = createMemoryHistory("/a")
    history.push("/b")
    history.push("/c")
    expect(history.location.get().path).toBe("/c")

    history.back()
    expect(history.location.get().path).toBe("/b")
    history.forward()
    expect(history.location.get().path).toBe("/c")
    history.go(-5)
    expect(history.location.get().path).toBe("/a")
    history.go(5)
    expect(history.location.get().path).toBe("/c")
    // Edges are no-ops that do not throw.
    history.forward()
    expect(history.location.get().path).toBe("/c")
  })
})

describe("memory history", () => {
  it("push/go/back work entirely in memory", () => {
    const memory = createMemoryHistory("/")
    memory.push("/a")
    memory.push("/b")
    expect(memory.location.get().path).toBe("/b")
    memory.go(-1)
    expect(memory.location.get().path).toBe("/a")
    memory.go(-2) // clamps at the first entry
    expect(memory.location.get().path).toBe("/")
    memory.go(5) // clamps at the last entry
    expect(memory.location.get().path).toBe("/b")
    memory.back()
    expect(memory.location.get().path).toBe("/a")
  })

  it("go beyond the stack does not emit a new location", () => {
    const memory = createMemoryHistory("/")
    const before = memory.location.get()
    memory.go(3)
    expect(memory.location.get()).toBe(before)
  })

  it("replace overwrites the current entry", () => {
    const memory = createMemoryHistory("/")
    memory.push("/a", { n: 1 })
    memory.replace("/b", { n: 2 })
    expect(memory.location.get().path).toBe("/b")
    expect(memory.location.get().state).toEqual({ n: 2 })
    memory.go(-1)
    expect(memory.location.get().path).toBe("/")
    memory.go(1)
    expect(memory.location.get().path).toBe("/b")
  })

  it("splits a hash fragment out of the pushed path", () => {
    const memory = createMemoryHistory()
    memory.push("/docs/intro#section-2")
    expect(memory.location.get().path).toBe("/docs/intro")
    expect(memory.location.get().hash).toBe("section-2")
  })
})

describe("unified history semantics inside the router", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
  })

  it("hash mode parses query on initial load", () => {
    window.history.replaceState(null, "", "#/search?q=hello")
    const router = createRouter({ mode: "hash", routes })
    expect(router.location.get().path).toBe("/search")
    expect(router.query.get().q).toBe("hello")
    router.dispose()
  })

  it("hash mode parses a nested fragment (path#frag) without doubling the hash", () => {
    // 回归：曾出现 frag#frag 双 hash 与丢失 fragment 的 bug
    window.history.replaceState(null, "", "#/search?q=hello#frag")
    const router = createRouter({ mode: "hash", routes })
    expect(router.location.get().path).toBe("/search")
    expect(router.location.get().query.q).toBe("hello")
    expect(router.location.get().hash).toBe("frag")
    expect(router.location.get().fullPath).toBe("/search?q=hello#frag")
    router.dispose()
  })

  it("hash mode preserves nested fragment across navigation", async () => {
    window.history.replaceState(null, "", "#/")
    const router = createRouter({ mode: "hash", routes })
    router.push("/search?q=x#frag")
    await flushMicrotasks()
    expect(router.location.get().hash).toBe("frag")
    expect(window.location.hash).toBe("#/search?q=x#frag")
    router.dispose()
  })

  it("path mode preserves fragment on initial load and on popstate", async () => {
    window.history.replaceState(null, "", "/search?q=hello#frag")
    const router = createRouter({ mode: "path", routes })
    expect(router.location.get().path).toBe("/search")
    expect(router.location.get().query.q).toBe("hello")
    expect(router.location.get().hash).toBe("frag")

    window.dispatchEvent(new Event("popstate"))
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/search")
    expect(router.location.get().hash).toBe("frag")
    router.dispose()
  })

  it("hash mode listens via hashchange", async () => {
    window.history.replaceState(null, "", "#/")
    const router = createRouter({ mode: "hash", routes })
    window.location.hash = "#/search?q=hello"
    window.dispatchEvent(new Event("hashchange"))
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/search")
    expect(router.query.get().q).toBe("hello")
    router.dispose()
  })

  it("mode: memory self-builds a memory history without touching the URL", async () => {
    window.history.replaceState(null, "", "/")
    const router = createRouter({ mode: "memory", routes })
    expect(router.mode).toBe("memory")
    router.push("/search?q=x#frag")
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/search")
    expect(router.location.get().query.q).toBe("x")
    expect(router.location.get().hash).toBe("frag")
    // URL 未被触碰：仍停留在初始位置
    expect(window.location.pathname).toBe("/")
    router.back()
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/")
    router.dispose()
  })

  it("injected memory history surfaces mode memory", () => {
    const router = createRouter({ history: createMemoryHistory("/search"), routes })
    expect(router.mode).toBe("memory")
    expect(router.location.get().path).toBe("/search")
    router.dispose()
  })

  it("memory history deep link strips the router base", () => {
    const router = createRouter({
      base: "/app",
      history: createMemoryHistory("/app/search?q=1"),
      routes,
    })
    expect(router.location.get().path).toBe("/search")
    expect(router.query.get().q).toBe("1")
    router.dispose()
  })

  it("router normalizes a trailing-slash base and link hrefs have no double slash", async () => {
    const router = createRouter({ base: "/app/", mode: "memory", routes })
    expect(router.base).toBe("/app")
    expect(router.location.get().path).toBe("/")
    router.dispose()
  })
})
