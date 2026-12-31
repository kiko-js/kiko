import { describe, it, expect } from "bun:test"
import { Signal } from "signal-polyfill"
import { createSignal, isSignal } from "../src/signal"
import { createStore } from "../src/store"
import { SIGNAL_HOOKS_KEY, type SignalHooks } from "../src/runtime-hooks"

describe("createSignal", () => {
  it("creates a signal with initial value", () => {
    const s = createSignal(42)
    expect(s.get()).toBe(42)
  })

  it("set updates the value", () => {
    const s = createSignal(42)
    s.set(99)
    expect(s.get()).toBe(99)
  })

  it("set skips equal value (no watcher notification)", () => {
    const s = createSignal(42)
    let runs = 0
    const watcher = new Signal.subtle.Watcher(() => {
      runs++
    })
    watcher.watch(s)
    s.set(42)
    expect(runs).toBe(0)
    expect(s.get()).toBe(42)
  })

  it("returns a Signal.State instance", () => {
    const s = createSignal(0)
    expect(s instanceof Signal.State).toBe(true)
  })

  it("isSignal detects created signals", () => {
    const s = createSignal("hello")
    expect(isSignal(s)).toBe(true)
  })

  it("isSignal detects Signal.Computed", () => {
    const c = new Signal.Computed(() => 42)
    expect(isSignal(c)).toBe(true)
  })

  it("isSignal rejects plain objects", () => {
    expect(isSignal({})).toBe(false)
    expect(isSignal(null)).toBe(false)
    expect(isSignal(42)).toBe(false)
  })

  it("P5: isSignal uses duck-typing, not instanceof (dual-package safe)", () => {
    // An unrelated copy of signal-polyfill (or a hand-rolled compatible
    // implementation) is duck-typed by constructor name + accessor shape.
    class State {
      get() {
        return 1
      }
      set() {}
    }
    class Computed {
      get() {
        return 2
      }
    }
    expect(isSignal(new State())).toBe(true)
    expect(isSignal(new Computed())).toBe(true)
    // Same shape without a State/Computed constructor name: get+set is treated
    // as a State-like signal, get-only is rejected (not writable).
    expect(isSignal({ get: () => 1, set: () => {} })).toBe(true)
    expect(isSignal({ get: () => 1 })).toBe(false)
    // Store proxy nodes carry the reactive-node brand, so they ARE signals now
    // (including callable proxy nodes).
    const store = createStore({ a: 1 })
    expect(isSignal(store.a)).toBe(true)
    expect(isSignal(store)).toBe(true)
  })
})

describe("createWatcher", () => {
  it("creates a standard watcher that observes a signal", async () => {
    const { createWatcher } = await import("../src/index.ts")
    const s = createSignal(1)
    let notified = 0
    const watcher = createWatcher(() => {
      notified++
    })
    watcher.watch(s)
    s.set(2)
    expect(notified).toBe(1)
    watcher.unwatch(s)
  })
})

describe("isSignal edge cases", () => {
  it("rejects native collections that expose get/set", () => {
    expect(isSignal(new Map())).toBe(false)
    expect(isSignal(new Headers())).toBe(false)
    expect(isSignal(new URLSearchParams("a=1"))).toBe(false)
  })

  it("rejects collection-tagged objects even when they lack has()", () => {
    // A cross-realm/fake collection can expose only get/set plus a collection
    // tag (native Map/Set/Headers also have has(), which is rejected earlier).
    for (const tag of ["Map", "Set", "WeakMap", "WeakSet", "Headers", "URLSearchParams"]) {
      const forged = { get: () => 1, set: () => {}, [Symbol.toStringTag]: tag }
      expect(isSignal(forged)).toBe(false)
    }
    // Plain object with get+set and a non-collection tag stays a signal.
    const stateLike = { get: () => 1, set: () => {}, [Symbol.toStringTag]: "StateLike" }
    expect(isSignal(stateLike)).toBe(true)
  })

  it("does not treat a callable (function) signal-shaped object as a signal", () => {
    // Store nodes and other callables must not satisfy the object guard.
    const callable = Object.assign(() => 1, { get: () => 1, set: () => {} })
    expect(isSignal(callable)).toBe(false)
  })

  it("accepts branded reactive nodes (callable and object) before any shape check", () => {
    const brand = Symbol.for("kiko.reactive-node")
    const callable = Object.assign(() => 1, { get: () => 1 })
    Object.defineProperty(callable, brand, { value: true })
    expect(isSignal(callable)).toBe(true)

    const objectNode = { get: () => 2, [brand]: true }
    expect(isSignal(objectNode)).toBe(true)

    // Unbranded get+set callables stay rejected.
    expect(isSignal(Object.assign(() => 1, { get: () => 1, set: () => {} }))).toBe(false)
  })

  it("accepts store proxy nodes whose brand is forwarded through proxy traps", () => {
    const store = createStore({ user: { name: "Alice" } })
    expect(isSignal(store)).toBe(true)
    expect(isSignal(store.user)).toBe(true)
    expect(isSignal(store.user.name)).toBe(true)
    // The brand is probe-only: it does not shadow the store API or data keys.
    expect(typeof store.user.get).toBe("function")
    expect(typeof store.user.set).toBe("function")
    expect(store.user.name.get()).toBe("Alice")
  })

  it("treats a throwing brand getter as unbranded", () => {
    const brand = Symbol.for("kiko.reactive-node")
    const forged = {
      get: () => 1,
      set: () => {},
      get [brand](): boolean {
        throw new Error("boom")
      },
    }
    expect(isSignal(forged)).toBe(true)
    expect(
      isSignal({
        get: 1,
        get [brand](): boolean {
          throw new Error("boom")
        },
      }),
    ).toBe(false)
  })
})

