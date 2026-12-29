import { describe, it, expect } from "bun:test"
import { Signal } from "signal-polyfill"
import {
  createSignal,
  isSignal,
  computed,
  effect,
  createStore,
  ref,
  createResource,
  watchValue,
} from "../src/index"

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

async function settle(n = 3): Promise<void> {
  for (let i = 0; i < n; i++) await flush()
}

describe("audit acceptance — isSignal", () => {
  it("accepts standards signals and store nodes, and rejects collections / plain function-shaped values", () => {
    const store = createStore({ name: "Alice" })
    const brand = Symbol.for("kiko.reactive-node")
    const branded = Object.assign(() => 1, { get: () => 1 })
    Object.defineProperty(branded, brand, { value: true })
    const plainCallable = Object.assign(() => 1, { get: () => 1, set: () => {} })

    const accepted: unknown[] = [
      createSignal(0),
      new Signal.Computed(() => 1),
      store,
      store.name,
      { get: () => 1, set: () => {} }, // documented foreign get+set fallback
      branded,
    ]
    const rejected: unknown[] = [
      new Map(),
      new Set(),
      new WeakMap(),
      new WeakSet(),
      new Headers(),
      new URLSearchParams("a=1"),
      plainCallable,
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
    for (const value of accepted) expect(isSignal(value)).toBe(true)
    for (const value of rejected) expect(isSignal(value)).toBe(false)
  })
})

describe("audit acceptance — store", () => {
  it("deep-clones plain containers at creation so caller input is not frozen, preserving refs and opaque terminals", () => {
    const opaque = new Date(0)
    const pinned = { value: 1 }
    const input = {
      nested: { list: [1, 2, { deep: "x" }] },
      clock: ref(pinned),
      date: opaque,
    }
    const store = createStore(input)

    expect(store.nested.list.get()).toEqual([1, 2, { deep: "x" }])
    expect(store.nested.get()).not.toBe(input.nested)
    expect(store.nested.list.get()).not.toBe(input.nested.list)
    // Snapshots are frozen, but the caller's initial objects are untouched.
    expect(Object.isFrozen(store.nested.get())).toBe(true)
    expect(Object.isFrozen(input)).toBe(false)
    expect(Object.isFrozen(input.nested)).toBe(false)
    expect(Object.isFrozen(input.nested.list)).toBe(false)
    expect(Object.isFrozen(input.nested.list[2])).toBe(false)
    // ref and opaque terminals keep their original reference identity.
    expect(store.clock.get()).toBe(pinned)
    expect(store.date.get()).toBe(opaque)
  })

  it("direct assignment throws a path-specific TypeError and leaves the store untouched", () => {
    const store = createStore({ user: { name: "Alice" }, items: ["a"] })
    expect(() => {
      ;(store.user as unknown as { name: string }).name = "Bob"
    }).toThrow(/cannot assign directly to store\.user\.name/)
    expect(() => {
      ;(store.user as unknown as { name: string }).name = "Bob"
    }).toThrow(/store\.user\.name\.set\(value\)/)
    expect(() => {
      ;(store.items as unknown as Record<number, string>)[0] = "b"
    }).toThrow(/cannot assign directly to store\.items\["0"\]/)
    // Failed assignments did not mutate the store.
    expect(store.user.name.get()).toBe("Alice")
    expect(store.items.get()).toEqual(["a"])
  })

  it("store nodes under ref() are terminal: descendants expose no .signal and never notify", async () => {
    const store = createStore({ user: ref({ name: "Alice" }) })
    const rootNode = store.user
    const leaf = rootNode.name
    // The node at the ref boundary itself still tracks replacement of the ref.
    expect(rootNode.signal).toBeDefined()
    // Nodes below the ref do not participate in signal tracking.
    expect(leaf.signal).toBeUndefined()
    expect(isSignal(leaf)).toBe(true)
    expect(leaf.get()).toBe("Alice")

    let calls = 0
    const watcher = watchValue(leaf, () => calls++)
    // Writing through a ref leaf is a silent no-op (documented terminal).
    leaf.set("Bob")
    await settle()
    expect(leaf.get()).toBe("Alice")
    expect(calls).toBe(0)
    watcher?.dispose()
  })
})

describe("audit acceptance — watchValue branded-node normalisation", () => {
  it("normalises a store node to its .signal and survives double re-arm + unwatch by wrapper", async () => {
    const store = createStore({ name: "a" })
    const seen: string[] = []
    const watcher = watchValue(store.name, value => seen.push(String(value)))!
    const sources = Signal.subtle.introspectSources(watcher)
    expect(sources).toHaveLength(1)
    expect(sources[0]).toBe(store.name.signal)

    store.name.set("b")
    await flush()
    store.name.set("c")
    await flush()
    expect(seen).toEqual(["b", "c"])

    watcher.unwatch(store.name)
    store.name.set("d")
    await flush()
    expect(seen).toEqual(["b", "c"])
  })

  it("falls back to a primed computed for a branded node without .signal and unwatches via the wrapper", async () => {
    const source = createSignal(1)
    const brand = Symbol.for("kiko.reactive-node")
    const node = { get: () => source.get() * 10, [brand]: true }
    const seen: number[] = []
    const watcher = watchValue<number>(node, value => seen.push(value))!
    const sources = Signal.subtle.introspectSources(watcher)
    expect(sources).toHaveLength(1)
    expect(sources[0]).not.toBe(node)
    expect(isSignal(sources[0])).toBe(true)

    source.set(2)
    await flush()
    source.set(3)
    await flush()
    expect(seen).toEqual([20, 30])

    watcher.unwatch(node)
    source.set(4)
    await flush()
    expect(seen).toEqual([20, 30])
  })
})

describe("audit acceptance — createResource manual mode ownership", () => {
  it("manual resources dispose with their owning effect by default, and autoDispose:false opts out", async () => {
    let fetches = 0
    let owned: ReturnType<typeof createResource<string>> | null = null
    let optedOut: ReturnType<typeof createResource<string>> | null = null
    const source = createSignal(0)
    const stop = effect(() => {
      source.get()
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
    })
    stop()
    await owned!.load()
    await optedOut!.load()
    expect(fetches).toBe(1)
    expect(optedOut!.data.get()).toBe("opted-out")
    optedOut!.dispose()
  })
})

describe("audit acceptance — watchValue edge cases", () => {
  it("primes an unread `.signal` Computed on a branded node and keeps notifying", async () => {
    const source = createSignal(0)
    const inner = computed(() => source.get())
    const brand = Symbol.for("kiko.reactive-node")
    const node = { get: () => inner.get(), signal: inner, [brand]: true }
    const seen: number[] = []
    const watcher = watchValue<number>(node, value => seen.push(value))!

    source.set(1)
    await flush()
    source.set(2)
    await flush()
    expect(seen).toEqual([1, 2])
    expect(Signal.subtle.introspectSources(watcher)).toHaveLength(1)
    watcher.dispose()
  })

  it("re-arms without accumulating duplicate watcher sources", async () => {
    const s = createSignal(0)
    const seen: number[] = []
    const watcher = watchValue(s, value => seen.push(value))!
    for (let i = 1; i <= 4; i++) {
      s.set(i)
      await flush()
    }
    expect(seen).toEqual([1, 2, 3, 4])
    expect(Signal.subtle.introspectSources(watcher)).toHaveLength(1)
    watcher.dispose()
  })

  it("wraps generic get+set duck-typed objects so watchValue does not crash", () => {
    const duck = { get: () => 1, set() {} }
    expect(isSignal(duck)).toBe(true)
    const watcher = watchValue(duck, () => {})
    expect(watcher).not.toBeNull()
    expect(Signal.subtle.introspectSources(watcher!)).toHaveLength(1)
    watcher!.dispose()
  })
})
