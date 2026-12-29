/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll } from "bun:test"
import { jsx } from "../src/jsx-runtime"
import { Show, For } from "../src/flow"
import { render } from "../src/render"
import { createStore } from "../../signal/src/store"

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

function liTexts(el: Element): (string | null)[] {
  return Array.from(el.querySelectorAll("li")).map(li => li.textContent)
}

describe("store nodes as reactive sources (client DOM)", () => {
  it("renders <div>{store.name}</div> and updates via store.name.set()", async () => {
    const store = createStore({ name: "Alice" })
    const container = mount(jsx("div", { children: store.name }))
    expect(container.textContent).toBe("Alice")

    store.name.set("Bob")
    await flush()
    expect(container.textContent).toBe("Bob")

    store.name.set("Carol")
    await flush()
    expect(container.textContent).toBe("Carol")
  })

  it("renders nested store nodes as direct children and primitives keep JSX number rendering", async () => {
    const store = createStore({ user: { name: "Alice" }, count: 0 })
    const container = mount(
      jsx("div", {
        children: [store.user.name, ":", store.count],
      }),
    )
    expect(container.textContent).toBe("Alice:0")

    store.user.name.set("Bob")
    store.count.set(42)
    await flush()
    expect(container.textContent).toBe("Bob:42")
  })

  it("<Show when={store.visible}> reacts to store updates (no .signal needed)", async () => {
    const store = createStore({ visible: true })
    const el = jsx("div", {
      children: Show({
        when: store.visible,
        children: jsx("span", { children: "shown" }),
        fallback: jsx("span", { children: "hidden" }),
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("shown")

    store.visible.set(false)
    await flush()
    expect(el.textContent).toBe("hidden")

    store.visible.set(true)
    await flush()
    expect(el.textContent).toBe("shown")
  })

  it("<Show when={store.user.active}> works when `when` is nested store state", async () => {
    const store = createStore({ user: { active: false } })
    const el = jsx("div", {
      children: Show({
        when: store.user.active,
        children: jsx("span", { children: "on" }),
        fallback: jsx("span", { children: "off" }),
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("off")

    store.user.active.set(true)
    await flush()
    expect(el.textContent).toBe("on")
  })

  it("<For each={store.items}> renders the list and reconciles on replacement", async () => {
    const store = createStore({ items: ["a", "b", "c"] })
    const el = jsx("ul", {
      children: For({
        each: store.items,
        children: (item: string) => jsx("li", { children: item }),
      }),
    }) as HTMLElement
    expect(liTexts(el)).toEqual(["a", "b", "c"])

    store.items.set(["x", "y"])
    await flush()
    expect(liTexts(el)).toEqual(["x", "y"])

    store.items.set(["x", "y", "z"])
    await flush()
    expect(liTexts(el)).toEqual(["x", "y", "z"])
  })

  it("binds store nodes to props reactively (value / class / disabled)", async () => {
    const store = createStore({ label: "initial", cls: "foo", disabled: false })
    const input = jsx("input", {
      value: store.label,
      className: store.cls,
      disabled: store.disabled,
    }) as HTMLInputElement
    const container = mount(input)
    expect(input.value).toBe("initial")
    expect(input.className).toBe("foo")
    expect(input.disabled).toBe(false)

    store.label.set("updated")
    store.cls.set("bar")
    store.disabled.set(true)
    await flush()
    expect(input.value).toBe("updated")
    expect(input.className).toBe("bar")
    expect(input.disabled).toBe(true)
    expect(container.firstElementChild).toBe(input)
  })

  it("direct assignment still throws, and a following .set() update works", async () => {
    const store = createStore({ name: "Alice" })
    const el = jsx("div", { children: store.name }) as HTMLElement

    expect(() => {
      ;(store as unknown as { name: string }).name = "Bob"
    }).toThrow(/cannot assign directly to store\.name/)
    expect(() => {
      ;(store as unknown as { name: string }).name = "Bob"
    }).toThrow(/store\.name\.set\(value\)/)
    // Failed assignment did not mutate or tear down the binding.
    expect(el.textContent).toBe("Alice")

    store.name.set("Bob")
    await flush()
    expect(el.textContent).toBe("Bob")
  })
})
