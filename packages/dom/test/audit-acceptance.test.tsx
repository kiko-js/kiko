/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll, afterAll } from "bun:test"
import { Signal } from "signal-polyfill"
import { jsx, Fragment, Style, setProp, cleanupWatchers } from "../src/jsx-runtime"
import { Show, For, Suspend } from "../src/flow"
import { render } from "../src/render"
import { createPortal } from "../src/portal"
import { hydrate } from "../src/hydrate"
import { onMount } from "../src/lifecycle"
import { renderToPage } from "../src/ssr-page"
import { renderToFragment, ssrRuntime } from "../src/ssr"
import { setSSRRuntime } from "../src/ssr-mode"
import {
  createSignal as domCreateSignal,
  isSignal as domIsSignal,
  watchSignal,
  watchSignals,
} from "../src/signal"
import { createReactiveAccessor } from "../src/reactive"
import {
  createSignal as sigCreateSignal,
  isSignal as sigIsSignal,
  computed,
  createResource,
  effect,
  watchValue,
  type Resource,
} from "@kikojs/signal"
import { createStore, ref } from "../../signal/src/store"
import { toReactive } from "../../router/src/reactive"
import type { Component, MaybeSignal, ReactiveAccessor, Renderable } from "../src"

beforeAll(async () => {
  await import("./setup")
})

afterAll(() => {
  setSSRRuntime(null)
})

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

async function settle(n = 4): Promise<void> {
  for (let i = 0; i < n; i++) await flush()
}

async function ssrPage(root: () => Renderable): Promise<{ html: string; stateScript: string }> {
  setSSRRuntime(ssrRuntime)
  try {
    return await renderToPage(root)
  } finally {
    setSSRRuntime(null)
  }
}

async function ssrFragment(root: () => unknown): Promise<string> {
  setSSRRuntime(ssrRuntime)
  try {
    return await renderToFragment(root)
  } finally {
    setSSRRuntime(null)
  }
}

async function ssrThenHydrate(root: () => Renderable, container: Element): Promise<() => void> {
  setSSRRuntime(ssrRuntime)
  try {
    container.innerHTML = await renderToFragment(root)
  } finally {
    setSSRRuntime(null)
  }
  return hydrate(root, container)
}

