/** @jsxImportSource @kikojs/dom */
import "./setup"
import { describe, it, expect } from "bun:test"
import { jsx, render, Show } from "@kikojs/dom"
import { createSignal, createResource, effect, onCleanup } from "@kikojs/signal"
import { createRouter } from "../src/router"
import { createMemoryHistory } from "../src/history"
import { Router, Outlet } from "../src/components"
import { setActiveRouter } from "../src/context"

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

describe("route component lifecycle ownership", () => {
  it("disposes component-body effects when navigating away", async () => {
    setActiveRouter(null)
    const count = createSignal(0)
    let runs = 0
    const A = () => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("div", { children: "A" })
    }
    const B = () => jsx("div", { children: "B" })
    const router = createRouter({
      mode: "memory",
      routes: [
        { path: "/", component: A },
        { path: "/b", component: B },
      ],
    })
    const container = document.createElement("div")
    const dispose = render(jsx(Router, { router, children: jsx(Outlet, {}) }), container)
    await flush()
    expect(runs).toBe(1)
    await router.navigate("/b")
    await flush()
    expect(container.textContent).toBe("B")
    // 回归：旧实现 effect 不挂在节点上，路由切走后仍随信号变化继续执行
    count.set(1)
    await flush()
    expect(runs).toBe(1)
    dispose()
    router.dispose()
  })

  it("disposes component-body effects when the route component returns null", async () => {
    setActiveRouter(null)
    const count = createSignal(0)
    let runs = 0
    const Empty = () => {
      effect(() => {
        count.get()
        runs++
      })
      return null as unknown as Node
    }
    const B = () => jsx("div", { children: "B" })
    const router = createRouter({
      mode: "memory",
      routes: [
        { path: "/", component: Empty },
        { path: "/b", component: B },
      ],
    })
    const container = document.createElement("div")
    const dispose = render(jsx(Router, { router, children: jsx(Outlet, {}) }), container)
    await flush()
    expect(runs).toBe(1)
    await router.navigate("/b")
    await flush()
    count.set(1)
    await flush()
    expect(runs).toBe(1)
    dispose()
    router.dispose()
  })

  it("runs component-body onCleanup on navigation", async () => {
    setActiveRouter(null)
    let cleaned = 0
    const A = () => {
      onCleanup(() => {
        cleaned++
      })
      return jsx("div", { children: "A" })
    }
    const B = () => jsx("div", { children: "B" })
    const router = createRouter({
      mode: "memory",
      routes: [
        { path: "/", component: A },
        { path: "/b", component: B },
      ],
    })
    const container = document.createElement("div")
    const dispose = render(jsx(Router, { router, children: jsx(Outlet, {}) }), container)
    await flush()
    expect(cleaned).toBe(0)
    await router.navigate("/b")
    await flush()
    expect(cleaned).toBe(1)
    dispose()
    router.dispose()
  })

  it("disposes nested component effects in the route subtree", async () => {
    setActiveRouter(null)
    const count = createSignal(0)
    let runs = 0
    const Child = () => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("span", { children: "child" })
    }
    const A = () => jsx("div", { children: jsx(Child, null) })
    const B = () => jsx("div", { children: "B" })
    const router = createRouter({
      mode: "memory",
      routes: [
        { path: "/", component: A },
        { path: "/b", component: B },
      ],
    })
    const container = document.createElement("div")
    const dispose = render(jsx(Router, { router, children: jsx(Outlet, {}) }), container)
    await flush()
    expect(runs).toBe(1)
    await router.navigate("/b")
    await flush()
    count.set(1)
    await flush()
    expect(runs).toBe(1)
    dispose()
    router.dispose()
  })

  it("disposes a dynamic child shown via Show returning null after route switch", async () => {
    setActiveRouter(null)
    const show = createSignal(false)
    const count = createSignal(0)
    let runs = 0
    const EmptyChild = () => {
      effect(() => {
        count.get()
        runs++
      })
      return null as unknown as Node
    }
    const A = () =>
      jsx("div", {
        children: Show({ when: show, fallback: "none", children: jsx(EmptyChild, null) }),
      })
    const B = () => jsx("div", { children: "B" })
    const router = createRouter({
      mode: "memory",
      routes: [
        { path: "/", component: A },
        { path: "/b", component: B },
      ],
    })
    const container = document.createElement("div")
    const dispose = render(jsx(Router, { router, children: jsx(Outlet, {}) }), container)
    await flush()
    // 初始未展示分支不执行组件体
    expect(runs).toBe(0)
    show.set(true)
    await flush()
    expect(runs).toBe(1)
    await router.navigate("/b")
    await flush()
    count.set(1)
    await flush()
    expect(runs).toBe(1)
    dispose()
    router.dispose()
  })

  it("disposes resources created in route components on navigation", async () => {
    setActiveRouter(null)
    const source = createSignal(0)
    let fetches = 0
    let resource!: ReturnType<typeof createResource<string>>
    const A = () => {
      resource = createResource(async () => {
        fetches++
        source.get()
        return "data"
      })
      return jsx("div", { children: "A" })
    }
    const B = () => jsx("div", { children: "B" })
    const router = createRouter({
      mode: "memory",
      routes: [
        { path: "/", component: A },
        { path: "/b", component: B },
      ],
    })
    const container = document.createElement("div")
    const dispose = render(jsx(Router, { router, children: jsx(Outlet, {}) }), container)
    await flush()
    expect(fetches).toBe(1)
    await router.navigate("/b")
    await flush()
    expect(resource.loading.get()).toBe(false)
    source.set(1)
    await flush()
    expect(fetches).toBe(1)
    dispose()
    router.dispose()
  })

  it("keepAlive retains component effects offscreen", async () => {
    setActiveRouter(null)
    const count = createSignal(0)
    let runs = 0
    const A = () => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("div", { children: "A" })
    }
    const B = () => jsx("div", { children: "B" })
    const router = createRouter({
      mode: "memory",
      routes: [
        { path: "/", component: A, keepAlive: true },
        { path: "/b", component: B },
      ],
    })
    const container = document.createElement("div")
    const dispose = render(jsx(Router, { router, children: jsx(Outlet, {}) }), container)
    await flush()
    expect(runs).toBe(1)
    await router.navigate("/b")
    await flush()
    // keepAlive 离屏保留：effect 未被释放，离屏状态仍响应信号
    count.set(1)
    await flush()
    expect(runs).toBe(2)
    await router.navigate("/")
    await flush()
    expect(container.textContent).toBe("A")
    expect(runs).toBe(2)
    dispose()
    router.dispose()
  })

  it("keepAlive LRU eviction disposes the evicted branch's effects", async () => {
    setActiveRouter(null)
    const count = createSignal(0)
    let runs = 0
    const A = () => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("div", { children: "a" })
    }
    const B = () => jsx("div", { children: "b" })
    const C = () => jsx("div", { children: "c" })
    const router = createRouter({
      history: createMemoryHistory("/a"),
      routes: [
        { path: "/a", component: A },
        { path: "/b", component: B },
        { path: "/c", component: C },
      ],
    })
    const container = document.createElement("div")
    const dispose = render(
      jsx(Router, { router, children: jsx(Outlet, { keepAlive: { max: 1 } }) }),
      container,
    )
    await flush()
    expect(runs).toBe(1)
    await router.navigate("/b")
    await flush()
    await router.navigate("/c")
    await flush()
    // /a 被 LRU 淘汰：effect 释放，信号变化不再执行
    count.set(1)
    await flush()
    expect(runs).toBe(1)
    // 重新进入 /a：组件重跑，effect 重新建立
    await router.navigate("/a")
    await flush()
    expect(runs).toBe(2)
    dispose()
    router.dispose()
  })

  it("disposes route component effects when the Router subtree unmounts", async () => {
    setActiveRouter(null)
    const count = createSignal(0)
    let runs = 0
    const A = () => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("div", { children: "A" })
    }
    const router = createRouter({
      mode: "memory",
      routes: [{ path: "/", component: A }],
    })
    const container = document.createElement("div")
    const dispose = render(jsx(Router, { router, children: jsx(Outlet, {}) }), container)
    await flush()
    dispose()
    count.set(1)
    await flush()
    expect(runs).toBe(1)
    router.dispose()
  })
})
