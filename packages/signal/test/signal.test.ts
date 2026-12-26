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
    // A signal-shaped object from an unrelated `Signal.State` copy (or a hand
    // rolled one) must still be recognised.
    const fakeState = Object.create(Signal.State.prototype)
    fakeState.get = () => 1
    fakeState.set = () => {}
    expect(isSignal(fakeState)).toBe(true)
    // A read-only Computed-shaped object is also recognised.
    const fakeComputed = Object.create(Signal.Computed.prototype)
    fakeComputed.get = () => 2
    expect(isSignal(fakeComputed)).toBe(true)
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
})
