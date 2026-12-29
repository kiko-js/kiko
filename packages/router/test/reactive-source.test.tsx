/** @jsxImportSource @kikojs/dom */
import "./setup"
import { describe, it, expect, beforeEach } from "bun:test"
import { For, Show, isSignal as isDomSignal, render, type Renderable } from "@kikojs/dom"
import { computed, isSignal as isSignalFromSignal } from "@kikojs/signal"
import { Outlet, Router } from "../src/components"
import { setActiveRouter, withFrame } from "../src/context"
import { createMemoryHistory } from "../src/history"
import { useIsActive, useLoaderData, useMatch, useParams } from "../src/hooks"
import { createRouter } from "../src/router"

const REACTIVE_NODE_BRAND = Symbol.for("kiko.reactive-node")

async function drainMicrotasks(max = 20): Promise<void> {
  for (let i = 0; i < max; i++) {
    const { promise, resolve } = Promise.withResolvers<void>()
    queueMicrotask(resolve)
    await promise
  }
}

function withRouter<T>(router: ReturnType<typeof createRouter>, fn: () => T): T {
  return withFrame({ router, depth: 0 }, fn)
}

const baseRoutes = [
  { path: "/", component: () => document.createTextNode("home") },
  { path: "/users/:id", component: () => document.createTextNode("user") },
]

