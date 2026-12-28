import { describe, it, expect, beforeAll } from "bun:test"
import { Signal } from "signal-polyfill"
import {
  createSignal,
  createWatcher,
  isSignal,
  reportError,
  watchSignal,
  watchSignals,
  registerSignalPolyfill,
} from "../src/signal"
import { createStore } from "../../signal/src/store"

beforeAll(async () => {
  await import("./setup")
})

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

const POLYFILL_KEY = Symbol.for("kiko:signal-polyfill")

describe("signal-polyfill singleton guard", () => {
  it("accepts the same Signal namespace again (idempotent)", () => {
    expect(() => registerSignalPolyfill(Signal)).not.toThrow()
  })

  it("fails fast with actionable guidance when a second copy of the polyfill is registered", () => {
    const g = globalThis as Record<symbol, unknown>
    const original = g[POLYFILL_KEY]
    try {
      g[POLYFILL_KEY] = { State: class {} }
      expect(() => registerSignalPolyfill(Signal)).toThrow(/Multiple copies of `signal-polyfill`/)
      expect(() => registerSignalPolyfill(Signal)).toThrow(/bun dedupe signal-polyfill/)
    } finally {
      g[POLYFILL_KEY] = original
    }
  })
})

describe("isSignal duck-typing", () => {
  it("accepts State and Computed created by the current polyfill", () => {
    expect(isSignal(createSignal(0))).toBe(true)
    expect(isSignal(new Signal.Computed(() => 1))).toBe(true)
  })

  it("accepts a foreign State-like object (get+set) even when its constructor name differs", () => {
    const foreignState = {
      get: () => 1,
      set: () => {},
      constructor: { name: "ForeignState" },
    }
    expect(isSignal(foreignState)).toBe(true)
  })

  it("accepts a foreign Computed-like object named Computed with only get()", () => {
    const foreignComputed = { get: () => 1, constructor: { name: "Computed" } }
    expect(isSignal(foreignComputed)).toBe(true)
  })

  it("rejects store proxy nodes (callable proxies expose get but are not signals)", () => {
    const store = createStore({ name: "Alice" })
    // store nodes are callable proxies: typeof === "function", so the object
    // guard rejects them even though `.get` exists.
    expect(typeof store.name).toBe("function")
    expect(isSignal(store.name)).toBe(false)
    expect(isSignal(store)).toBe(false)
    // The underlying signal is accepted.
    expect(isSignal(store.name.signal)).toBe(true)
  })

  it("rejects objects with a non-function get or missing get", () => {
    expect(isSignal({ get: 1 })).toBe(false)
    expect(isSignal({ set: () => {} })).toBe(false)
    expect(isSignal([])).toBe(false)
    expect(isSignal(undefined)).toBe(false)
  })
})

describe("createWatcher", () => {
  it("returns a real Signal.subtle.Watcher that notifies on signal writes", async () => {
    const s = createSignal(0)
    let notified = 0
    const watcher = createWatcher(() => {
      notified++
      // Re-arm in a microtask: watching during the notification phase throws.
      queueMicrotask(() => watcher.watch(s))
    })
    watcher.watch(s)
    s.set(1)
    await flush()
    expect(notified).toBe(1)
    watcher.unwatch(...Signal.subtle.introspectSources(watcher))
  })
})

describe("reportError", () => {
  it("prefers a host globalThis.reportError hook", () => {
    const errors: unknown[] = []
    const g = globalThis as unknown as { reportError?: unknown }
    const prev = g.reportError
    g.reportError = (e: unknown) => errors.push(e)
    try {
      reportError(new Error("boom"))
      expect(errors.length).toBe(1)
      expect((errors[0] as Error).message).toBe("boom")
    } finally {
      g.reportError = prev
    }
  })

  it("falls back to console.error when the host hook is missing", () => {
    const g = globalThis as unknown as { reportError?: unknown }
    const prev = g.reportError
    const prevError = console.error
    const logged: unknown[] = []
    g.reportError = undefined
    console.error = (m: unknown) => logged.push(m)
    try {
      reportError("oops")
      expect(logged).toEqual(["oops"])
    } finally {
      console.error = prevError
      g.reportError = prev
    }
  })

  it("swallows an error thrown by the host hook so callers keep running", () => {
    const g = globalThis as unknown as { reportError?: unknown }
    const prev = g.reportError
    g.reportError = () => {
      throw new Error("hook failed")
    }
    try {
      expect(() => reportError(new Error("original"))).not.toThrow()
    } finally {
      g.reportError = prev
    }
  })
})

describe("watchSignals", () => {
  it("runs the callback in a microtask, not synchronously during notification", async () => {
    const s = createSignal(0)
    const seen: number[] = []
    const watcher = watchSignals([s], () => {
      seen.push(s.get())
    })
    s.set(1)
    expect(seen).toEqual([])
    await flush()
    expect(seen).toEqual([1])
    watcher.dispose()
  })

  it("re-arms after the callback throws, so the binding is not permanently dead", async () => {
    const s = createSignal(0)
    const errors: unknown[] = []
    const g = globalThis as unknown as { reportError?: unknown }
    const prev = g.reportError
    g.reportError = (e: unknown) => errors.push(e)
    let calls = 0
    const watcher = watchSignals([s], () => {
      calls++
      s.get()
      if (calls === 1) throw new Error("first run fails")
    })
    try {
      s.set(1)
      await flush()
      expect(calls).toBe(1)
      expect((errors[0] as Error).message).toBe("first run fails")
      // Without the finally re-arm the watcher would stay unwatched forever.
      s.set(2)
      await flush()
      expect(calls).toBe(2)
    } finally {
      watcher.dispose()
      g.reportError = prev
    }
  })

  it("dispose() is permanent: queued microtasks do not run and later writes do not re-arm", async () => {
    const s = createSignal(0)
    let calls = 0
    const watcher = watchSignals([s], () => {
      calls++
    })
    s.set(1)
    watcher.dispose()
    await flush()
    expect(calls).toBe(0)
    s.set(2)
    await flush()
    expect(calls).toBe(0)
    // Calling dispose twice is a no-op.
    expect(() => watcher.dispose()).not.toThrow()
  })

  it("watchSignal is the single-source shorthand", async () => {
    const s = createSignal(0)
    const seen: number[] = []
    const watcher = watchSignal(s, () => {
      seen.push(s.get())
    })
    s.set(5)
    await flush()
    expect(seen).toEqual([5])
    watcher.dispose()
  })
})
