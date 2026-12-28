import { describe, it, expect } from "bun:test"
import { Signal } from "signal-polyfill"
import { createSignal, isSignal } from "../src/signal"
import { createStore } from "../src/store"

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
    // A store proxy node (a callable proxy) must NOT be mistaken for a signal.
    const store = createStore({ a: 1 })
    expect(isSignal(store.a)).toBe(false)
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
})