describe("audit acceptance — signal unification / reactive nodes", () => {
  it("both isSignal guards agree on signals, store nodes, accessors, router snapshots and plain shapes", () => {
    const store = createStore({ name: "Alice" })
    const state = new Signal.State(1)
    const accessor = createReactiveAccessor(() => state.get(), state)
    const snapshot = toReactive(new Signal.State({ id: 1 }))
    const brand = Symbol.for("kiko.reactive-node")
    const brandedCallable = Object.assign(() => 1, { get: () => 1 })
    Object.defineProperty(brandedCallable, brand, { value: true })
    const plainCallable = Object.assign(() => 1, { get: () => 1, set: () => {} })

    // Capture the real For accessors (not just synthetic ones).
    let forAccessors: { item: unknown; index: unknown } | null = null
    const forContainer = document.createElement("div")
    const forDispose = render(
      <ul>
        <For each={["a"]} getKey={(v: string) => v}>
          {(item, index) => {
            forAccessors = { item, index }
            return <li>{item}</li>
          }}
        </For>
      </ul>,
      forContainer,
    )
    expect(forAccessors).not.toBeNull()

    const cases: unknown[] = [
      domCreateSignal(0),
      sigCreateSignal(0),
      new Signal.Computed(() => 1),
      store,
      store.name,
      accessor,
      forAccessors!.item,
      forAccessors!.index,
      snapshot,
      brandedCallable,
      { get: () => 1, set: () => {} },
      plainCallable,
      new Map(),
      new Set(),
      new WeakMap(),
      new WeakSet(),
      new Headers(),
      new URLSearchParams("a=1"),
      () => {},
      { get: () => 1 },
      { set: () => {} },
      42,
      "x",
      true,
      null,
      undefined,
      {},
      [],
    ]
    for (const value of cases) {
      expect(domIsSignal(value)).toBe(sigIsSignal(value))
    }
    // Spot-check the intended values (branded/store/accessor/router accepted;
    // collections and plain callables rejected).
    for (const value of [
      store,
      store.name,
      accessor,
      forAccessors!.item,
      forAccessors!.index,
      snapshot,
      brandedCallable,
    ]) {
      expect(domIsSignal(value)).toBe(true)
      expect(sigIsSignal(value)).toBe(true)
    }
    for (const value of [
      new Map(),
      new Set(),
      new Headers(),
      new URLSearchParams("a=1"),
      plainCallable,
      () => {},
      {},
    ]) {
      expect(domIsSignal(value)).toBe(false)
      expect(sigIsSignal(value)).toBe(false)
    }
    forDispose()
  })

  it("createSignal from both packages restores through renderToPage + hydrate and skips HMR while hydrating", async () => {
    let server = true
    const root = (): Renderable => {
      const fromSignal = sigCreateSignal(server ? "server-signal" : "client-signal")
      const fromDom = domCreateSignal(server ? "server-dom" : "client-dom")
      return (
        <div>
          {fromSignal}|{fromDom}
        </div>
      )
    }
    const page = await ssrPage(root)
    expect(page.html).toBe("<div><!---->server-signal|<!---->server-dom</div>")

    const g = globalThis as Record<symbol, unknown>
    const HMR_KEY = Symbol.for("kiko:hmr")
    const savedHmr = g[HMR_KEY]
    let takeCalls = 0
    g[HMR_KEY] = {
      takeSignal: (initial: unknown) => {
        takeCalls++
        return new Signal.State(`${String(initial)}-hmr`)
      },
    }
    try {
      server = false
      const container = document.createElement("div")
      container.innerHTML = `${page.html}${page.stateScript}`
      const dispose = hydrate(root, container)
      // Restored server values, not client defaults and not HMR reuse.
      expect(container.textContent).toBe("server-signal|server-dom")
      expect(takeCalls).toBe(0)
      // Outside hydration both packages consult the HMR registry.
      sigCreateSignal("x")
      domCreateSignal("y")
      expect(takeCalls).toBe(2)
      dispose()
    } finally {
      if (savedHmr === undefined) delete g[HMR_KEY]
      else g[HMR_KEY] = savedHmr
    }
  })

  it("restores cross-package signals in creation order through Show static children and For children", async () => {
    let server = true
    const Item = (props: { v: string }): Renderable => {
      const label = sigCreateSignal(server ? `srv:${props.v}` : `cli:${props.v}`)
      return <i>{label}</i>
    }
    const root = (): Renderable => {
      const list = domCreateSignal(["a", "b"])
      const extra = sigCreateSignal(server ? "srv-extra" : "cli-extra")
      return (
        <div>
          <Show when={true}>
            <b>{extra}</b>
          </Show>
          <For each={list}>{v => <Item v={v} />}</For>
        </div>
      )
    }
    const page = await ssrPage(root)
    expect(page.html).toContain("srv-extra")
    expect(page.html).toContain("srv:a")
    expect(page.html).toContain("srv:b")

    server = false
    const container = document.createElement("div")
    container.innerHTML = `${page.html}${page.stateScript}`
    const dispose = hydrate(root, container)
    expect(container.textContent).toBe("srv-extrasrv:asrv:b")
    dispose()
  })

  it("watchValue normalises dom accessors and router snapshots, re-arms repeatedly and unwatches by wrapper", async () => {
    const state = new Signal.State(1)
    const accessor = createReactiveAccessor(() => state.get(), state)
    const seen: number[] = []
    const accessorWatcher = watchValue<number>(accessor, v => seen.push(v))!
    expect(accessorWatcher).not.toBeNull()
    state.set(2)
    await flush()
    state.set(3)
    await flush()
    expect(seen).toEqual([2, 3])
    accessorWatcher.unwatch(accessor)
    state.set(4)
    await flush()
    expect(seen).toEqual([2, 3])

    const snapshotState = new Signal.State({ id: 1 })
    const snapshot = toReactive(snapshotState)
    const seenIds: number[] = []
    const snapshotWatcher = watchValue<{ id: number }>(snapshot, v => seenIds.push(v.id))!
    const sources = Signal.subtle.introspectSources(snapshotWatcher)
    expect(sources).toHaveLength(1)
    expect(sources[0]).not.toBe(snapshot)
    expect(domIsSignal(sources[0])).toBe(true)
    snapshotState.set({ id: 2 })
    await flush()
    snapshotState.set({ id: 3 })
    await flush()
    expect(seenIds).toEqual([2, 3])
    snapshotWatcher.unwatch(snapshot)
    snapshotState.set({ id: 4 })
    await flush()
    expect(seenIds).toEqual([2, 3])
  })

  it("watchSignal/watchSignals normalise real For accessors and router snapshots without passing wrappers to the polyfill", async () => {
    const profiles = domCreateSignal([
      { id: 1, v: "a" },
      { id: 2, v: "b" },
    ])
    const seen: string[] = []
    let watched: ReturnType<typeof watchSignal> | null = null
    let itemRef: ReactiveAccessor<{ id: number; v: string }> | null = null
    const container = document.createElement("div")
    const dispose = render(
      <ul>
        <For each={profiles} getKey={(p: { id: number; v: string }) => p.id}>
          {item => {
            // Prime the accessor before watching so this test targets
            // normalisation/re-arm, not the unread-computed edge (known bug).
            void item.get()
            if (itemRef === null) {
              itemRef = item
              watched = watchSignal(item, () => seen.push(item().v))
            }
            return <li>{computed(() => item().v)}</li>
          }}
        </For>
      </ul>,
      container,
    )
    expect(itemRef).not.toBeNull()
    const sources = Signal.subtle.introspectSources(watched!)
    expect(sources).toHaveLength(1)
    expect(sources[0]).not.toBe(itemRef)

    profiles.set([
      { id: 1, v: "A" },
      { id: 2, v: "b" },
    ])
    await settle()
    profiles.set([
      { id: 1, v: "AA" },
      { id: 2, v: "b" },
    ])
    await settle()
    expect(seen).toEqual(["A", "AA"])

    watched!.unwatch(itemRef!)
    profiles.set([
      { id: 1, v: "AAA" },
      { id: 2, v: "b" },
    ])
    await settle()
    expect(seen).toEqual(["A", "AA"])
    dispose()

    const routerState = new Signal.State({ id: 1 })
    const snapshot = toReactive(routerState)
    const seenIds: number[] = []
    const routerWatcher = watchSignals([snapshot], () =>
      seenIds.push((snapshot as { id: number }).id),
    )
    const routerSources = Signal.subtle.introspectSources(routerWatcher)
    expect(routerSources).toHaveLength(1)
    expect(routerSources[0]).not.toBe(snapshot)
    routerState.set({ id: 2 })
    await flush()
    routerState.set({ id: 3 })
    await flush()
    expect(seenIds).toEqual([2, 3])
    routerWatcher.dispose()
  })
})