describe("ReactiveSnapshot as a reactive source", () => {
  beforeEach(() => {
    setActiveRouter(null)
  })

  it("exposes the shared reactive-node brand and satisfies both isSignal guards", () => {
    const router = createRouter({ history: createMemoryHistory("/users/42"), routes: baseRoutes })
    const params = withRouter(router, () => useParams())
    const active = withRouter(router, () => useIsActive("/users"))
    const match = withRouter(router, () => useMatch("/users/:id"))

    for (const snapshot of [params, active, match]) {
      expect((snapshot as unknown as Record<PropertyKey, unknown>)[REACTIVE_NODE_BRAND]).toBe(true)
      expect(isSignalFromSignal(snapshot)).toBe(true)
      expect(isDomSignal(snapshot)).toBe(true)
    }
    router.dispose()
  })

  it("probing the brand does not read or track the snapshot value", async () => {
    const router = createRouter({ history: createMemoryHistory("/"), routes: baseRoutes })
    const active = withRouter(router, () => useIsActive("/about"))

    let probes = 0
    const probe = computed(() => {
      probes++
      return (active as unknown as Record<PropertyKey, unknown>)[REACTIVE_NODE_BRAND]
    })
    expect(probe.get()).toBe(true)
    expect(probes).toBe(1)
    await router.navigate("/about")
    await drainMicrotasks()
    // Re-reading after navigation: a tracked brand read would have invalidated
    // the computed and rerun its body.
    expect(probe.get()).toBe(true)
    expect(probes).toBe(1)

    // Sanity check: reading the snapshot itself does track.
    let reads = 0
    const value = computed(() => {
      reads++
      return active.get()
    })
    expect(value.get()).toBe(true)
    await router.navigate("/")
    await drainMicrotasks()
    expect(value.get()).toBe(false)
    expect(reads).toBe(2)
    router.dispose()
  })

  it("useIsActive works as Show when", async () => {
    const Page = (): Renderable => (
      <div>
        <Show when={useIsActive("/users/1", { exact: true })} fallback={<span>off</span>}>
          <span>on</span>
        </Show>
      </div>
    )
    const router = createRouter({
      history: createMemoryHistory("/users/1"),
      routes: [{ path: "/users/:id", component: Page }],
    })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const dispose = render(
      <Router router={router}>
        <Outlet />
      </Router>,
      container,
    )
    await router.ready
    await drainMicrotasks()
    expect(container.textContent).toBe("on")

    // Same route identity: the component is not recreated, only the snapshot
    // updates, so the branch swap proves the snapshot is a reactive source.
    await router.navigate("/users/2")
    await drainMicrotasks()
    expect(container.textContent).toBe("off")

    await router.navigate("/users/1")
    await drainMicrotasks()
    expect(container.textContent).toBe("on")

    dispose()
    router.dispose()
    container.remove()
  })

  it("useMatch works as Show when", async () => {
    const Page = (): Renderable => (
      <div>
        <Show when={useMatch("/app/settings")} fallback={<span>other</span>}>
          <span>settings</span>
        </Show>
      </div>
    )
    const router = createRouter({
      history: createMemoryHistory("/app/settings"),
      routes: [{ path: "/app/:section", component: Page }],
    })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const dispose = render(
      <Router router={router}>
        <Outlet />
      </Router>,
      container,
    )
    await router.ready
    await drainMicrotasks()
    expect(container.textContent).toBe("settings")

    await router.navigate("/app/profile")
    await drainMicrotasks()
    expect(container.textContent).toBe("other")

    await router.navigate("/app/settings")
    await drainMicrotasks()
    expect(container.textContent).toBe("settings")

    dispose()
    router.dispose()
    container.remove()
  })

  it("useLoaderData works as a direct element-child reactive source", async () => {
    const Page = (): Renderable => {
      const data = useLoaderData<string>()
      return <span>{data}</span>
    }
    const router = createRouter({
      history: createMemoryHistory("/user/1"),
      routes: [
        {
          path: "/user/:id",
          loader: ({ params }) => `data:${params.id}`,
          component: Page,
        },
      ],
    })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const dispose = render(
      <Router router={router}>
        <Outlet />
      </Router>,
      container,
    )
    await router.ready
    await drainMicrotasks()
    expect(container.textContent).toBe("data:1")

    await router.navigate("/user/2")
    await drainMicrotasks()
    expect(container.textContent).toBe("data:2")

    dispose()
    router.dispose()
    container.remove()
  })

  it("useLoaderData().get() inside computed feeds For each reactively", async () => {
    const Page = (): Renderable => {
      const rows = computed(() => useLoaderData<string[]>().get() ?? [])
      return (
        <ul>
          <For each={rows}>{row => <li>{row}</li>}</For>
        </ul>
      )
    }
    const router = createRouter({
      history: createMemoryHistory("/list/1"),
      routes: [
        {
          path: "/list/:id",
          loader: ({ params }) => [`${params.id}-a`, `${params.id}-b`],
          component: Page,
        },
      ],
    })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const dispose = render(
      <Router router={router}>
        <Outlet />
      </Router>,
      container,
    )
    await router.ready
    await drainMicrotasks()
    expect([...container.querySelectorAll("li")].map(li => li.textContent)).toEqual(["1-a", "1-b"])

    await router.navigate("/list/2")
    await drainMicrotasks()
    expect([...container.querySelectorAll("li")].map(li => li.textContent)).toEqual(["2-a", "2-b"])

    dispose()
    router.dispose()
    container.remove()
  })

  it("field reads are point-in-time; computed(() => useParams().id) is reactive", async () => {
    let capturedId: string | undefined
    const Page = (): Renderable => {
      const params = useParams()
      capturedId = params.id
      const reactiveId = computed(() => useParams().id)
      return <span>{reactiveId}</span>
    }
    const router = createRouter({
      history: createMemoryHistory("/users/1"),
      routes: [{ path: "/users/:id", component: Page }],
    })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const dispose = render(
      <Router router={router}>
        <Outlet />
      </Router>,
      container,
    )
    await router.ready
    await drainMicrotasks()
    expect(capturedId).toBe("1")
    expect(container.textContent).toBe("1")

    await router.navigate("/users/2")
    await drainMicrotasks()
    // The component body ran once: the stored field read never updates.
    expect(capturedId).toBe("1")
    // The computed field read tracks the snapshot.
    expect(container.textContent).toBe("2")

    dispose()
    router.dispose()
    container.remove()
  })
})
