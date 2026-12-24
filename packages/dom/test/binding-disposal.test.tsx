/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll } from "bun:test"
import { jsx, render, Show, For, ErrorBoundary } from "../src"
import { cleanupWatchers, toNodes, trackCleanup } from "../src/jsx-runtime"
import { createSignal } from "../src/signal"

beforeAll(async () => {
  await import("./setup")
})

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

describe("binding disposal", () => {
  it("render dispose wins over an already-queued signal notification", async () => {
    const label = createSignal("a")
    const container = document.createElement("div")
    const dispose = render(jsx("div", { children: jsx("span", { children: label }) }), container)
    const span = container.querySelector("span")!
    label.set("b")
    dispose()
    await flush()
    expect(span.textContent).toBe("a")
    // The disposed binding must stay dead, not just skip one update.
    label.set("c")
    await flush()
    expect(span.textContent).toBe("a")
  })

  it("Show swapping a branch out wins over a queued update of its inner signal", async () => {
    const when = createSignal(true)
    const label = createSignal("a")
    const container = document.createElement("div")
    const dispose = render(
      Show({ when, fallback: "off", children: () => jsx("span", { children: label }) }),
      container,
    )
    const old = container.querySelector("span")!
    when.set(false)
    label.set("b")
    await flush()
    await flush()
    expect(container.textContent).toBe("off")
    expect(old.textContent).toBe("a")
    label.set("c")
    await flush()
    expect(old.textContent).toBe("a")
    dispose()
  })

  it("For removing an entry wins over a queued update of its inner signal", async () => {
    const list = createSignal([1, 2])
    const label = createSignal("a")
    const container = document.createElement("div")
    const dispose = render(
      For({ each: list, children: () => jsx("span", { children: label }) }),
      container,
    )
    const first = container.querySelector("span")!
    list.set([2])
    label.set("b")
    await flush()
    await flush()
    expect(first.textContent).toBe("a")
    label.set("c")
    await flush()
    expect(first.textContent).toBe("a")
    dispose()
  })

  it("ErrorBoundary swapping to fallback wins over a queued update of children", async () => {
    const fail = createSignal(false)
    const label = createSignal("a")
    const container = document.createElement("div")
    const dispose = render(
      ErrorBoundary({
        fallback: "fb",
        children: () => {
          if (fail.get()) throw new Error("boom")
          return jsx("span", { children: label })
        },
      }),
      container,
    )
    const old = container.querySelector("span")!
    fail.set(true)
    label.set("b")
    await flush()
    await flush()
    expect(container.textContent).toBe("fb")
    expect(old.textContent).toBe("a")
    dispose()
  })

  it("cleanupWatchers still reaches children removed by a cleanup callback", async () => {
    const label = createSignal("a")
    const host = document.createElement("div")
    const inner = document.createElement("div")
    host.appendChild(inner)
    const bound = jsx("span", { children: label }) as HTMLElement
    inner.appendChild(bound)
    trackCleanup(host, () => inner.remove())

    cleanupWatchers(host)
    label.set("b")
    await flush()
    expect(bound.textContent).toBe("a")
  })

  it("Style fallback watcher stops after cleanup even with a queued notification", async () => {
    const view = document.defaultView as unknown as { CSSStyleSheet?: unknown }
    const saved = view.CSSStyleSheet
    view.CSSStyleSheet = undefined
    try {
      const css = createSignal("a{color:red}")
      const frag = jsx("div", { children: jsx("style", { children: css }) }) as HTMLElement
      const styleEl = frag.querySelector("style") as HTMLStyleElement
      expect(styleEl.textContent).toContain("a{color:red}")
      css.set("a{color:blue}")
      cleanupWatchers(frag)
      await flush()
      await flush()
      expect(styleEl.textContent).toContain("a{color:red}")
    } finally {
      view.CSSStyleSheet = saved
    }
  })

  it("toNodes flattens a signal inside an array without detaching mounted nodes", async () => {
    const label = createSignal("a")
    const node = jsx("span", { children: label }) as HTMLElement
    const holder = createSignal<unknown>(node)
    const container = document.createElement("div")
    const dispose = render(jsx("div", { children: holder }), container)
    // Re-resolving a value array that contains the currently mounted node must
    // not move the node before the swap and throw removeChild.
    expect(() => {
      holder.set([node])
    }).not.toThrow()
    await flush()
    expect(container.textContent).toBe("a")
    label.set("b")
    await flush()
    expect(container.textContent).toBe("b")
    dispose()
  })

  it("toNodes keeps a signal inside an array reactive", async () => {
    const label = createSignal("a")
    const container = document.createElement("div")
    const dispose = render(
      jsx("div", { children: [jsx("span", { children: "x" }), label] }),
      container,
    )
    expect(container.textContent).toBe("xa")
    // The array path materializes the signal as a marker-anchored binding.
    const direct = toNodes([label])
    expect(direct.length).toBe(2)
    for (const n of direct) cleanupWatchers(n)
    label.set("b")
    await flush()
    expect(container.textContent).toBe("xb")
    dispose()
  })
})