describe("audit acceptance — store integration", () => {
  it("binds store nodes as direct JSX children, Show when, For each and props, including nested updates", async () => {
    const store = createStore({
      user: { name: "Alice", online: true },
      items: ["a", "b"],
      count: 0,
    })
    const container = document.createElement("div")
    const dispose = render(
      <div>
        <span id="name">{store.user.name}</span>
        <Show when={store.user.online} fallback={<i>offline</i>}>
          <b>online</b>
        </Show>
        <ul>
          <For each={store.items}>{(item: string) => <li>{item}</li>}</For>
        </ul>
        <input id="count" value={store.count} />
      </div>,
      container,
    )
    expect(container.querySelector("#name")!.textContent).toBe("Alice")
    expect(container.querySelector("b")!.textContent).toBe("online")
    expect([...container.querySelectorAll("li")].map(li => li.textContent)).toEqual(["a", "b"])
    expect((container.querySelector("#count") as HTMLInputElement).value).toBe("0")

    store.user.name.set("Bob")
    store.user.set({ name: "Carol", online: false })
    store.items.set(["x"])
    store.count.set(3)
    await settle()
    expect(container.querySelector("#name")!.textContent).toBe("Carol")
    expect(container.querySelector("i")!.textContent).toBe("offline")
    expect([...container.querySelectorAll("li")].map(li => li.textContent)).toEqual(["x"])
    expect((container.querySelector("#count") as HTMLInputElement).value).toBe("3")
    dispose()
  })

  it("renders a store value during SSR and reacts after hydration", async () => {
    const store = createStore({ label: "server", items: ["a", "b"] })
    const root = (): Renderable => (
      <section>
        <span>{store.label}</span>
        <For each={store.items}>{(item: string) => <i>{item}</i>}</For>
      </section>
    )
    const page = await ssrPage(root)
    expect(page.html).toBe(
      `<section><span><!---->server</span><!--for--><i>a</i><i>b</i></section>`,
    )
    const container = document.createElement("div")
    container.innerHTML = `${page.html}${page.stateScript}`
    const dispose = hydrate(root, container)
    expect(container.textContent).toBe("serverab")
    store.label.set("client")
    store.items.set(["x", "y", "z"])
    await settle()
    expect(container.textContent).toBe("clientxyz")
    dispose()
  })

  it("a store node below ref() renders its initial value but does not update", async () => {
    const store = createStore({ user: ref({ name: "Alice" }) })
    const container = document.createElement("div")
    const dispose = render(<div>{store.user.name}</div>, container)
    expect(container.textContent).toBe("Alice")
    store.user.name.set("Bob") // terminal write: no-op
    store.user.set({ name: "Carol" }) // replacing the ref node itself is tracked
    await settle()
    expect(container.textContent).toBe("Alice")
    dispose()
  })
})

