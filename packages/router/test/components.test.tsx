/** @jsxImportSource @kikojs/dom */
import "./setup"
import { describe, it, expect, beforeEach } from "bun:test"
import { jsx, render, realize } from "@kikojs/dom"
import { computed, createSignal } from "@kikojs/signal"
import { cleanupWatchers } from "@kikojs/dom/jsx-runtime"
import { createRouter } from "../src/router"
import { Router, Link, Outlet, Navigate } from "../src/components"
import { createMemoryHistory } from "../src/history"
import { useLoaderData } from "../src/hooks"
import { setActiveRouter, withFrame } from "../src/context"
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

function createRoutes(): RouteRecord[] {
  return [
    { path: "/", component: () => jsx("div", { children: "home" }) },
    { path: "/about", component: () => jsx("div", { children: "about" }) },
    { path: "/users/:id", component: () => jsx("div", { children: "user" }) },
    { path: "/redirect", redirect: "/about" },
  ]
}

describe("Router components", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
    // activeRouter 是模块级信号，跨测试残留会污染早创建组件的绑定
    setActiveRouter(null)
  })

  it("Router renders children", () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const node = Router({ router, children: jsx("span", { children: "hello" }) })
    expect(node.textContent).toBe("hello")
    router.dispose()
  })

  it("nested Router scopes its frame: outer components keep the outer router", async () => {
    const outer = createRouter({ mode: "path", routes: createRoutes() })
    const inner = createRouter({
      mode: "path",
      routes: [{ path: "/", component: () => jsx("p", { children: "inner" }) }],
    })
    const container = document.createElement("div")
    document.body.appendChild(container)
    // 外层 Link 在外层渲染帧/信号内创建，捕获外层 router；内层 Router
    // 挂载后不得串扰外层组件的响应式绑定。
    const dispose = render(
      <Router router={outer}>
        <Link to="/about" activeClass="on">
          go
        </Link>
        {/* 内层 children 用 thunk：急切 JSX 会先于内层 Router 体执行，
            thunk 延迟到内层渲染帧内求值，子树精确绑定内层 router */}
        <Router router={inner}>{() => <Outlet />}</Router>
      </Router>,
      container,
    )
    await drainMicrotasks()
    expect(container.querySelector("p")?.textContent).toBe("inner")
    outer.push("/about")
    await drainMicrotasks()
    // 旧实现此处 effect 重读全局信号会拿到内层 router，activeClass 不会亮
    expect(container.querySelector("a")?.classList.contains("on")).toBe(true)
    dispose()
    outer.dispose()
    inner.dispose()
    container.remove()
  })

  it("nested Router scopes its frame with LEXICAL children (no thunk needed)", async () => {
    const outer = createRouter({ mode: "path", routes: createRoutes() })
    const inner = createRouter({
      mode: "path",
      routes: [{ path: "/", component: () => jsx("p", { children: "inner" }) }],
    })
    const container = document.createElement("div")
    document.body.appendChild(container)
    // 惰性物化后 children 在内层 Router 体内才执行，词法写法直接成立；
    // thunk children 形态仍兼容（resolveChildren 支持函数）。
    const dispose = render(
      <Router router={outer}>
        <Link to="/about" activeClass="on">
          go
        </Link>
        <Router router={inner}>
          <Outlet />
        </Router>
      </Router>,
      container,
    )
    await drainMicrotasks()
    expect(container.querySelector("p")?.textContent).toBe("inner")
    outer.push("/about")
    await drainMicrotasks()
    expect(container.querySelector("a")?.classList.contains("on")).toBe(true)
    dispose()
    outer.dispose()
    inner.dispose()
    container.remove()
  })

  it("Outlet renders the initial route and passes params to the component", async () => {
    window.history.replaceState(null, "", "/users/42")
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const tree = realize(
      <Router router={router}>
        <Outlet />
      </Router>,
    ) as DocumentFragment
    await drainMicrotasks()
    expect(tree.textContent).toBe("user")
    expect(router.params.get()).toEqual({ id: "42" })
    cleanupWatchers(tree)
  })

  it("Outlet reports a throwing route component with its path (not a silent blank)", () => {
    const reports: unknown[] = []
    const prev = (globalThis as { reportError?: unknown }).reportError
    ;(globalThis as { reportError?: unknown }).reportError = (err: unknown) => {
      reports.push(err)
    }
    try {
      window.history.replaceState(null, "", "/boom")
      const router = createRouter({
        mode: "path",
        routes: [
          {
            path: "/boom",
            component: () => {
              throw new Error("page bug")
            },
          },
        ],
      })
      const tree = realize(
        <Router router={router}>
          <Outlet />
        </Router>,
      ) as DocumentFragment
      // 渲染失败占位空文本、不抛到调用方，但必须上报带路由 path 的错误。
      expect(tree.textContent).toBe("")
      expect(reports.length).toBe(1)
      const err = reports[0] as Error
      expect(String(err.message)).toContain("/boom")
      expect((err as { cause?: unknown }).cause).toMatchObject({ message: "page bug" })
      cleanupWatchers(tree)
      router.dispose()
    } finally {
      ;(globalThis as { reportError?: unknown }).reportError = prev
    }
  })
  it("Outlet rejects an async route component with a Suspend hint", () => {
    const reports: unknown[] = []
    const prev = (globalThis as { reportError?: unknown }).reportError
    ;(globalThis as { reportError?: unknown }).reportError = (err: unknown) => {
      reports.push(err)
    }
    try {
      window.history.replaceState(null, "", "/slow")
      const router = createRouter({
        mode: "path",
        routes: [
          {
            path: "/slow",
            component: (() =>
              Promise.resolve(
                jsx("div", { children: "slow" }),
              )) as unknown as RouteRecord["component"],
          },
        ],
      })
      const tree = realize(
        <Router router={router}>
          <Outlet />
        </Router>,
      ) as DocumentFragment
      expect(tree.textContent).toBe("")
      expect(reports.length).toBe(1)
      const wrapped = reports[0] as Error
      expect(String(wrapped.message)).toContain("/slow")
      expect(String((wrapped as { cause?: unknown }).cause)).toContain("Suspend")
    } finally {
      ;(globalThis as { reportError?: unknown }).reportError = prev
    }
  })

  it("Outlet renders nothing (does not throw) when no router is available", () => {
    // Router 渲染范围外创建的 Outlet 捕获不到 router：渲染空，不抛错。
    // （该形态只出现在手工构造，JSX 组合下组件总在 Router 帧内创建。）
    const outlet = Outlet({})
    expect(outlet.textContent).toBe("")
    // 手动清理：孤儿实例的 watcher 不 dispose 会在后续测试里滞留
    cleanupWatchers(outlet)
  })

  it("Navigate without a reachable router renders its marker and does not navigate", async () => {
    setActiveRouter(null)
    window.history.replaceState(null, "", "/")
    const marker = Navigate({ to: "/about" })
    // Returns the insertion marker synchronously; no router means no nav crash.
    expect(marker.nodeType).toBe(8)
    expect(marker.textContent).toBe("navigate")
    await drainMicrotasks()
    expect(window.location.pathname).toBe("/")
    cleanupWatchers(marker)
  })

  it("Navigate reports a failed navigation (redirect loop) instead of swallowing or crashing", async () => {
    const reported: unknown[] = []
    const prev = globalThis.reportError
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const router = createRouter({
        mode: "path",
        routes: [
          { path: "/", component: () => jsx("div", { children: "home" }) },
          { path: "/a", redirect: "/b" },
          { path: "/b", redirect: "/a" },
        ],
      })
      const container = document.createElement("div")
      document.body.appendChild(container)
      const dispose = render(
        <Router router={router}>
          <Navigate to="/a" />
        </Router>,
        container,
      )
      // A redirect loop takes several commit rounds; poll until the failure is
      // reported instead of depending on a fixed drain count.
      for (let i = 0; i < 200 && reported.length === 0; i++) await flushMicrotasks()
      expect(reported.length).toBeGreaterThan(0)
      expect((reported[0] as Error).message).toMatch(/Too many redirects/)
      // The failed navigation must not leave the page on the loop target.
      expect(router.location.get().path).toBe("/")
      dispose()
      router.dispose()
      container.remove()
    } finally {
      globalThis.reportError = prev
    }
  })

  it("Link navigates on click", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const dispose = render(
      <Router router={router}>
        <Link to="/about">go</Link>
      </Router>,
      container,
    )
    const link = container.querySelector("a")!
    expect(link.getAttribute("href")).toBe("/about")
    link.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/about")
    dispose()
    router.dispose()
    container.remove()
  })

  it("Link keeps an external URL href verbatim even without a router", () => {
    setActiveRouter(null)
    const link = Link({ to: "https://example.com/x", children: "ext" }) as HTMLAnchorElement
    // External targets must never get a router base prefixed onto them.
    expect(link.getAttribute("href")).toBe("https://example.com/x")
  })

  it("Link toggles activeClass on the current route", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const link = withFrame({ router, depth: 0 }, () =>
      Link({ to: "/about", activeClass: "active", children: "go" }),
    ) as HTMLAnchorElement
    expect(link.classList.contains("active")).toBe(false)
    router.push("/about")
    await drainMicrotasks()
    expect(link.classList.contains("active")).toBe(true)
    router.push("/")
    await drainMicrotasks()
    expect(link.classList.contains("active")).toBe(false)
    router.dispose()
  })

  it("Link activeClass with exact:true only matches the exact path", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    // exact 模式：/users/42 不应激活 to="/users"
    const link = withFrame({ router, depth: 0 }, () =>
      Link({ to: "/users", activeClass: "on", exact: true, children: "u" }),
    ) as HTMLAnchorElement
    router.push("/users/42")
    await drainMicrotasks()
    expect(link.classList.contains("on")).toBe(false)
    router.push("/users")
    await drainMicrotasks()
    expect(link.classList.contains("on")).toBe(true)
    router.dispose()
  })

  it("Link activeClass supports multiple space-separated classes", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const link = withFrame({ router, depth: 0 }, () =>
      Link({ to: "/about", activeClass: "a b", children: "go" }),
    ) as HTMLAnchorElement
    router.push("/about")
    await drainMicrotasks()
    expect(link.classList.contains("a")).toBe(true)
    expect(link.classList.contains("b")).toBe(true)
    router.push("/")
    await drainMicrotasks()
    expect(link.classList.contains("a")).toBe(false)
    expect(link.classList.contains("b")).toBe(false)
    router.dispose()
  })

  it("Link does not intercept modified clicks", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const container = document.createElement("div")
    document.body.appendChild(container)
    let userCalls = 0
    const dispose = render(
      <Router router={router}>
        <Link
          to="/about"
          onClick={() => {
            userCalls++
          }}
        >
          go
        </Link>
      </Router>,
      container,
    )
    const link = container.querySelector("a")!
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 2 }]) {
      const event = new window.MouseEvent("click", { ...init, bubbles: true, cancelable: true })
      link.dispatchEvent(event)
      await flushMicrotasks()
      expect(event.defaultPrevented).toBe(false)
      expect(router.location.get().path).toBe("/")
    }
    // The Link handler (and user onClick first) ran for every dispatch; the
    // modifier/button guard — not a missing handler — is what skipped navigation.
    expect(userCalls).toBe(4)
    dispose()
    router.dispose()
    container.remove()
  })

  it("Link respects a user onClick that prevents default (no router navigation)", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const container = document.createElement("div")
    document.body.appendChild(container)
    let userCalls = 0
    const dispose = render(
      <Router router={router}>
        <Link
          to="/about"
          onClick={(e: MouseEvent) => {
            userCalls++
            e.preventDefault()
          }}
        >
          go
        </Link>
      </Router>,
      container,
    )
    const event = new window.MouseEvent("click", { bubbles: true, cancelable: true })
    container.querySelector("a")!.dispatchEvent(event)
    await flushMicrotasks()
    expect(userCalls).toBe(1)
    expect(event.defaultPrevented).toBe(true)
    expect(router.location.get().path).toBe("/")
    dispose()
    router.dispose()
    container.remove()
  })

  it("Link runs a user onClick first, then navigates when it does not prevent default", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const order: string[] = []
    const dispose = render(
      <Router router={router}>
        <Link
          to="/about"
          onClick={() => {
            order.push("user")
          }}
        >
          go
        </Link>
      </Router>,
      container,
    )
    container
      .querySelector("a")!
      .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
    await flushMicrotasks()
    expect(order).toEqual(["user"])
    expect(router.location.get().path).toBe("/about")
    dispose()
    router.dispose()
    container.remove()
  })

  it("Link navigation failure (throwing guard) is reported, not left as an unhandled rejection", async () => {
    const router = createRouter({
      mode: "path",
      routes: createRoutes(),
      beforeEach: to => {
        if (to.path === "/about") throw new Error("link guard boom")
        return true
      },
    })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const reported: unknown[] = []
    const prev = globalThis.reportError
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const dispose = render(
        <Router router={router}>
          <Link to="/about">go</Link>
        </Router>,
        container,
      )
      container
        .querySelector("a")!
        .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
      await drainMicrotasks()
      expect(reported.map(e => (e as Error).message)).toContain("link guard boom")
      expect(router.location.get().path).toBe("/")
      dispose()
      router.dispose()
    } finally {
      globalThis.reportError = prev
      container.remove()
    }
  })

  it("Link without any router falls back to a native full-page navigation", () => {
    setActiveRouter(null)
    window.history.replaceState(null, "", "/")
    const container = document.createElement("div")
    document.body.appendChild(container)
    // Mount under a real render root so the delegated click handler is active
    // (a detached anchor would only trigger native navigation and hide the
    // handler path entirely).
    let userCalls = 0
    const dispose = render(
      jsx("div", {
        children: Link({
          to: "/about",
          onClick: () => {
            userCalls++
          },
          children: "go",
        }),
      }),
      container,
    )
    const link = container.querySelector("a")!
    expect(link.getAttribute("href")).toBe("/about")
    // No router is reachable: the handler still intercepts the click and falls
    // back to assigning window.location instead of silently swallowing it.
    expect(() =>
      link.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true })),
    ).not.toThrow()
    expect(userCalls).toBe(1)
    expect(window.location.pathname).toBe("/about")
    dispose()
    container.remove()
  })

  it("Link with replace overwrites the current history entry instead of pushing", async () => {
    window.history.replaceState(null, "", "/")
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const dispose = render(
      <Router router={router}>
        <Link to="/about" replace>
          go
        </Link>
      </Router>,
      container,
    )
    const before = window.history.length
    container
      .querySelector("a")!
      .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
    await flushMicrotasks()
    expect(router.location.get().path).toBe("/about")
    // A replace navigation must not grow the session history stack.
    expect(window.history.length).toBe(before)
    dispose()
    router.dispose()
    container.remove()
  })

  // The click handler is delegated to the mount root, so these must be mounted
  // under a real render root: a detached anchor never reaches the handler (the
  // old detached-anchor tests passed vacuously). They also cover the
  // `currentTarget` contract: the dispatcher shadows it to the handler-owning
  // anchor, and Link additionally resolves the anchor from the event target.
  it("Link target=_blank click is not intercepted", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const container = document.createElement("div")
    document.body.appendChild(container)
    let userCalls = 0
    const dispose = render(
      <Router router={router}>
        <Link
          to="/about"
          target="_blank"
          onClick={() => {
            userCalls++
          }}
        >
          go
        </Link>
      </Router>,
      container,
    )
    const event = new window.MouseEvent("click", { bubbles: true, cancelable: true })
    container.querySelector("a")!.dispatchEvent(event)
    await flushMicrotasks()
    expect(event.defaultPrevented).toBe(false)
    expect(userCalls).toBe(1)
    expect(router.location.get().path).toBe("/")
    dispose()
    router.dispose()
    container.remove()
  })

  it("Link to an absolute URL is not intercepted", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const container = document.createElement("div")
    document.body.appendChild(container)
    let userCalls = 0
    const dispose = render(
      <Router router={router}>
        <Link
          to="https://example.com/x"
          onClick={() => {
            userCalls++
          }}
        >
          ext
        </Link>
      </Router>,
      container,
    )
    const link = container.querySelector("a")!
    expect(link.getAttribute("href")).toBe("https://example.com/x")
    const event = new window.MouseEvent("click", { bubbles: true, cancelable: true })
    link.dispatchEvent(event)
    await flushMicrotasks()
    expect(event.defaultPrevented).toBe(false)
    expect(userCalls).toBe(1)
    expect(router.location.get().path).toBe("/")
    dispose()
    router.dispose()
    container.remove()
  })

  it("Link to a protocol-relative URL is not intercepted", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const container = document.createElement("div")
    document.body.appendChild(container)
    let userCalls = 0
    const dispose = render(
      <Router router={router}>
        <Link
          to="//cdn.example.com/x"
          onClick={() => {
            userCalls++
          }}
        >
          cdn
        </Link>
      </Router>,
      container,
    )
    const link = container.querySelector("a")!
    expect(link.getAttribute("href")).toBe("//cdn.example.com/x")
    const event = new window.MouseEvent("click", { bubbles: true, cancelable: true })
    link.dispatchEvent(event)
    await flushMicrotasks()
    expect(event.defaultPrevented).toBe(false)
    expect(userCalls).toBe(1)
    expect(router.location.get().path).toBe("/")
    dispose()
    router.dispose()
    container.remove()
  })

  it("Link with download is not intercepted", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const container = document.createElement("div")
    document.body.appendChild(container)
    let userCalls = 0
    const dispose = render(
      <Router router={router}>
        <Link
          to="/about"
          download="report.html"
          onClick={() => {
            userCalls++
          }}
        >
          dl
        </Link>
      </Router>,
      container,
    )
    const event = new window.MouseEvent("click", { bubbles: true, cancelable: true })
    container.querySelector("a")!.dispatchEvent(event)
    await flushMicrotasks()
    expect(event.defaultPrevented).toBe(false)
    expect(userCalls).toBe(1)
    expect(router.location.get().path).toBe("/")
    dispose()
    router.dispose()
    container.remove()
  })

  it("Link with rel=external is not intercepted", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const container = document.createElement("div")
    document.body.appendChild(container)
    let userCalls = 0
    const dispose = render(
      <Router router={router}>
        <Link
          to="/about"
          rel="external noopener"
          onClick={() => {
            userCalls++
          }}
        >
          ext
        </Link>
      </Router>,
      container,
    )
    const event = new window.MouseEvent("click", { bubbles: true, cancelable: true })
    container.querySelector("a")!.dispatchEvent(event)
    await flushMicrotasks()
    expect(event.defaultPrevented).toBe(false)
    expect(userCalls).toBe(1)
    expect(router.location.get().path).toBe("/")
    dispose()
    router.dispose()
    container.remove()
  })

  it("Link target=_blank passes through when clicking nested markup", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const container = document.createElement("div")
    document.body.appendChild(container)
    let userCalls = 0
    const dispose = render(
      <Router router={router}>
        <Link
          to="/about"
          target="_blank"
          onClick={() => {
            userCalls++
          }}
        >
          <span>go</span>
        </Link>
      </Router>,
      container,
    )
    const event = new window.MouseEvent("click", { bubbles: true, cancelable: true })
    container.querySelector("span")!.dispatchEvent(event)
    await flushMicrotasks()
    expect(event.defaultPrevented).toBe(false)
    expect(userCalls).toBe(1)
    expect(router.location.get().path).toBe("/")
    dispose()
    router.dispose()
    container.remove()
  })

  it("Link navigates when clicking nested markup", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const dispose = render(
      <Router router={router}>
        <Link to="/about">
          <span>go</span>
        </Link>
      </Router>,
      container,
    )
    const event = new window.MouseEvent("click", { bubbles: true, cancelable: true })
    container.querySelector("span")!.dispatchEvent(event)
    await flushMicrotasks()
    expect(event.defaultPrevented).toBe(true)
    expect(router.location.get().path).toBe("/about")
    dispose()
    router.dispose()
    container.remove()
  })

  it("Link with target=_self still intercepts the click", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const dispose = render(
      <Router router={router}>
        <Link to="/about" target="_self">
          go
        </Link>
      </Router>,
      container,
    )
    const link = container.querySelector("a")!
    const event = new window.MouseEvent("click", { bubbles: true, cancelable: true })
    link.dispatchEvent(event)
    await flushMicrotasks()
    expect(event.defaultPrevented).toBe(true)
    expect(router.location.get().path).toBe("/about")
    dispose()
    router.dispose()
    container.remove()
  })

  it("R9: catch-all route renders 404 for unmatched paths", async () => {
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/", component: () => jsx("div", { children: "home" }) },
        { path: "*", component: () => jsx("div", { children: "404" }) },
      ],
    })
    const outlet = withFrame({ router, depth: 0 }, () => Outlet({}))
    await flushMicrotasks()
    expect(router.currentRoute.get()?.path).toBe("/")
    expect(outlet.textContent).toBe("home")

    router.push("/does-not-exist")
    await flushMicrotasks()
    expect(router.currentRoute.get()?.path).toBe("*")
    expect(outlet.textContent).toBe("404")

    cleanupWatchers(outlet)
    router.dispose()
  })

  it("R5½: Outlet memoizes subtree — component not re-invoked on query-only nav", async () => {
    window.history.replaceState(null, "", "/search?q=1")
    let renderCount = 0
    const Search = () => {
      renderCount++
      return jsx("div", { children: "search" })
    }
    const NotFound = () => {
      renderCount++
      return jsx("div", { children: "404" })
    }
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/search", component: Search },
        { path: "*", component: NotFound },
      ],
    })
    const outlet = withFrame({ router, depth: 0 }, () => Outlet({}))
    await flushMicrotasks()
    expect(outlet.textContent).toBe("search")

    // 记录 query-only 导航前已渲染次数（忽略上游测试残留 effect 造成的常量偏移）
    const beforeQuery = renderCount

    // query-only 变化：pathname 不变 → 复用旧节点，component 不再被调用
    router.push("/search?q=2")
    await flushMicrotasks()
    expect(renderCount).toBe(beforeQuery)
    expect(router.query.get().q).toBe("2")
    expect(outlet.textContent).toBe("search")

    // pathname 变化：应重建子树，新 component 被调用（计数 +1）
    router.push("/404?q=2")
    await flushMicrotasks()
    expect(renderCount).toBe(beforeQuery + 1)
    expect(outlet.textContent).toBe("404")

    cleanupWatchers(outlet)
    router.dispose()
  })

  it("Outlet keeps signal bindings alive across query-only navigation (regression)", async () => {
    window.history.replaceState(null, "", "/search?q=1")
    const text = createSignal("hello")
    const Search = () => jsx("div", { children: text })
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/search", component: Search },
        { path: "/other", component: () => jsx("div", { children: "other" }) },
      ],
    })
    const outlet = withFrame({ router, depth: 0 }, () => Outlet({}))
    await flushMicrotasks()
    expect(outlet.textContent).toBe("hello")

    // query-only 导航复用旧节点：不能把节点上的 watcher 清理掉
    router.push("/search?q=2")
    await flushMicrotasks()
    text.set("world")
    await flushMicrotasks()
    expect(outlet.textContent).toBe("world")

    cleanupWatchers(outlet)
    router.dispose()
  })

  it("Outlet keepAlive preserves route state across navigation", async () => {
    window.history.replaceState(null, "", "/a")
    let aRuns = 0
    const count = createSignal(1)
    const PageA = () => {
      aRuns++
      return jsx("div", { children: ["a:", count] })
    }
    const PageB = () => jsx("div", { children: "b" })
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/a", component: PageA, keepAlive: true },
        { path: "/b", component: PageB },
      ],
    })
    const outlet = withFrame({ router, depth: 0 }, () => Outlet({}))
    await drainMicrotasks()
    expect(outlet.textContent).toBe("a:1")

    count.set(42)
    await flushMicrotasks()
    expect(outlet.textContent).toBe("a:42")

    // 切走：A 离屏保留（不清理、不重跑）
    router.push("/b")
    await drainMicrotasks()
    expect(outlet.textContent).toBe("b")
    expect(aRuns).toBe(1)

    // 切回：原节点原状态恢复
    router.push("/a")
    await drainMicrotasks()
    expect(outlet.textContent).toBe("a:42")
    expect(aRuns).toBe(1)

    cleanupWatchers(outlet)
    router.dispose()
  })

  it("keepAlive on a descendant retains the whole ancestor branch", async () => {
    window.history.replaceState(null, "", "/a")
    let layoutRuns = 0
    let childRuns = 0
    const state = createSignal("saved")
    const Layout = () => {
      layoutRuns++
      return jsx("div", { children: ["layout:", Outlet({})] })
    }
    const PageA = () => {
      childRuns++
      return jsx("span", { children: state })
    }
    const PageB = () => jsx("span", { children: "B" })
    const router = createRouter({
      mode: "path",
      routes: [
        {
          path: "/",
          component: Layout,
          children: [
            { path: "/a", component: PageA, keepAlive: true },
            { path: "/b", component: PageB },
          ],
        },
      ],
    })
    const tree = realize(
      <Router router={router}>
        <Outlet />
      </Router>,
    ) as DocumentFragment
    await drainMicrotasks()
    expect(tree.textContent).toBe("layout:saved")
    expect(layoutRuns).toBe(1)

    // 子路由变化不重跑父布局（key 只看本层 route + 本层 params）
    router.push("/b")
    await drainMicrotasks()
    expect(tree.textContent).toBe("layout:B")
    expect(layoutRuns).toBe(1)

    // 子路由带 keepAlive：整个祖先分支都要保留，回来时状态原样
    router.push("/a")
    await drainMicrotasks()
    expect(tree.textContent).toBe("layout:saved")
    expect(layoutRuns).toBe(1)
    expect(childRuns).toBe(1)

    cleanupWatchers(tree)
  })

  it("Outlet keepAlive evicts least-recently-used branches beyond max", async () => {
    window.history.replaceState(null, "", "/a")
    const runs: Record<string, number> = {}
    const mk = (name: string) => () => {
      runs[name] = (runs[name] ?? 0) + 1
      return jsx("div", { children: name })
    }
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/a", component: mk("a") },
        { path: "/b", component: mk("b") },
        { path: "/c", component: mk("c") },
      ],
    })
    const outlet = withFrame({ router, depth: 0 }, () => Outlet({ keepAlive: { max: 1 } }))
    await drainMicrotasks()

    router.push("/b")
    await drainMicrotasks()
    router.push("/c")
    await drainMicrotasks()
    router.push("/a")
    await drainMicrotasks()

    expect(runs.a).toBe(2) // /a 在 b->c 时被 LRU 淘汰，返回时重建
    expect(runs.b).toBe(1)
    expect(runs.c).toBe(1)

    cleanupWatchers(outlet)
    router.dispose()
  })

  it("Outlet reports a throwing keyBy and keeps the previous page instead of blanking", async () => {
    window.history.replaceState(null, "", "/a")
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/a", component: () => jsx("div", { children: "a" }) },
        { path: "/b", component: () => jsx("div", { children: "b" }) },
      ],
    })
    const reported: unknown[] = []
    const prev = globalThis.reportError
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const container = document.createElement("div")
      document.body.appendChild(container)
      const dispose = render(
        <Router router={router}>
          <Outlet
            keyBy={entry => {
              if (entry.route.path === "/b") throw new Error("keyBy failed")
              return entry.route.path
            }}
          />
        </Router>,
        container,
      )
      await drainMicrotasks()
      expect(container.textContent).toBe("a")
      router.push("/b")
      await drainMicrotasks()
      expect(reported.map(e => (e as Error).message)).toContain("keyBy failed")
      // The failed snapshot must not blank the page or leave a stale branch
      // silently detached; the previous content remains rendered.
      expect(container.textContent).toBe("a")
      dispose()
      router.dispose()
      container.remove()
    } finally {
      globalThis.reportError = prev
    }
  })

  it("Outlet keepAlive: false overrides a route-level keepAlive: true", async () => {
    window.history.replaceState(null, "", "/a")
    let runs = 0
    const PageA = () => {
      runs++
      return jsx("div", { children: "a" })
    }
    const PageB = () => jsx("div", { children: "b" })
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/a", component: PageA, keepAlive: true },
        { path: "/b", component: PageB },
      ],
    })
    const outlet = withFrame({ router, depth: 0 }, () => Outlet({ keepAlive: false }))
    await drainMicrotasks()
    expect(outlet.textContent).toBe("a")
    router.push("/b")
    await drainMicrotasks()
    router.push("/a")
    await drainMicrotasks()
    // With retention disabled the branch is torn down and rebuilt on return.
    expect(runs).toBe(2)
    cleanupWatchers(outlet)
    router.dispose()
  })

  it("Outlet keepAlive: true retains branches even when no route opts in", async () => {
    window.history.replaceState(null, "", "/a")
    let runs = 0
    const PageA = () => {
      runs++
      return jsx("div", { children: "a" })
    }
    const PageB = () => jsx("div", { children: "b" })
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/a", component: PageA },
        { path: "/b", component: PageB },
      ],
    })
    const outlet = withFrame({ router, depth: 0 }, () => Outlet({ keepAlive: true }))
    await drainMicrotasks()
    router.push("/b")
    await drainMicrotasks()
    router.push("/a")
    await drainMicrotasks()
    expect(runs).toBe(1)
    cleanupWatchers(outlet)
    router.dispose()
  })

  it("route keepAlive with a non-positive max disables retention (config mistake is not fatal)", async () => {
    window.history.replaceState(null, "", "/a")
    let runs = 0
    const PageA = () => {
      runs++
      return jsx("div", { children: "a" })
    }
    const PageB = () => jsx("div", { children: "b" })
    const router = createRouter({
      mode: "path",
      routes: [
        { path: "/a", component: PageA, keepAlive: { max: 0 } },
        { path: "/b", component: PageB },
      ],
    })
    const outlet = withFrame({ router, depth: 0 }, () => Outlet({}))
    await drainMicrotasks()
    router.push("/b")
    await drainMicrotasks()
    router.push("/a")
    await drainMicrotasks()
    expect(runs).toBe(2)
    cleanupWatchers(outlet)
    router.dispose()
  })

  it("Outlet waits for initial loader data before running the route component once", async () => {
    window.history.replaceState(null, "", "/u/1")
    const { promise, resolve } = Promise.withResolvers<string>()
    let runs = 0
    const User = () => {
      runs++
      const data = useLoaderData<string>()
      return jsx("div", { children: ["user:", data()] })
    }
    const router = createRouter({
      mode: "path",
      routes: [{ path: "/u/:id", loader: () => promise, component: User }],
    })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const dispose = render(
      <Router router={router}>
        <Outlet />
      </Router>,
      container,
    )
    await drainMicrotasks()
    // Data is still pending: component must not run with an empty snapshot.
    expect(runs).toBe(0)
    expect(container.textContent).toBe("")
    resolve("DATA")
    // Await the microtask chain tick by tick: the loader → dataWait → watcher
    // pipeline spans several turns, and a pre-queued batch can outrun it.
    for (let i = 0; i < 60 && runs === 0; i++) await flushMicrotasks()
    expect(runs).toBe(1)
    expect(container.textContent).toBe("user:DATA")
    dispose()
    router.dispose()
    container.remove()
  })

  it("Outlet reuses the instance when only params change — params are reactive data", async () => {
    window.history.replaceState(null, "", "/users/1")
    let runs = 0
    let router!: ReturnType<typeof createRouter>
    const User = () => {
      runs++
      const id = computed(() => router.params.get().id)
      return jsx("div", { children: id })
    }
    router = createRouter({
      mode: "path",
      routes: [{ path: "/users/:id", component: User }],
    })
    const outlet = withFrame({ router, depth: 0 }, () => Outlet({}))
    await drainMicrotasks()
    expect(outlet.textContent).toBe("1")
    expect(runs).toBe(1)

    // 相同路由身份、仅参数变化：不重建组件，页面靠信号拿到新参数
    router.push("/users/2")
    await drainMicrotasks()
    expect(outlet.textContent).toBe("2")
    expect(runs).toBe(1)

    cleanupWatchers(outlet)
    router.dispose()
  })

  it("route component props are reactive across param/query changes", async () => {
    window.history.replaceState(null, "", "/users/1?tab=a")
    let runs = 0
    const User: RouteRecord["component"] = props => {
      runs++
      // Direct field reads still give the current snapshot (existing tests rely
      // on this); putting the snapshot in a computed makes it reactive.
      expect(props.params.id).toBe("1")
      return jsx("div", {
        children: [
          computed(() => props.params.id),
          ":",
          computed(() => String(props.query.tab)),
          "@",
          computed(() => props.location.path),
        ],
      })
    }
    const router = createRouter({
      mode: "path",
      routes: [{ path: "/users/:id", component: User }],
    })
    const outlet = withFrame({ router, depth: 0 }, () => Outlet({}))
    await drainMicrotasks()
    expect(outlet.textContent).toBe("1:a@/users/1")
    expect(runs).toBe(1)

    router.push("/users/2?tab=b")
    await drainMicrotasks()
    // Same route identity: the component instance is reused, and the reactive
    // props snapshot drives the bindings to the new params/query/location.
    expect(runs).toBe(1)
    expect(outlet.textContent).toBe("2:b@/users/2")

    cleanupWatchers(outlet)
    router.dispose()
  })

  it("Outlet keyBy can split instances per param when needed", async () => {
    window.history.replaceState(null, "", "/users/1")
    let runs = 0
    let router!: ReturnType<typeof createRouter>
    const User = () => {
      runs++
      return jsx("div", { children: String(router.params.get().id) })
    }
    router = createRouter({
      mode: "path",
      routes: [{ path: "/users/:id", component: User }],
    })
    const outlet = withFrame({ router, depth: 0 }, () =>
      Outlet({ keyBy: entry => entry.params.id }),
    )
    await drainMicrotasks()
    expect(outlet.textContent).toBe("1")
    expect(runs).toBe(1)

    // keyBy 按参数区分实例：/users/2 是独立实例
    router.push("/users/2")
    await drainMicrotasks()
    expect(outlet.textContent).toBe("2")
    expect(runs).toBe(2)

    cleanupWatchers(outlet)
    router.dispose()
  })
})

