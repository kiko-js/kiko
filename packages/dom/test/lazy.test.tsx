/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll } from "bun:test"
import { jsx } from "../src/jsx-runtime"
import { Suspend } from "../src/flow"
import { lazy } from "../src/lazy"
import { render } from "../src/render"
import type { Component } from "../src/jsx-runtime"

beforeAll(async () => {
  await import("./setup")
})

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

describe("lazy", () => {
  it("renders the loaded component", async () => {
    const Card: Component<{ name: string }> = props => jsx("span", { children: props.name })
    const LazyCard = lazy(() => Promise.resolve(Card))
    const node = await LazyCard({ name: "kiko" })
    expect((node as HTMLElement).textContent).toBe("kiko")
  })

  it("loads the module once and caches the component", async () => {
    let loads = 0
    const Card: Component = () => jsx("span", { children: "card" })
    const LazyCard = lazy(() => {
      loads++
      return Promise.resolve(Card)
    })
    await LazyCard({})
    await LazyCard({})
    const node = await LazyCard({})
    expect(loads).toBe(1)
    expect((node as HTMLElement).textContent).toBe("card")
  })

  it("is single-flight under concurrent calls", async () => {
    let loads = 0
    const { promise, resolve } = Promise.withResolvers<Component>()
    const Card: Component = () => jsx("span", { children: "card" })
    const LazyCard = lazy(() => {
      loads++
      return promise
    })
    const a = LazyCard({})
    const b = LazyCard({})
    resolve(Card)
    const [na, nb] = await Promise.all([a, b])
    expect(loads).toBe(1)
    expect((na as HTMLElement).textContent).toBe("card")
    expect((nb as HTMLElement).textContent).toBe("card")
  })

  it("retries after a load failure", async () => {
    let loads = 0
    const Card: Component = () => jsx("span", { children: "card" })
    const LazyCard = lazy(() => {
      loads++
      return loads === 1 ? Promise.reject(new Error("network")) : Promise.resolve(Card)
    })
    await expect(LazyCard({})).rejects.toThrow("network")
    const node = await LazyCard({})
    expect(loads).toBe(2)
    expect((node as HTMLElement).textContent).toBe("card")
  })

  it("composes with Suspend as a JSX element", async () => {
    const { promise, resolve } = Promise.withResolvers<Component>()
    const Card: Component = () => jsx("span", { children: "card" })
    const LazyCard = lazy(() => promise)
    // <Suspend fallback={...}><Card /></Suspend> —— jsx(LazyCard) 返回 Promise<Node>
    const el = jsx("div", {
      children: Suspend({
        fallback: jsx("span", { children: "loading" }),
        children: jsx(LazyCard, {}),
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    resolve(Card)
    await promise
    await flush()
    expect(el.textContent).toBe("card")
  })
})

describe("lazy — failure and edge cases", () => {
  it("concurrent callers share one rejection and the next call retries", async () => {
    let loads = 0
    const { promise: pending, reject } = Promise.withResolvers<Component>()
    const Card: Component = () => jsx("span", { children: "card" })
    const LazyCard = lazy(() => {
      loads++
      return loads === 1 ? pending : Promise.resolve(Card)
    })
    const a = LazyCard({})
    const b = LazyCard({})
    // Attach rejection handlers before rejecting: with Bun 1.4's stricter
    // unhandled-rejection tracking, awaiting `a` first would report `b`'s
    // rejection as unhandled before the second assertion gets a chance.
    const settledA = a.catch((err: unknown) => err)
    const settledB = b.catch((err: unknown) => err)
    reject(new Error("network"))
    const errA = await settledA
    const errB = await settledB
    expect(errA).toBeInstanceOf(Error)
    expect((errA as Error).message).toBe("network")
    expect(errB).toBeInstanceOf(Error)
    expect((errB as Error).message).toBe("network")
    // Both concurrent callers share the same failed load; retry is a new load.
    expect(loads).toBe(1)
    const node = await LazyCard({})
    expect(loads).toBe(2)
    expect((node as HTMLElement).textContent).toBe("card")
  })

  it("a lazy loader failure inside Suspend keeps the fallback and reports the error", async () => {
    let loads = 0
    const Card: Component = () => jsx("span", { children: "card" })
    const LazyCard = lazy(() => {
      loads++
      return loads === 1 ? Promise.reject(new Error("chunk failed")) : Promise.resolve(Card)
    })
    const errors: unknown[] = []
    const g = globalThis as unknown as { reportError?: unknown }
    const prev = g.reportError
    g.reportError = (e: unknown) => errors.push(e)
    try {
      const container = document.createElement("div")
      const dispose = render(
        jsx("div", {
          children: Suspend({
            fallback: jsx("span", { children: "loading" }),
            children: jsx(LazyCard, {}),
          }),
        }) as Node,
        container,
      )
      expect(container.textContent).toBe("loading")
      await new Promise(r => setTimeout(r, 10))
      expect(container.textContent).toBe("loading")
      expect(errors.length).toBe(1)
      expect((errors[0] as Error).message).toBe("chunk failed")
      dispose()
    } finally {
      g.reportError = prev
    }
  })
})