describe("audit acceptance — control flow", () => {
  it("Show keeps static hidden branches alive, disposes function branches, and passes falsy values to function fallbacks", async () => {
    const trigger = domCreateSignal(0)
    const when = domCreateSignal(true)
    let staticRuns = 0
    const StaticChild = (): Renderable => {
      effect(() => {
        trigger.get()
        staticRuns++
      })
      return <b>static</b>
    }
    const container = document.createElement("div")
    const dispose = render(
      <div>
        <Show when={when} fallback="off">
          <StaticChild />
        </Show>
      </div>,
      container,
    )
    expect(staticRuns).toBe(1)
    when.set(false)
    await settle()
    expect(container.textContent).toBe("off")
    trigger.set(1)
    await settle()
    // Static branch is retained while hidden: its effect still reacts.
    expect(staticRuns).toBe(2)
    when.set(true)
    await settle()
    expect(container.textContent).toBe("static")
    // ...and reuses the same nodes/owner (no re-run, no new effect).
    expect(staticRuns).toBe(2)
    dispose()

    let fnRuns = 0
    let fnDisposed = 0
    const fnWhen = domCreateSignal(true)
    const container2 = document.createElement("div")
    const dispose2 = render(
      <div>
        <Show
          when={fnWhen}
          fallback="off"
          children={() => {
            effect(() => {
              fnRuns++
              return () => {
                fnDisposed++
              }
            })
            return <b>fn</b>
          }}
        />
      </div>,
      container2,
    )
    expect(fnRuns).toBe(1)
    fnWhen.set(false)
    await settle()
    expect(container2.textContent).toBe("off")
    expect(fnDisposed).toBe(1)
    expect(fnRuns).toBe(1)
    dispose2()

    const falsyWhen = domCreateSignal<unknown>(0)
    const seen: unknown[] = []
    let reruns = 0
    const container3 = document.createElement("div")
    const dispose3 = render(
      <div>
        <Show
          when={falsyWhen}
          fallback={(value: unknown) => {
            seen.push(value)
            reruns++
            return <i>{String(value)}</i>
          }}
        >
          on
        </Show>
      </div>,
      container3,
    )
    expect(seen).toEqual([0])
    expect(container3.textContent).toBe("0")
    for (const falsy of ["", NaN, 0n, null]) {
      falsyWhen.set(falsy)
      await settle()
      expect(container3.textContent).toBe(String(falsy))
    }
    expect(seen).toEqual([0, "", NaN, 0n, null])
    expect(reruns).toBe(5)
    falsyWhen.set(true)
    await settle()
    expect(container3.textContent).toBe("on")
    dispose3()
  })

  it("Show function children re-run on truthy -> truthy changes with the new value", async () => {
    const when = domCreateSignal(1)
    const values: number[] = []
    const container = document.createElement("div")
    const dispose = render(
      <div>
        <Show when={when} fallback="off">
          {(value: number) => {
            values.push(value)
            return <b>{String(value)}</b>
          }}
        </Show>
      </div>,
      container,
    )
    expect(values).toEqual([1])
    when.set(2)
    await settle()
    expect(values).toEqual([1, 2])
    expect(container.textContent).toBe("2")
    when.set(3)
    await settle()
    expect(values).toEqual([1, 2, 3])
    dispose()
  })

  it("rejects plain getter functions for Show.when / For.each in client, SSR and hydration", async () => {
    const flag = domCreateSignal(true)
    const list = domCreateSignal([1, 2])
    expect(() => Show({ when: (() => flag.get()) as never, children: "x" })).toThrow(
      /<Show> when=\.\.\. received a plain function/,
    )
    expect(() => For({ each: (() => list.get()) as never, children: () => null })).toThrow(
      /<For> each=\.\.\. received a plain function/,
    )

    await expect(
      renderToFragment(() => Show({ when: (() => flag.get()) as never, children: "x" })),
    ).rejects.toThrow(/<Show> when=\.\.\. received a plain function/)
    await expect(
      renderToFragment(() => For({ each: (() => list.get()) as never, children: () => null })),
    ).rejects.toThrow(/<For> each=\.\.\. received a plain function/)

    const container = document.createElement("div")
    expect(() =>
      hydrate(() => Show({ when: (() => flag.get()) as never, children: "x" }), container),
    ).toThrow(/<Show> when=\.\.\. received a plain function/)
    expect(() =>
      hydrate(() => For({ each: (() => list.get()) as never, children: () => null }), container),
    ).toThrow(/<For> each=\.\.\. received a plain function/)
  })

  it("rejects duplicate keyed For keys in client, SSR and hydration", async () => {
    const dupes = [
      { id: 1, v: "a" },
      { id: 1, v: "b" },
    ]
    expect(() =>
      For({
        each: dupes,
        getKey: item => item.id,
        children: item => jsx("li", { children: item }),
      }),
    ).toThrow(/duplicate key 1/)

    await expect(
      renderToFragment(() =>
        For({
          each: dupes,
          getKey: item => item.id,
          children: item => jsx("li", { children: item }),
        }),
      ),
    ).rejects.toThrow(/duplicate key 1/)

    const container = document.createElement("div")
    container.innerHTML = `<!--for--><li>a</li><li>b</li>`
    expect(() =>
      hydrate(
        () =>
          For({
            each: dupes,
            getKey: item => item.id,
            children: item => jsx("li", { children: item }),
          }),
        container,
      ),
    ).toThrow(/duplicate key 1/)
  })

  it("SSR -> hydrate aligns keyed For item accessor used as Show.when and a non-keyed reactive index prop", async () => {
    const list = domCreateSignal([1, 0, 2])
    const root = (): Renderable => (
      <ul>
        <For each={list} getKey={(n: number) => n}>
          {(item, index) => (
            <li data-index={index}>
              <Show
                when={item}
                fallback={() => <i>off</i>}
                children={(value: number) => <b>on:{String(value)}</b>}
              />
            </li>
          )}
        </For>
      </ul>
    )
    const page = await ssrPage(root)
    const container = document.createElement("div")
    container.innerHTML = `${page.html}${page.stateScript}`
    const dispose = hydrate(root, container)
    const snap = (): string[] =>
      [...container.querySelectorAll("li")].map(
        li => `${li.getAttribute("data-index")}:${li.textContent}`,
      )
    expect(snap()).toEqual(["0:on:1", "1:off", "2:on:2"])

    list.set([1, 5, 2])
    await settle()
    expect(snap()).toEqual(["0:on:1", "1:on:5", "2:on:2"])

    list.set([2, 1, 5])
    await settle()
    expect(snap()).toEqual(["0:on:2", "1:on:1", "2:on:5"])
    dispose()

    // Non-keyed reactive index used as a prop.
    const items = domCreateSignal(["a", "b"])
    const indexRoot = (): Renderable => (
      <ul>
        <For each={items}>{(item, index) => <li data-index={index}>{item}</li>}</For>
      </ul>
    )
    const indexPage = await ssrPage(indexRoot)
    expect(indexPage.html).toBe(
      `<ul><!--for--><li data-index="0">a</li><li data-index="1">b</li></ul>`,
    )
    const indexContainer = document.createElement("div")
    indexContainer.innerHTML = `${indexPage.html}${indexPage.stateScript}`
    const indexDispose = hydrate(indexRoot, indexContainer)
    items.set(["b", "a"])
    await settle()
    expect([...indexContainer.querySelectorAll("li")].map(li => li.textContent)).toEqual(["b", "a"])
    expect(
      [...indexContainer.querySelectorAll("li")].map(li => li.getAttribute("data-index")),
    ).toEqual(["0", "1"])
    indexDispose()
  })

  it("SSR -> hydrate: Show static children = For starts empty, then fills, hides, updates while hidden, and shows again", async () => {
    const visible = domCreateSignal(true)
    const list = domCreateSignal<string[]>([])
    const root = (): Renderable => (
      <div>
        <Show when={visible}>
          <For each={list}>{item => <i>{item}</i>}</For>
        </Show>
      </div>
    )
    const page = await ssrPage(root)
    expect(page.html).toBe(`<div><!--show--><!--for--></div>`)
    const container = document.createElement("div")
    container.innerHTML = `${page.html}${page.stateScript}`
    const dispose = hydrate(root, container)
    expect(container.innerHTML).toBe(`<div><!--show--><!--for--></div>`)

    list.set(["a", "b"])
    await settle()
    expect(container.textContent).toBe("ab")
    visible.set(false)
    await settle()
    expect(container.textContent).toBe("")
    list.set(["x", "y", "z"])
    await settle()
    visible.set(true)
    await settle()
    expect(container.textContent).toBe("xyz")
    expect(container.innerHTML).toContain("<!--show--><!--for-->")
    dispose()
  })

  it("SSR -> hydrate: Show function child returning a signal adopts its marker and stays reactive", async () => {
    const visible = domCreateSignal(true)
    const label = domCreateSignal("on")
    const root = (): Renderable => (
      <div>
        <Show when={visible} fallback={<i>off</i>}>
          {() => label}
        </Show>
      </div>
    )
    const page = await ssrPage(root)
    expect(page.html).toBe(`<div><!--show--><!---->on</div>`)
    const container = document.createElement("div")
    container.innerHTML = `${page.html}${page.stateScript}`
    const dispose = hydrate(root, container)
    expect(container.textContent).toBe("on")
    visible.set(false)
    await settle()
    expect(container.textContent).toBe("off")
    visible.set(true)
    await settle()
    expect(container.textContent).toBe("on")
    label.set("updated")
    await settle()
    expect(container.textContent).toBe("updated")
    dispose()
  })

  it("Suspend with a children thunk returning a signal of text hydrates and stays reactive", async () => {
    const label = domCreateSignal("hello")
    const root = (): Renderable => Suspend({ children: () => label })
    const container = document.createElement("div")
    const dispose = await ssrThenHydrate(root, container)
    expect(container.textContent).toBe("hello")
    label.set("world")
    await settle()
    expect(container.textContent).toBe("world")
    dispose()
  })
})

