/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, afterAll } from "bun:test"
import { For, Show, createSignal } from "@kikojs/dom"
import {
  cleanupTestDOM,
  fireEvent,
  flush,
  installTestDOM,
  mount,
  tick,
  waitFor,
  waitForText,
} from "../src/index"

installTestDOM()

afterAll(() => {
  cleanupTestDOM()
})

describe("mount", () => {
  it("renders a tree and exposes query helpers", () => {
    const handle = mount(
      <div class="app">
        <h1>Hello</h1>
        <p>world</p>
        <p>again</p>
      </div>,
    )
    expect(handle.html()).toBe('<div class="app"><h1>Hello</h1><p>world</p><p>again</p></div>')
    expect(handle.text()).toBe("Helloworldagain")
    expect(handle.root?.nodeName).toBe("DIV")
    expect(handle.query("h1")?.textContent).toBe("Hello")
    expect(handle.queryAll("p").map(p => p.textContent)).toEqual(["world", "again"])
    expect(handle.query(".missing")).toBeNull()
    expect(handle.container.isConnected).toBe(true)
    handle.dispose()
    expect(handle.html()).toBe("")
    expect(handle.container.parentNode).toBeNull()
  })

  it("dispose is idempotent", () => {
    const handle = mount(<span>once</span>)
    handle.dispose()
    expect(() => handle.dispose()).not.toThrow()
    expect(handle.html()).toBe("")
  })

  it("mounts into a provided container without removing it on dispose", () => {
    const container = document.createElement("div")
    container.id = "provided"
    document.body.appendChild(container)
    const handle = mount(<em>inside</em>, { container })
    expect(handle.container).toBe(container)
    expect(handle.query("em")?.textContent).toBe("inside")
    handle.dispose()
    expect(container.innerHTML).toBe("")
    expect(container.isConnected).toBe(true)
    container.remove()
  })

  it("accepts a selector string for an existing container", () => {
    const container = document.createElement("div")
    container.id = "by-selector"
    document.body.appendChild(container)
    const handle = mount(<b>picked</b>, { container: "#by-selector" })
    expect(handle.container).toBe(container)
    expect(handle.text()).toBe("picked")
    handle.dispose()
    container.remove()
  })

  it("throws for a missing selector container", () => {
    expect(() => mount(<i />, { container: "#does-not-exist" })).toThrow(/not found/)
  })

  it("updates signal text and attributes after tick()", async () => {
    const handle = mount(() => {
      const count = createSignal(0)
      return (
        <button data-count={count} aria-label={count} onClick={() => count.set(count.get() + 1)}>
          count: {count}
        </button>
      )
    })
    const button = handle.query("button")!
    expect(button.textContent).toBe("count: 0")
    expect(button.getAttribute("data-count")).toBe("0")
    expect(button.getAttribute("aria-label")).toBe("0")
    fireEvent(button, "click")
    await tick()
    expect(button.textContent).toBe("count: 1")
    expect(button.getAttribute("data-count")).toBe("1")
    expect(button.getAttribute("aria-label")).toBe("1")
    handle.dispose()
  })

  it("updates class/dataset bindings", async () => {
    const handle = mount(() => {
      const state = createSignal<"on" | "off">("on")
      const dataset = createSignal<{ state: string }>({ state: "on" })
      return (
        <div class={state} dataset={dataset}>
          <button
            onClick={() => {
              const next = state.get() === "on" ? "off" : "on"
              state.set(next)
              dataset.set({ state: next })
            }}
          >
            flip
          </button>
        </div>
      )
    })
    const div = handle.query("div")!
    expect(div.className).toBe("on")
    expect(div.getAttribute("data-state")).toBe("on")
    fireEvent(handle.query("button")!, "click")
    await flush()
    expect(div.className).toBe("off")
    expect(div.getAttribute("data-state")).toBe("off")
    handle.dispose()
  })

  it("renders Show and swaps branches reactively", async () => {
    const handle = mount(() => {
      const on = createSignal(true)
      return (
        <div>
          <Show when={on} fallback={<em>off</em>}>
            <b>on</b>
          </Show>
          <button onClick={() => on.set(!on.get())}>toggle</button>
        </div>
      )
    })
    expect(handle.query("b")?.textContent).toBe("on")
    expect(handle.query("em")).toBeNull()
    fireEvent(handle.query("button")!, "click")
    await tick()
    expect(handle.query("b")).toBeNull()
    expect(handle.query("em")?.textContent).toBe("off")
    fireEvent(handle.query("button")!, "click")
    await tick()
    expect(handle.query("b")?.textContent).toBe("on")
    handle.dispose()
  })

  it("renders For and updates list items reactively", async () => {
    const items = createSignal(["a", "b"])
    const handle = mount(() => (
      <ul>
        <For each={items} getKey={(value: string) => value}>
          {item => <li>{item}</li>}
        </For>
      </ul>
    ))
    expect(handle.queryAll("li").map(li => li.textContent)).toEqual(["a", "b"])
    items.set(["a", "b", "c"])
    await tick()
    expect(handle.queryAll("li").map(li => li.textContent)).toEqual(["a", "b", "c"])
    items.set(["c", "a"])
    await tick()
    expect(handle.queryAll("li").map(li => li.textContent)).toEqual(["c", "a"])
    handle.dispose()
  })

  it("supports waitFor and waitForText polling", async () => {
    const handle = mount(() => {
      const status = createSignal("idle")
      setTimeout(() => status.set("done"), 15)
      return <p>{status}</p>
    })
    expect(handle.text()).toBe("idle")
    const value = await waitFor(() => handle.text() === "done" && handle.text())
    expect(value).toBe("done")
    const text = await waitForText(handle, "done")
    expect(text).toBe("done")
    expect(await waitForText(() => "later", "later")).toBe("later")
    handle.dispose()
  })

  it("waitFor retries thrown errors and times out with a message", async () => {
    let attempts = 0
    const value = await waitFor(
      () => {
        attempts++
        if (attempts < 3) throw new Error("not yet")
        return attempts
      },
      { timeout: 200, interval: 2 },
    )
    expect(value).toBe(3)
    await expect(
      waitFor(() => false, { timeout: 20, interval: 5, message: "custom timeout" }),
    ).rejects.toThrow("custom timeout")
    await expect(
      waitForText(() => "still idle", "done", { timeout: 20, interval: 5 }),
    ).rejects.toThrow(/waitForText timed out.*still idle/)
  })
})
