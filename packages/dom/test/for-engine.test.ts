/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll } from "bun:test"
import { jsx } from "../src/jsx-runtime"
import { For } from "../src/flow"
import { createSignal } from "../src/signal"
import { effect } from "@kikojs/signal"
import { createForCore } from "../src/for-engine"
import { toNodes } from "../src/jsx-runtime"

beforeAll(async () => {
  await import("./setup")
})

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

function mount(tree: Node): HTMLElement {
  const container = document.createElement("div")
  container.appendChild(tree)
  return container
}

describe("createForCore reconcile", () => {
  it("updates a detached list (marker not in the DOM) without throwing and tracks the new nodes", () => {
    // A For fragment that was never inserted: marker.parentNode is null.
    // reconcile must untrack the old nodes / track the new ones and return next.
    const marker = document.createComment("for")
    const core = createForCore<string>({
      marker,
      children: (item: string | (() => string)) => {
        const value = typeof item === "function" ? item() : item
        return jsx("span", { children: value }) as Node
      },
    })
    core.keyed(["a", "b"], x => x)
    expect(core.current.length).toBe(2)
    expect(core.current.map(n => n.textContent)).toEqual(["a", "b"])

    expect(() => core.keyed(["b", "c"], x => x)).not.toThrow()
    expect(core.current.length).toBe(2)
    expect(core.current.map(n => n.textContent)).toEqual(["b", "c"])
    core.dispose()
  })

  it("switching between keyed() and identity() cleans the previous mode's nodes", async () => {
    // The engine's mode-switch branches release the old mode's watchers/owners;
    // otherwise effects from the removed mode keep reacting alongside the new.
    const count = createSignal(0)
    const runs: string[] = []
    const marker = document.createComment("for")
    const core = createForCore<string>({
      marker,
      children: (item: string | (() => string)) => {
        const value = typeof item === "function" ? item() : item
        effect(() => {
          count.get()
          runs.push(value)
        })
        return jsx("span", { children: value }) as Node
      },
    })
    core.keyed(["a", "b"], x => x)
    expect(runs).toEqual(["a", "b"])

    core.identity(["c", "d"])
    expect(runs).toEqual(["a", "b", "c", "d"])
    runs.length = 0
    count.set(1)
    await flush()
    // Only the live identity entries react; the old keyed watchers are gone.
    // (Effect notification order between entries is not part of the contract.)
    expect(runs.sort()).toEqual(["c", "d"])

    core.keyed(["e"], x => x)
    runs.length = 0
    count.set(2)
    await flush()
    // Only the live keyed entry reacts; the old identity watchers are gone.
    expect(runs).toEqual(["e"])
    core.dispose()
  })

  it("full() disposes the previous owners and installs fresh ones", async () => {
    const a = { id: 1 }
    const count = createSignal(0)
    const runs = new Map<number, number>()
    const Row = (props: { id: number }): Node => {
      effect(() => {
        count.get()
        runs.set(props.id, (runs.get(props.id) ?? 0) + 1)
      })
      return jsx("li", { children: String(props.id) }) as Node
    }
    const marker = document.createComment("for")
    const core = createForCore<{ id: number }>({
      marker,
      children: (item: { id: number } | (() => { id: number })) => {
        const value = typeof item === "function" ? item() : item
        return jsx(Row, { id: value.id }) as Node
      },
    })
    core.keyed([a], x => x.id)
    expect(runs.get(1)).toBe(1)
    // full() replaces the entry; the old owner must be released, so count.set
    // re-runs only the single fresh effect (1 → 3, not 4).
    core.full([a])
    count.set(1)
    await flush()
    expect(runs.get(1)).toBe(3)
    core.dispose()
  })

  it("dispose() releases keyed and identity owners and clears current", async () => {
    const count = createSignal(0)
    let runs = 0
    const Row = (): Node => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("li", { children: "x" }) as Node
    }
    const marker = document.createComment("for")
    const core = createForCore<number>({
      marker,
      children: (item: number | (() => number)) => {
        void item
        return jsx(Row, {}) as Node
      },
    })
    core.keyed([1, 2], x => x)
    expect(runs).toBe(2)
    core.dispose()
    expect(core.current).toEqual([])
    count.set(1)
    await flush()
    expect(runs).toBe(2)
  })

  it("duplicate identity keys fall back to a full rebuild and dispose old owners", async () => {
    const shared = { id: 1 }
    const list = createSignal([shared])
    const count = createSignal(0)
    let runs = 0
    const Row = (): Node => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("li", { children: "x" }) as Node
    }
    const container = mount(
      jsx("ul", {
        children: For({
          each: list,
          children: () => jsx(Row, {}) as Node,
        }),
      }) as Node,
    )
    expect(runs).toBe(1)
    list.set([shared, shared])
    await flush()
    // Full rebuild: two new entries (1 + 2 = 3 runs) + the old one disposed.
    expect(container.querySelectorAll("li").length).toBe(2)
    count.set(1)
    await flush()
    expect(runs).toBe(5)
  })

  it("detached full() keeps the new nodes reachable and cleans the old ones", () => {
    const marker = document.createComment("for")
    let runs = 0
    const core = createForCore<number>({
      marker,
      children: (item: number | (() => number)) => {
        runs++
        return jsx("span", { children: String(item) }) as Node
      },
    })
    core.identity([1, 2])
    const old = core.current
    core.full([3])
    expect(runs).toBe(3)
    expect(core.current.map(n => n.textContent)).toEqual(["3"])
    // The old detached nodes are no longer tracked; new ones are.
    expect(core.current).not.toBe(old)
    core.dispose()
  })

  it("toNodes-based render option (adopt paths) materializes and disposes cleanly", () => {
    const marker = document.createComment("for")
    const core = createForCore<string>({
      marker,
      children: (item: string | (() => string)) => {
        const value = typeof item === "function" ? item() : item
        return jsx("span", { children: value })
      },
      render: toNodes,
    })
    core.adoptKeyed(["a", "b"], x => x)
    expect(core.current.map(n => n.textContent)).toEqual(["a", "b"])
    core.dispose()
  })
})