describe("audit acceptance — lifecycle / DOM", () => {
  it("onMount runs post-insertion, is owned, cleans up on For entry removal, and is skipped under SSR", async () => {
    const list = domCreateSignal(["a", "b"])
    let mounted = 0
    let cleaned = 0
    const Child = (): Renderable => {
      onMount(() => {
        mounted++
        return () => {
          cleaned++
        }
      })
      return <span>x</span>
    }
    const container = document.createElement("div")
    const dispose = render(
      <ul>
        <For each={list} getKey={(v: string) => v}>
          {() => <Child />}
        </For>
      </ul>,
      container,
    )
    await settle()
    expect(mounted).toBe(2)
    list.set(["a"])
    await settle()
    expect(cleaned).toBe(1)
    dispose()
    expect(cleaned).toBe(2)

    // Under SSR the callback is a no-op (including outside the render window).
    setSSRRuntime(ssrRuntime)
    let ssrMount = 0
    let ssrEffect = 0
    try {
      onMount(() => {
        ssrMount++
      })
      const stop = effect(() => {
        ssrEffect++
      })
      await settle()
      expect({ ssrMount, ssrEffect }).toEqual({ ssrMount: 0, ssrEffect: 1 })
      stop()
    } finally {
      setSSRRuntime(null)
    }
  })

  it("ref runs after children are appended; object refs clear and callback cleanups run on branch swap", async () => {
    const observed: { children: number; text: string | null } = { children: -1, text: null }
    const container = document.createElement("div")
    const dispose = render(
      <div>
        <p
          ref={(el: HTMLElement) => {
            observed.children = el.childNodes.length
            observed.text = el.textContent
          }}
        >
          hello<span>x</span>
        </p>
      </div>,
      container,
    )
    expect(observed).toEqual({ children: 2, text: "hellox" })
    dispose()

    const when = domCreateSignal(true)
    const refObj: { current: HTMLElement | null } = { current: null }
    const cleanups: number[] = []
    const container2 = document.createElement("div")
    const dispose2 = render(
      <div>
        <Show
          when={when}
          fallback={<i>off</i>}
          children={() => (
            <section>
              <b ref={refObj}>on</b>
              <em
                ref={() => () => {
                  cleanups.push(1)
                }}
              >
                x
              </em>
            </section>
          )}
        />
      </div>,
      container2,
    )
    expect(refObj.current).not.toBeNull()
    when.set(false)
    await settle()
    expect(container2.textContent).toBe("off")
    expect(refObj.current).toBeNull()
    expect(cleanups).toEqual([1])
    dispose2()
  })

  it("delegated handlers see their owning element as currentTarget, survive a throw for later events, and restore the event", async () => {
    const seen: string[] = []
    const container = document.createElement("div")
    document.body.appendChild(container)
    let shouldThrow = true
    let lastEvent: Event | null = null
    const dispose = render(
      <div
        onClick={(e: Event) => {
          lastEvent = e
          seen.push(`div:${(e.currentTarget as Element).tagName}`)
          if (shouldThrow) {
            shouldThrow = false
            throw new Error("handler boom")
          }
        }}
      >
        <button onClick={(e: Event) => seen.push(`btn:${(e.currentTarget as Element).tagName}`)}>
          b
        </button>
      </div>,
      container,
    )
    const button = container.querySelector("button")!
    const first = new window.MouseEvent("click", { bubbles: true })
    try {
      button.dispatchEvent(first)
    } catch {
      // Some DOM implementations propagate listener exceptions.
    }
    expect(seen).toEqual(["btn:BUTTON", "div:DIV"])
    expect(Object.getOwnPropertyDescriptor(first, "currentTarget")).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(first, "stopImmediatePropagation")).toBeUndefined()
    expect(first.currentTarget).toBeNull()

    button.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    expect(seen).toEqual(["btn:BUTTON", "div:DIV", "btn:BUTTON", "div:DIV"])
    expect(lastEvent).not.toBeNull()
    dispose()
    container.remove()
  })

  it("keeps a direct listener on a hidden static Show branch, and removes it when the host is disposed", async () => {
    const when = domCreateSignal(true)
    let events = 0
    const container = document.createElement("div")
    const dispose = render(
      <div>
        <Show when={when}>
          <button onMouseEnter={() => events++} onClick={() => events++}>
            b
          </button>
        </Show>
      </div>,
      container,
    )
    const button = container.querySelector("button")!
    when.set(false)
    await settle()
    expect(container.textContent).toBe("")
    button.dispatchEvent(new window.MouseEvent("mouseenter"))
    expect(events).toBe(1)

    dispose()
    button.dispatchEvent(new window.MouseEvent("mouseenter"))
    expect(events).toBe(1)
  })

  it("matches client and SSR for style camelCase/vendor/custom props, dataset mapping and checked/selected", async () => {
    const style = {
      fontSize: "12px",
      WebkitTransform: "scale(1)",
      msTransform: "none",
      "--accent": "red",
      color: "blue",
      margin: null,
    }
    const dataset = {
      userId: 42,
      isActive: true,
      off: false,
      nil: null,
      "data-x": "y",
    }
    const client = jsx("input", {
      style,
      dataset,
      checked: true,
    }) as HTMLInputElement
    const clientOption = jsx("option", { selected: true, children: "a" }) as HTMLOptionElement
    // happy-dom drops vendor-prefixed declarations from CSSStyleDeclaration, so
    // assert the exact property names via a setProperty spy (same as SSR names).
    const vendorProbe = document.createElement("div")
    const setCalls: Array<[string, string]> = []
    vendorProbe.style.setProperty = ((prop: string, value: string) => {
      setCalls.push([prop, value])
    }) as typeof vendorProbe.style.setProperty
    setProp(vendorProbe, "style", style)
    expect(setCalls).toEqual([
      ["font-size", "12px"],
      ["-webkit-transform", "scale(1)"],
      ["-ms-transform", "none"],
      ["--accent", "red"],
      ["color", "blue"],
    ])
    expect(client.style.fontSize).toBe("12px")
    expect(client.style.getPropertyValue("--accent")).toBe("red")
    expect(client.style.getPropertyValue("margin")).toBe("")
    expect(client.dataset.userId).toBe("42")
    expect(client.dataset.isActive).toBe("true")
    expect(client.hasAttribute("data-off")).toBe(false)
    expect(client.hasAttribute("data-nil")).toBe(false)
    expect(client.hasAttribute("data-x")).toBe(true)
    expect(client.checked).toBe(true)
    expect(client.hasAttribute("checked")).toBe(true)
    expect(clientOption.selected).toBe(true)
    expect(clientOption.hasAttribute("selected")).toBe(true)

    const html = await ssrFragment(() =>
      jsx("div", {
        children: [
          jsx("input", { style, dataset, checked: true }),
          jsx("option", { selected: true, children: "a" }),
        ],
      }),
    )
    expect(html).toBe(
      `<div><input style="font-size: 12px; -webkit-transform: scale(1); -ms-transform: none; --accent: red; color: blue" data-user-id="42" data-is-active="true" data-x="y" checked><option selected>a</option></div>`,
    )
    const host = document.createElement("div")
    host.innerHTML = html
    const serverInput = host.querySelector("input") as HTMLInputElement
    expect(serverInput.style.fontSize).toBe("12px")
    expect(serverInput.style.getPropertyValue("--accent")).toBe("red")
    expect(serverInput.dataset.userId).toBe("42")
    expect(serverInput.dataset.isActive).toBe("true")
    expect(serverInput.hasAttribute("data-off")).toBe(false)
    expect(serverInput.checked).toBe(true)
    expect(host.querySelector("option")!.hasAttribute("selected")).toBe(true)
  })

  it("hydration replays style/dataset/checked signals and removes stale keys on update", async () => {
    const styleSig = domCreateSignal<Record<string, string | number | null>>({
      fontSize: "12px",
      color: "red",
    })
    const datasetSig = domCreateSignal<Record<string, string | number | null>>({
      userId: 1,
      stale: "x",
    })
    const checkedSig = domCreateSignal(true)
    const root = (): Renderable => (
      <div>
        <input type="checkbox" checked={checkedSig} />
        <span style={styleSig} dataset={datasetSig}>
          x
        </span>
      </div>
    )
    const page = await ssrPage(root)
    expect(page.html).toBe(
      `<div><input type="checkbox" checked><span style="font-size: 12px; color: red" data-user-id="1" data-stale="x">x</span></div>`,
    )
    const container = document.createElement("div")
    container.innerHTML = `${page.html}${page.stateScript}`
    const dispose = hydrate(root, container)
    const input = container.querySelector("input") as HTMLInputElement
    const span = container.querySelector("span") as HTMLElement
    expect(input.checked).toBe(true)
    expect(span.style.fontSize).toBe("12px")
    expect(span.style.color).toBe("red")
    expect(span.dataset.userId).toBe("1")
    expect(span.hasAttribute("data-stale")).toBe(true)

    styleSig.set({ margin: "4px" })
    datasetSig.set({ role: "note" })
    checkedSig.set(false)
    await settle()
    expect(span.style.fontSize).toBe("")
    expect(span.style.color).toBe("")
    expect(span.style.margin).toBe("4px")
    expect(span.hasAttribute("data-user-id")).toBe(false)
    expect(span.hasAttribute("data-stale")).toBe(false)
    expect(span.hasAttribute("data-role")).toBe(true)
    expect(input.checked).toBe(false)
    expect(input.hasAttribute("checked")).toBe(false)
    dispose()
  })

  it("checked re-syncs the IDL property after the user has interacted with the input", async () => {
    const checked = domCreateSignal(true)
    const container = document.createElement("div")
    const dispose = render(<input type="checkbox" checked={checked} />, container)
    const input = container.querySelector("input") as HTMLInputElement
    expect(input.checked).toBe(true)
    // User unchecks directly (sets the dirty checkedness flag).
    input.checked = false
    expect(input.checked).toBe(false)
    checked.set(false)
    await settle()
    checked.set(true)
    await settle()
    expect(input.checked).toBe(true)
    expect(input.hasAttribute("checked")).toBe(true)
    dispose()
  })

  it("rejects plain function children in elements / Fragment / Style / raw-text on the client and SSR", async () => {
    const fn = (() => "x") as never
    expect(() => jsx("div", { children: fn })).toThrow(/plain function/)
    expect(() => jsx("div", { children: ["ok", fn] })).toThrow(/plain function/)
    expect(() => jsx("script", { children: fn })).toThrow(/plain function/)
    expect(() => Style({ children: fn })).toThrow(/plain function/)
    expect(() => Fragment({ children: fn })).toThrow(/plain function/)

    await expect(renderToFragment(() => jsx("div", { children: fn }))).rejects.toThrow(
      /plain function/,
    )
    await expect(renderToFragment(() => jsx("script", { children: fn }))).rejects.toThrow(
      /plain function/,
    )
    await expect(renderToFragment(() => Style({ children: fn }))).rejects.toThrow(/plain function/)
    await expect(renderToFragment(() => Fragment({ children: fn }))).rejects.toThrow(
      /plain function/,
    )

    // Hydration validates element and raw-text children too.
    const c1 = document.createElement("div")
    c1.innerHTML = "<div></div>"
    expect(() => hydrate(() => jsx("div", { children: fn }), c1)).toThrow(/plain function/)
    const c2 = document.createElement("div")
    c2.innerHTML = "<script>x</script>"
    expect(() => hydrate(() => jsx("script", { children: fn }), c2)).toThrow(/plain function/)

    // Branded accessors remain valid children (callable, but reactive nodes).
    const state = new Signal.State("value")
    const accessor = createReactiveAccessor(() => state.get(), state)
    const c3 = document.createElement("div")
    const dispose = render(<div>{accessor}</div>, c3)
    expect(c3.textContent).toBe("value")
    state.set("next")
    await settle()
    expect(c3.textContent).toBe("next")
    dispose()
  })

  it("ignores `key` at runtime (no key attribute)", () => {
    const el = jsx("div", { children: "x" }) as HTMLElement
    expect(el.hasAttribute("key")).toBe(false)
    const withKey = jsx("div", { key: "k", children: "x" } as never) as HTMLElement
    expect(withKey.hasAttribute("key")).toBe(false)
  })
})

