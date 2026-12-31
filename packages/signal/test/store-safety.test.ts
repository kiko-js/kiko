import { describe, test, expect } from "bun:test"
import { createStore, effect } from "../src/index.ts"

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

describe("opaque terminal safety (Map/Set/Date/class)", () => {
  test("Map: keyed get() throws instead of silently returning the whole map", () => {
    const map = new Map([["a", 1]])
    const store = createStore({ m: map })
    const node = store.m as unknown as {
      get(key?: string): unknown
      set(...args: unknown[]): void
    }
    // No-arg get() keeps returning the whole snapshot, and snapshot methods work.
    expect(node.get()).toBe(map)
    expect((node.get() as Map<string, number>).get("a")).toBe(1)
    expect(() => node.get("a")).toThrow(TypeError)
    expect(() => node.get("a")).toThrow(/store\.m\.get\(\)/)
    expect(() => node.get("a")).toThrow(/store\.m\.set\(new Map/)
  })

  test("Map: multi-arg set() throws; single-arg replacement still works and notifies", async () => {
    const map = new Map([["a", 1]])
    const store = createStore({ m: map, n: 0 })
    const node = store.m as unknown as {
      get(): Map<string, number>
      set(...args: unknown[]): void
    }
    expect(() => node.set("b", 2)).toThrow(TypeError)
    expect(() => node.set("b", 2)).toThrow(/store\.m\.set\(key, value\)/)
    expect(() => node.set("b", 2)).toThrow(/new Map\(store\.m\.get\(\)\)/)
    // Failed multi-arg set leaves the store untouched (not replaced by 2).
    expect(store.m.get()).toBe(map)
    expect(store.get().m).toBe(map)

    const seen: Map<string, number>[] = []
    effect(() => seen.push(store.m.get()))
    const next = new Map([["b", 2]])
    store.m.set(next)
    await flush()
    expect(store.m.get()).toBe(next)
    expect(seen).toEqual([map, next])
  })

  test("Set: keyed get()/multi-arg set() throw; snapshot and whole replacement work", () => {
    const set = new Set([1, 2])
    const store = createStore({ s: set })
    const node = store.s as unknown as {
      get(key?: unknown): unknown
      set(...args: unknown[]): void
    }
    expect(node.get()).toBe(set)
    expect(() => node.get(1)).toThrow(TypeError)
    expect(() => node.get(1)).toThrow(/store\.s\.get\(\)/)
    expect(() => node.set(3, true)).toThrow(TypeError)
    expect(() => node.set(3, true)).toThrow(/new Set\(store\.s\.get\(\)\)/)
    expect(store.s.get()).toBe(set)

    const next = new Set([1, 2, 3])
    store.s.set(next)
    expect(store.s.get()).toBe(next)
  })

  test("Date and class instances: keyed get()/multi-arg set() throw; replacement works", () => {
    class Counter {
      count = 0
    }
    const date = new Date("2020-01-01T00:00:00Z")
    const counter = new Counter()
    const store = createStore({ date, counter })
    const dateNode = store.date as unknown as {
      get(key?: string): unknown
      set(...args: unknown[]): void
    }
    const counterNode = store.counter as unknown as {
      get(key?: string): unknown
      set(...args: unknown[]): void
    }
    expect(dateNode.get()).toBe(date)
    expect(() => dateNode.get("getTime")).toThrow(TypeError)
    expect(() => dateNode.get("getTime")).toThrow(/opaque Date terminal/)
    expect(() => dateNode.set(1, 2)).toThrow(TypeError)
    expect(counterNode.get()).toBe(counter)
    expect(() => counterNode.get("count")).toThrow(/opaque Counter terminal/)
    expect(() => counterNode.set("count", 1)).toThrow(TypeError)

    const nextDate = new Date("2021-01-01T00:00:00Z")
    const nextCounter = new Counter()
    store.date.set(nextDate)
    store.counter.set(nextCounter)
    expect(store.date.get()).toBe(nextDate)
    expect(store.counter.get()).toBe(nextCounter)
  })

  test("plain containers also reject keyed get() and multi-arg set() instead of silently ignoring args", () => {
    const store = createStore({ user: { name: "Alice" }, items: [1, 2] })
    const user = store.user as unknown as {
      get(key?: string): unknown
      set(...args: unknown[]): void
    }
    const items = store.items as unknown as {
      get(key?: number): unknown
      set(...args: unknown[]): void
    }
    expect(() => user.get("name")).toThrow(TypeError)
    expect(() => user.get("name")).toThrow(/takes no arguments/)
    expect(() => user.set("name", "Bob")).toThrow(TypeError)
    expect(() => user.set("name", "Bob")).toThrow(/takes exactly one argument/)
    expect(() => items.get(0)).toThrow(TypeError)
    expect(() => items.set(0, 9)).toThrow(TypeError)
    // Nothing was mutated by the rejected calls.
    expect(store.user.name.get()).toBe("Alice")
    expect(store.items.get()).toEqual([1, 2])
  })
})

describe("delete trap is never a silent no-op", () => {
  test("delete on a plain object key throws and leaves the store untouched", () => {
    const store = createStore({ o: { x: 1, y: 2 } })
    expect(() => {
      delete (store.o as unknown as Record<string, unknown>).x
    }).toThrow(TypeError)
    expect(() => {
      delete (store.o as unknown as Record<string, unknown>).x
    }).toThrow(/delete store\.o\.x is not supported/)
    expect(() => {
      delete (store.o as unknown as Record<string, unknown>).x
    }).toThrow(/immutable/)
    expect(store.o.get()).toEqual({ x: 1, y: 2 })
    expect(store.o.x.get()).toBe(1)
  })

  test("delete on an array index throws; immutable array replacement still works", () => {
    const store = createStore({ items: [1, 2, 3] })
    expect(() => {
      delete (store.items as unknown as Record<number, unknown>)[1]
    }).toThrow(TypeError)
    expect(() => {
      delete (store.items as unknown as Record<number, unknown>)[1]
    }).toThrow(/delete store\.items\["1"\] is not supported/)
    expect(store.items.get()).toEqual([1, 2, 3])
    store.items.set([1, 3])
    expect(store.items.get()).toEqual([1, 3])
  })

  test("delete on an opaque terminal throws with a snapshot/replace hint", () => {
    const store = createStore({ m: new Map([["a", 1]]), s: new Set([1]) })
    const m = store.m as unknown as Record<string, unknown>
    const s = store.s as unknown as Record<string, unknown>
    expect(() => {
      delete m.foo
    }).toThrow(TypeError)
    expect(() => {
      delete m.foo
    }).toThrow(/store\.m\.get\(\)/)
    expect(() => {
      delete s.foo
    }).toThrow(/delete store\.s\.foo is not supported/)
    expect(store.m.get()).toEqual(new Map([["a", 1]]))
    expect(store.s.get()).toEqual(new Set([1]))
  })
})
