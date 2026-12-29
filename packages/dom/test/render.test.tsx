/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll } from "bun:test"
import { jsx } from "../src/jsx-runtime"
import { createSignal } from "../src/signal"
import { render } from "../src/render"
import { createReactiveAccessor } from "../src/reactive"
import { effect, onCleanup } from "@kikojs/signal"

beforeAll(async () => {
  await import("./setup")
})

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

function mount(tree: Node, container = document.createElement("div")): HTMLElement {
  render(tree, container)
  return container
}

describe("render", () => {
  it("mounts element into container", () => {
    const container = mount(jsx("span", { children: "mounted" }))
    expect(container.innerHTML).toContain("mounted")
  })

  it("dispose clears container", () => {
    const container = document.createElement("div")
    const dispose = render(jsx("span", { children: "temp" }), container)
    dispose()
    expect(container.innerHTML).toBe("")
  })

  it("dispose disconnects a signal binding: queued and later updates never reach the detached node", async () => {
    const count = createSignal(0)
    const container = document.createElement("div")
    const dispose = render(jsx("span", { children: count }), container)
    const span = container.querySelector("span")!
    expect(span.textContent).toBe("0")

    // A notification queued before dispose must not run after it (the binding
    // is permanently dead, not merely un-watched once).
    count.set(1)
    dispose()
    await flush()
    expect(span.textContent).toBe("0")

    // Later writes must stay dead too — no watcher may have been re-armed.
    count.set(2)
    await flush()
    expect(span.textContent).toBe("0")
    expect(container.innerHTML).toBe("")
  })

  it("dispose is idempotent", () => {
    const container = document.createElement("div")
    const first = createSignal("one")
    const disposeFirst = render(jsx("span", { children: first }), container)
    disposeFirst()
    expect(container.innerHTML).toBe("")
    expect(() => disposeFirst()).not.toThrow()
    expect(container.innerHTML).toBe("")
  })

  it("re-render into the same container tears down the previous tree's watchers and effects", async () => {
    const container = document.createElement("div")
    const count = createSignal(0)
    let effectRuns = 0
    const Old = (): Node => {
      effect(() => {
        count.get()
        effectRuns++
      })
      return jsx("span", { children: count }) as Node
    }
    render(jsx(Old, null), container)
    expect(container.textContent).toBe("0")
    expect(effectRuns).toBe(1)

    // Mount a new tree into the same container — the old watchers must be
    // torn down so the detached `count` binding cannot resurrect old nodes.
    const other = createSignal("new")
    render(jsx("p", { children: other }), container)
    expect(container.textContent).toBe("new")

    count.set(99)
    await flush()
    expect(container.textContent).toBe("new")
    expect(effectRuns).toBe(1)
  })

  it("a stale disposer does not tear down a tree rendered later into the same container", () => {
    const container = document.createElement("div")
    const disposeFirst = render(jsx("span", { children: "first" }), container)
    const disposeSecond = render(jsx("span", { children: "second" }), container)
    // The earlier disposer is stale: it must not wipe the newer tree or its
    // delegation root.
    disposeFirst()
    expect(container.textContent).toBe("second")

    let clicks = 0
    const disposeThird = render(
      jsx("button", { onClick: () => clicks++, children: "third" }),
      container,
    )
    container
      .querySelector("button")!
      .dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    expect(clicks).toBe(1)
    // The current disposer still tears down normally.
    disposeThird()
    expect(container.innerHTML).toBe("")
    disposeSecond()
  })

  it("re-rendering the same container without dispose releases the old delegation claim", () => {
    const container = document.createElement("div")
    // Count listener registrations on the container itself: a superseded
    // render must release its delegation-root claim so the final dispose
    // removes every listener it added (no leaked refcount).
    let adds = 0
    let removes = 0
    const origAdd = container.addEventListener.bind(container)
    const origRemove = container.removeEventListener.bind(container)
    container.addEventListener = ((...args: Parameters<typeof origAdd>) => {
      adds++
      return origAdd(...args)
    }) as typeof container.addEventListener
    container.removeEventListener = ((...args: Parameters<typeof origRemove>) => {
      removes++
      return origRemove(...args)
    }) as typeof container.removeEventListener

    let clicks = 0
    render(jsx("button", { onClick: () => clicks++, children: "one" }), container)
    const dispose = render(jsx("button", { onClick: () => clicks++, children: "two" }), container)
    container
      .querySelector("button")!
      .dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    expect(clicks).toBe(1)
    dispose()
    expect(removes).toBe(adds)
    expect(container.innerHTML).toBe("")
  })

  it("renders null, text, number, array, fragment and signal roots", async () => {
    for (const [root, expected] of [
      [null, ""],
      ["hello", "hello"],
      [42, "42"],
      [[jsx("span", { children: "a" }), jsx("span", { children: "b" })], "ab"],
      [
        (() => {
          const frag = document.createDocumentFragment()
          frag.appendChild(jsx("i", { children: "f" }))
          return frag
        })(),
        "f",
      ],
    ] as const) {
      const container = document.createElement("div")
      const dispose = render(root as unknown as Node, container)
      expect(container.textContent).toBe(expected)
      dispose()
      expect(container.innerHTML).toBe("")
    }

    // A signal root mounts and stays reactive until dispose.
    const count = createSignal(0)
    const container = document.createElement("div")
    const dispose = render(
      createSignal(jsx("span", { children: "s" })) as unknown as Node,
      container,
    )
    expect(container.textContent).toBe("s")
    dispose()
    expect(container.innerHTML).toBe("")
    void count
  })

  it("a root component returning null or text does not crash and keeps its effect until dispose", async () => {
    for (const [label, output] of [
      ["null", null],
      ["text", "plain"],
    ] as const) {
      const count = createSignal(0)
      let runs = 0
      let cleaned = 0
      const App = (): Node => {
        effect(() => {
          count.get()
          runs++
        })
        onCleanup(() => {
          cleaned++
        })
        return output as unknown as Node
      }
      const container = document.createElement("div")
      const dispose = render(jsx(App, null), container)
      expect(container.textContent, label).toBe(output ?? "")
      expect(runs, label).toBe(1)
      count.set(1)
      await flush()
      expect(runs, label).toBe(2)
      dispose()
      expect(cleaned, label).toBe(1)
      count.set(2)
      await flush()
      expect(runs, label).toBe(2)
    }
  })

  it("renders a lazy component root and disposes its component-body effects", () => {
    const count = createSignal(0)
    let runs = 0
    const App = (): Node => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("div", { children: "app" }) as Node
    }
    const container = mount(jsx(App, null))
    expect(container.textContent).toBe("app")
    expect(runs).toBe(1)

    render(jsx("p", { children: "replaced" }), container)
    count.set(1)
    return flush().then(() => {
      expect(runs).toBe(1)
      expect(container.textContent).toBe("replaced")
    })
  })

  it("renders a root thunk and disposes component effects created inside it", async () => {
    const count = createSignal(0)
    let runs = 0
    let cleaned = 0
    const App = (): Node => {
      effect(() => {
        count.get()
        runs++
      })
      onCleanup(() => {
        cleaned++
      })
      return jsx("div", { children: count })
    }
    const container = document.createElement("div")
    const dispose = render(() => jsx(App, null), container)
    expect(container.textContent).toBe("0")
    expect(runs).toBe(1)
    count.set(1)
    await flush()
    expect(container.textContent).toBe("1")
    expect(runs).toBe(2)
    dispose()
    expect(cleaned).toBe(1)
    count.set(2)
    await flush()
    expect(runs).toBe(2)
  })

  it("renders a JSX thunk root", () => {
    const App = () => <span>jsx thunk</span>
    const container = document.createElement("div")
    const dispose = render(() => <App />, container)
    expect(container.textContent).toBe("jsx thunk")
    dispose()
    expect(container.innerHTML).toBe("")
  })

  it("renders root thunks that resolve to null, text, array or signal", async () => {
    const roots: Array<() => unknown> = [
      () => null,
      () => "plain",
      () => [jsx("span", { children: "a" }), jsx("span", { children: "b" })],
      () => createSignal(jsx("span", { children: "sig" })),
    ]
    const expected = ["", "plain", "ab", "sig"]
    for (let i = 0; i < roots.length; i++) {
      const container = document.createElement("div")
      const dispose = render(roots[i] as () => Node, container)
      expect(container.textContent).toBe(expected[i]!)
      dispose()
      expect(container.innerHTML).toBe("")
    }
  })

  it("treats a branded reactive accessor as a value, not a thunk", async () => {
    const state = createSignal("x")
    const accessor = createReactiveAccessor(() => state.get(), state)
    const container = document.createElement("div")
    const dispose = render(accessor, container)
    expect(container.textContent).toBe("x")
    state.set("y")
    await flush()
    expect(container.textContent).toBe("y")
    dispose()
  })

  it("runs the root thunk inside the HMR render scope", () => {
    const key = Symbol.for("kiko:hmr")
    const g = globalThis as Record<symbol, unknown>
    const prev = g[key]
    const events: string[] = []
    g[key] = {
      beginRenderScope: () => events.push("begin"),
      endRenderScope: () => events.push("end"),
    }
    try {
      const container = document.createElement("div")
      const dispose = render(() => {
        events.push("thunk")
        return jsx("span", { children: "hmr" }) as Node
      }, container)
      expect(events).toEqual(["begin", "thunk", "end"])
      expect(container.textContent).toBe("hmr")
      dispose()
    } finally {
      if (prev === undefined) delete g[key]
      else g[key] = prev
    }
  })

  it("re-rendering with a root thunk supersedes the previous thunk tree", () => {
    const container = document.createElement("div")
    let runs = 0
    const App = (): Node => {
      effect(() => {
        runs++
      })
      return jsx("span", { children: "a" })
    }
    const disposeA = render(() => jsx(App, null), container)
    expect(container.textContent).toBe("a")
    expect(runs).toBe(1)
    const disposeB = render(() => jsx("span", { children: "b" }), container)
    expect(container.textContent).toBe("b")
    // A stale thunk disposer must not tear down the newer tree.
    disposeA()
    expect(container.textContent).toBe("b")
    disposeB()
    expect(container.innerHTML).toBe("")
  })
})