describe("audit acceptance — SSR effects / resources", () => {
  it("suppresses effect and createResource auto-fetch only inside the SSR render window, and runs them outside", async () => {
    let effectRuns = 0
    let fetches = 0
    let resource: Resource<string> | null = null
    setSSRRuntime(ssrRuntime)
    try {
      const html = await renderToFragment(() => {
        effect(() => {
          effectRuns++
        })
        resource = createResource(async () => {
          fetches++
          return "data"
        })
        return jsx("div", { children: "x" })
      })
      expect(html).toBe("<div>x</div>")
    } finally {
      setSSRRuntime(null)
    }
    expect(effectRuns).toBe(0)
    expect(fetches).toBe(0)
    await settle()
    // No late auto-start after the render window closes.
    expect(fetches).toBe(0)
    resource!.dispose()

    // Outside the window (even with the SSR runtime still registered) both run.
    setSSRRuntime(ssrRuntime)
    try {
      let outsideEffect = 0
      let outsideFetch = 0
      const stop = effect(() => {
        outsideEffect++
      })
      const live = createResource(async () => {
        outsideFetch++
        return "value"
      })
      expect(outsideEffect).toBe(1)
      await settle()
      expect(outsideFetch).toBe(1)
      expect(live.data.get()).toBe("value")
      live.dispose()
      stop()
    } finally {
      setSSRRuntime(null)
    }
  })

  it("manual resources inside a component follow owner cleanup by default; autoDispose:false survives unmount", async () => {
    let fetches = 0
    let owned: Resource<string> | null = null
    let optedOut: Resource<string> | null = null
    const App = (): Renderable => {
      owned = createResource(
        async () => {
          fetches++
          return "owned"
        },
        { manual: true },
      )
      optedOut = createResource(
        async () => {
          fetches++
          return "opted-out"
        },
        { manual: true, autoDispose: false },
      )
      return <div>x</div>
    }
    const container = document.createElement("div")
    const dispose = render(<App />, container)
    dispose()
    await owned!.load()
    await optedOut!.load()
    expect(fetches).toBe(1)
    expect(owned!.data.get()).toBeUndefined()
    expect(optedOut!.data.get()).toBe("opted-out")
    optedOut!.dispose()
  })
})