describe("JSX composition (children evaluate before Router)", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/")
    // activeRouter 是模块级信号，跨测试残留会污染早创建组件的绑定
    setActiveRouter(null)
  })

  it("Outlet composed as JSX child of Router renders the current route", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    // Outlet 在 Router 的渲染帧内创建，创建时刻捕获 router；此后交换循环
    // 用捕获值响应式换内容。
    const tree = realize(
      <Router router={router}>
        <Outlet />
      </Router>,
    ) as DocumentFragment
    await drainMicrotasks()
    expect(tree.textContent).toBe("home")
    router.push("/about")
    await drainMicrotasks()
    expect(tree.textContent).toBe("about")
    cleanupWatchers(tree) // 触发 Router 的 trackCleanup：dispose router
  })

  it("Navigate composed as JSX child of Router navigates after mount", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const tree = realize(
      <Router router={router}>
        <Navigate to="/about" />
      </Router>,
    ) as DocumentFragment
    await drainMicrotasks()
    expect(router.location.get().path).toBe("/about")
    cleanupWatchers(tree)
  })

  it("Link activeClass works when composed inside Router", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    // Link 在 Router 渲染帧内创建，创建时刻捕获 router 并订阅 path 变化。
    const tree = realize(
      <Router router={router}>
        <Link to="/about" activeClass="active">
          go
        </Link>
      </Router>,
    ) as DocumentFragment
    const link = tree.firstChild as HTMLAnchorElement
    expect(link.classList.contains("active")).toBe(false)
    router.push("/about")
    await drainMicrotasks()
    expect(link.classList.contains("active")).toBe(true)
    router.push("/")
    await drainMicrotasks()
    expect(link.classList.contains("active")).toBe(false)
    cleanupWatchers(tree)
  })

  it("Link activeClass does not match partial segments", async () => {
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const link = withFrame({ router, depth: 0 }, () =>
      Link({ to: "/use", activeClass: "active", children: "u" }),
    ) as HTMLAnchorElement
    router.push("/users")
    await drainMicrotasks()
    expect(link.classList.contains("active")).toBe(false)
    router.push("/use")
    await drainMicrotasks()
    expect(link.classList.contains("active")).toBe(true)
    router.dispose()
  })

  it("Outlet renders nested layouts level by level", async () => {
    const routes: RouteRecord[] = [
      {
        path: "/",
        component: () =>
          jsx("main", {
            children: [
              document.createTextNode("layout:"),
              // 布局组件内的 Outlet：渲染 matched 的下一层
              Outlet({}),
            ],
          }),
        children: [{ path: "/inner", component: () => jsx("p", { children: "inner" }) }],
      },
    ]
    const router = createRouter({ mode: "path", routes })
    const tree = realize(
      <Router router={router}>
        <Outlet />
      </Router>,
    ) as DocumentFragment
    await drainMicrotasks()
    // 初始在 "/"：根 Outlet 渲染布局，布局内 Outlet 无下一层可渲染
    expect(tree.textContent).toBe("layout:")
    router.push("/inner")
    await drainMicrotasks()
    // 根 Outlet 渲染布局（matched[0]），布局内 Outlet 渲染 inner（matched[1]）
    expect(tree.textContent).toBe("layout:inner")
    cleanupWatchers(tree)
  })

  it("Outlet realizes a lazy route component on swap (HMR ref wrapper)", async () => {
    // `@kikojs/hmr` 的 `ref` 包装让组件被直接调用时返回 KikoLazy 占位：
    // 客户端换入分支若把占位原样交给 swapNodes，会先移除旧节点再插入失败，
    // 导航后整页空白（回归：dev bundle 路由切换空白）。
    const LazyPage = (): Node => jsx("p", { children: "lazy page" })
    const routes: RouteRecord[] = [
      { path: "/", component: () => jsx("div", { children: "home" }) },
      { path: "/lazy", component: () => jsx(LazyPage, {}) },
    ]
    const router = createRouter({ mode: "path", routes })
    const tree = realize(
      <Router router={router}>
        <Outlet />
      </Router>,
    ) as DocumentFragment
    await drainMicrotasks()
    expect(tree.textContent).toBe("home")
    router.push("/lazy")
    await drainMicrotasks()
    expect(tree.textContent).toBe("lazy page")
    cleanupWatchers(tree)
    router.dispose()
  })

  it("Link renders a signal child reactively (no [object Object])", async () => {
    // 回归：客户端分支曾用 toNodes(children) 手动 append，不认信号子节点，
    // `t()` 这类返回 computed 的翻译在导航后渲染成 "[object Object]"。
    const router = createRouter({ mode: "path", routes: createRoutes() })
    const label = createSignal("Home")
    const link = withFrame({ router, depth: 0 }, () =>
      Link({ to: "/", children: label }),
    ) as HTMLAnchorElement
    expect(link.textContent).toBe("Home")
    label.set("Início")
    await drainMicrotasks()
    expect(link.textContent).toBe("Início")
    router.dispose()
  })

  it("Link href respects a normalized trailing-slash base", async () => {
    const router = createRouter({ base: "/app/", mode: "memory", routes: createRoutes() })
    const link = withFrame({ router, depth: 0 }, () =>
      Link({ to: "/about", children: "go" }),
    ) as HTMLAnchorElement
    expect(link.getAttribute("href")).toBe("/app/about")
    router.dispose()
  })

  it("layout route without a component passes through to its child route", async () => {
    const routes: RouteRecord[] = [
      {
        path: "/",
        children: [{ path: "users", component: () => jsx("p", { children: "users" }) }],
      },
    ]
    const router = createRouter({ history: createMemoryHistory("/users"), routes })
    const tree = realize(
      <Router router={router}>
        <Outlet />
      </Router>,
    ) as DocumentFragment
    await drainMicrotasks()
    expect(tree.textContent).toBe("users")
    cleanupWatchers(tree)
    router.dispose()
  })

  it("component-less layout passes through multiple levels and keeps nested Outlets working", async () => {
    const routes: RouteRecord[] = [
      {
        path: "/",
        children: [
          {
            path: "admin",
            children: [{ path: "users", component: () => jsx("p", { children: "admin users" }) }],
          },
        ],
      },
    ]
    const router = createRouter({ history: createMemoryHistory("/admin/users"), routes })
    const tree = realize(
      <Router router={router}>
        <Outlet />
      </Router>,
    ) as DocumentFragment
    await drainMicrotasks()
    expect(tree.textContent).toBe("admin users")
    cleanupWatchers(tree)
    router.dispose()
  })

  it("layout with component still renders its own Outlet", async () => {
    const Layout = (): Node => jsx("main", { children: ["L:", Outlet({})] })
    const routes: RouteRecord[] = [
      {
        path: "/",
        component: Layout,
        children: [{ path: "users", component: () => jsx("p", { children: "users" }) }],
      },
    ]
    const router = createRouter({ history: createMemoryHistory("/users"), routes })
    const tree = realize(
      <Router router={router}>
        <Outlet />
      </Router>,
    ) as DocumentFragment
    await drainMicrotasks()
    expect(tree.textContent).toBe("L:users")
    cleanupWatchers(tree)
    router.dispose()
  })
})