describe("createSignal — shared runtime hooks", () => {
  const g = globalThis as Record<symbol, unknown>
  const HMR_KEY = Symbol.for("kiko:hmr")

  function withHooks(hooks: SignalHooks | undefined, run: () => void): void {
    const prev = g[SIGNAL_HOOKS_KEY]
    g[SIGNAL_HOOKS_KEY] = hooks
    try {
      run()
    } finally {
      g[SIGNAL_HOOKS_KEY] = prev
    }
  }

  function withNodeEnv(value: string, run: () => void): void {
    const prev = process.env.NODE_ENV
    process.env.NODE_ENV = value
    try {
      run()
    } finally {
      process.env.NODE_ENV = prev
    }
  }

  function withHmrRegistry(registry: unknown, run: () => void): void {
    const prev = g[HMR_KEY]
    g[HMR_KEY] = registry
    try {
      run()
    } finally {
      if (prev === undefined) delete g[HMR_KEY]
      else g[HMR_KEY] = prev
    }
  }

  it("uses the restore hook and tracks the created signal", () => {
    const tracked: Signal.State<unknown>[] = []
    withHooks(
      {
        restore: () => ({ value: 99, restored: true }),
        track: sig => tracked.push(sig),
      },
      () => {
        const s = createSignal(1)
        expect(s.get()).toBe(99)
        expect(tracked).toEqual([s])
      },
    )
  })

  it("falls back to the initial value when restore reports nothing and still tracks", () => {
    const tracked: Signal.State<unknown>[] = []
    withHooks(
      {
        restore: initial => ({ value: initial, restored: false }),
        track: sig => tracked.push(sig),
      },
      () => {
        const s = createSignal(7)
        expect(s.get()).toBe(7)
        expect(tracked).toEqual([s])
      },
    )
  })

  it("reuses a signal from the global HMR registry in non-production builds", () => {
    const existing = new Signal.State("old")
    withNodeEnv("development", () => {
      withHmrRegistry(
        {
          takeSignal: (initial: unknown) => {
            expect(initial).toBe("new")
            return existing
          },
        },
        () => {
          withHooks({ isHydrating: () => false }, () => {
            expect(createSignal("new")).toBe(existing)
          })
        },
      )
    })
  })

  it("skips HMR reuse while hooks report hydrating", () => {
    const existing = new Signal.State("old")
    let takeCalls = 0
    withNodeEnv("development", () => {
      withHmrRegistry(
        {
          takeSignal: () => {
            takeCalls++
            return existing
          },
        },
        () => {
          withHooks({ isHydrating: () => true }, () => {
            const s = createSignal("fresh")
            expect(s).not.toBe(existing)
            expect(s.get()).toBe("fresh")
            expect(takeCalls).toBe(0)
          })
        },
      )
    })
  })

  it("does not read the HMR registry in production builds", () => {
    let takeCalls = 0
    withNodeEnv("production", () => {
      withHmrRegistry(
        {
          takeSignal: () => {
            takeCalls++
            return new Signal.State("hmr")
          },
        },
        () => {
          withHooks({ isHydrating: () => false }, () => {
            expect(createSignal("fresh").get()).toBe("fresh")
          })
        },
      )
    })
    expect(takeCalls).toBe(0)
  })

  it("behaves as a plain Signal.State when no hooks are installed", () => {
    withHooks(undefined, () => {
      const s = createSignal(5)
      expect(s).toBeInstanceOf(Signal.State)
      expect(s.get()).toBe(5)
    })
  })

  it("passes the optional key to restore and track hooks", () => {
    const restoreCalls: Array<{ initial: unknown; key: string | undefined }> = []
    const tracked: Array<{ sig: Signal.State<unknown>; key: string | undefined }> = []
    withHooks(
      {
        restore: (initial, key) => {
          restoreCalls.push({ initial, key })
          return { value: key === "b" ? 2 : initial, restored: key === "b" }
        },
        track: (sig, key) => tracked.push({ sig, key }),
      },
      () => {
        const s = createSignal(1, { key: "b" })
        expect(s.get()).toBe(2)
        expect(restoreCalls).toEqual([{ initial: 1, key: "b" }])
        expect(tracked).toEqual([{ sig: s, key: "b" }])
      },
    )
  })

  it("rejects a non-string createSignal key option", () => {
    expect(() => createSignal(1, { key: 7 as never })).toThrow(TypeError)
  })
})