describe("audit acceptance — roots / types", () => {
  it("render and hydrated thunk accept a store node root, and branded roots are not called as thunks", async () => {
    const store = createStore({ name: "alice" })
    const container = document.createElement("div")
    const dispose = render(store.name as unknown as Renderable, container)
    expect(container.textContent).toBe("alice")
    store.name.set("bob")
    await settle()
    expect(container.textContent).toBe("bob")
    dispose()

    const store2 = createStore({ name: "alice" })
    const root = (): Renderable => store2.name as unknown as Renderable
    const page = await ssrPage(root)
    expect(page.html).toBe("<!---->alice")
    const container2 = document.createElement("div")
    container2.innerHTML = `${page.html}${page.stateScript}`
    const dispose2 = hydrate(root, container2)
    expect(container2.textContent).toBe("alice")
    store2.name.set("bob")
    await settle()
    expect(container2.textContent).toBe("bob")
    dispose2()

    // A reactive accessor root is passed through as a value (callable, not called as thunk).
    let called = 0
    const state = new Signal.State("branded")
    const branded = Object.assign(
      () => {
        called++
        throw new Error("branded root must not be invoked as a thunk")
      },
      { get: () => state.get(), signal: state },
    ) as unknown as ReactiveAccessor<string>
    Object.defineProperty(branded, Symbol.for("kiko.reactive-node"), { value: true })
    const container3 = document.createElement("div")
    const dispose3 = render(branded, container3)
    expect(called).toBe(0)
    expect(container3.textContent).toBe("branded")
    state.set("next")
    await settle()
    expect(container3.textContent).toBe("next")
    dispose3()
  })

  it("exports MaybeSignal / ReactiveAccessor / Renderable / Component types from the package index", () => {
    const maybe: MaybeSignal<string> = domCreateSignal("x")
    const accessor: ReactiveAccessor<number> | null = null
    const renderable: Renderable = "text"
    const component: Component = () => "text"
    expect(typeof component({})).toBe("string")
    void [maybe, accessor, renderable]
  })
})

