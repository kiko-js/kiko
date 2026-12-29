/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll, afterAll } from "bun:test"
import { jsx } from "../src/jsx-runtime"
import { renderToFragment, ssrRuntime } from "../src/ssr"
import { getSSRRuntime, getSSRRealizeCache, setSSRRuntime } from "../src/ssr-mode"
import { createResource, createSignal, effect, type Resource } from "../../signal/src/index.ts"

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

async function settle(): Promise<void> {
  await flush()
  await flush()
}

beforeAll(async () => {
  await import("./setup")
  // Equivalent to loading `@kikojs/dom/server`; SSR effects are suppressed
  // while a render window is active, not merely because the server entry is
  // loaded.
  setSSRRuntime(ssrRuntime)
})

afterAll(() => {
  setSSRRuntime(null)
})

describe("SSR effect suppression (shared signal runtime hooks)", () => {
  it("suppresses effect() created in an SSR component body during the render window", async () => {
    let runs = 0
    let disposer: (() => void) | null = null

    function Comp(): Node {
      disposer = effect(() => {
        runs++
      })
      return jsx("span", { children: "comp" })
    }

    const html = await renderToFragment(() => jsx(Comp, null))
    expect(html).toBe("<span>comp</span>")
    expect(runs).toBe(0)
    expect(typeof disposer).toBe("function")
    // The returned disposer is a safe no-op.
    expect(() => disposer!()).not.toThrow()
    // The window really was open and it really is closed now.
    expect(getSSRRealizeCache()).toBeNull()
    expect(getSSRRuntime()).not.toBeNull()
    // Outside the render window effects run normally, even with the SSR
    // runtime registered.
    const stop = effect(() => {
      runs++
    })
    expect(runs).toBe(1)
    stop()
  })

  it("does not register watchers for suppressed effects (later writes never wake them)", async () => {
    const count = createSignal(0)
    let runs = 0
    await renderToFragment(() => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("div", { children: "x" })
    })
    expect(runs).toBe(0)

    count.set(1)
    await settle()
    expect(runs).toBe(0)

    // A fresh effect created after the window runs and observes the write path.
    const stop = effect(() => {
      count.get()
      runs++
    })
    expect(runs).toBe(1)
    count.set(2)
    await settle()
    expect(runs).toBe(2)
    stop()
  })

  it("createResource default does not fetch during the SSR render window", async () => {
    let fetches = 0
    let resource: Resource<string> | null = null

    const html = await renderToFragment(() => {
      resource = createResource(async () => {
        fetches++
        return "data"
      })
      return jsx("div", { children: "x" })
    })

    expect(html).toBe("<div>x</div>")
    expect(fetches).toBe(0)
    expect(resource!.data.get()).toBeUndefined()
    await settle()
    // No microtask/late auto-start after the window either.
    expect(fetches).toBe(0)
    resource!.dispose()
  })

  it("createResource still auto-loads outside the SSR render window", async () => {
    let fetches = 0
    const resource = createResource(async () => {
      fetches++
      return "value"
    })
    expect(getSSRRuntime()).not.toBeNull()
    await settle()
    expect(fetches).toBe(1)
    expect(resource.data.get()).toBe("value")
    resource.dispose()
  })

  it("does not suppress effects while only the SSR runtime is registered (no render window)", () => {
    expect(getSSRRuntime()).not.toBeNull()
    expect(getSSRRealizeCache()).toBeNull()
    let runs = 0
    const stop = effect(() => {
      runs++
    })
    expect(runs).toBe(1)
    stop()
  })
})