describe("audit acceptance — follow-up edge cases", () => {
  it("createPortal removes updated nodes for signal and control-flow roots", async () => {
    const target = document.createElement("section")
    const label = domCreateSignal("a")
    const anchor = createPortal(label as unknown as Renderable, target)
    expect(target.textContent).toBe("a")
    label.set("b")
    await settle()
    expect(target.textContent).toBe("b")
    cleanupWatchers(anchor)
    expect(target.innerHTML).toBe("")

    const target2 = document.createElement("section")
    const list = domCreateSignal(["a", "b"])
    const anchor2 = createPortal(
      For({ each: list, children: (item: string) => jsx("i", { children: item }) }),
      target2,
    )
    expect(target2.textContent).toBe("ab")
    list.set(["x", "y", "z"])
    await settle()
    expect(target2.textContent).toBe("xyz")
    cleanupWatchers(anchor2)
    expect(target2.innerHTML).toBe("")

    const target3 = document.createElement("section")
    const visible = domCreateSignal(true)
    const anchor3 = createPortal(
      Show({
        when: visible,
        children: jsx("b", { children: "on" }),
        fallback: jsx("i", { children: "off" }),
      }),
      target3,
    )
    expect(target3.textContent).toBe("on")
    visible.set(false)
    await settle()
    expect(target3.textContent).toBe("off")
    cleanupWatchers(anchor3)
    expect(target3.innerHTML).toBe("")
  })

  it("hydrates Suspend children whose thunk returns a signal holding JSX (and arrays with one)", async () => {
    const root = (): Renderable => {
      const sig = domCreateSignal(<span>hi</span>)
      return Suspend({ children: () => sig })
    }
    const container = document.createElement("div")
    const dispose = await ssrThenHydrate(root, container)
    expect(container.textContent).toBe("hi")
    dispose()

    const root2 = (): Renderable => {
      const sig = domCreateSignal(<b>x</b>)
      return Suspend({ children: () => [sig, "!"] })
    }
    const container2 = document.createElement("div")
    const dispose2 = await ssrThenHydrate(root2, container2)
    expect(container2.textContent).toBe("x!")
    dispose2()
  })

  it("hydrate rejects plain function children in Style", () => {
    const container = document.createElement("div")
    container.innerHTML = "<style>.a{}</style>"
    expect(() =>
      hydrate(() => Style({ global: true, children: (() => ".b{}") as never }), container),
    ).toThrow(/plain function/)
  })

  it("watchSignal on a never-read keyed For item accessor fires on updates", async () => {
    const rows = domCreateSignal([{ id: 1, v: "a" }])
    const seen: string[] = []
    let watcher: ReturnType<typeof watchSignal> | null = null
    const container = document.createElement("div")
    const dispose = render(
      <ul>
        <For each={rows} getKey={(p: { id: number; v: string }) => p.id}>
          {item => {
            if (watcher === null) watcher = watchSignal(item, () => seen.push(item().v))
            return <li>{item().v}</li>
          }}
        </For>
      </ul>,
      container,
    )
    rows.set([{ id: 1, v: "b" }])
    await settle()
    expect(seen).toEqual(["b"])
    watcher!.dispose()
    dispose()
  })

  it("watchSignal re-arms without accumulating duplicate watcher sources", async () => {
    const s = domCreateSignal(0)
    const seen: number[] = []
    const watcher = watchSignal(s, () => seen.push(s.get()))
    for (let i = 1; i <= 4; i++) {
      s.set(i)
      await settle()
    }
    expect(seen).toEqual([1, 2, 3, 4])
    expect(Signal.subtle.introspectSources(watcher)).toHaveLength(1)
    watcher.dispose()
  })
})
