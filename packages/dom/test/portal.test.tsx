/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll } from "bun:test"
import { jsx, cleanupWatchers } from "../src/jsx-runtime"
import { createPortal } from "../src/portal"
import { render } from "../src/render"
import { createSignal } from "../src/signal"
import { setSSRRuntime } from "../src/ssr-mode"
import { ssrRuntime } from "../src/ssr"

beforeAll(async () => {
  await import("./setup")
})

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

describe("createPortal", () => {
  it("moves the node into the container and leaves an anchor", () => {
    const host = jsx("div", {}) as HTMLElement
    const target = document.createElement("section")
    const anchor = createPortal(jsx("span", { id: "p", children: "hi" }), target)
    host.appendChild(anchor)

    expect(anchor.nodeType).toBe(Node.COMMENT_NODE)
    expect(host.querySelector("span")).toBeNull()
    expect(target.querySelector("#p")?.textContent).toBe("hi")
  })

  it("moves each child of a fragment into the container", () => {
    const target = document.createElement("section")
    const frag = document.createDocumentFragment()
    frag.appendChild(jsx("i", { children: "a" }))
    frag.appendChild(jsx("b", { children: "b" }))
    createPortal(frag, target)

    expect(target.childNodes.length).toBe(2)
    expect(target.textContent).toBe("ab")
  })

  it("signal children keep updating while portaled", async () => {
    const target = document.createElement("section")
    const count = createSignal(1)
    const anchor = createPortal(jsx("p", { id: "p", children: count }), target)

    expect(target.querySelector("#p")?.textContent).toBe("1")
    count.set(2)
    await flush()
    expect(target.querySelector("#p")?.textContent).toBe("2")

    cleanupWatchers(anchor)
    expect(target.querySelector("#p")).toBeNull()
  })

  it("disposes portaled nodes with the host tree via render", async () => {
    const target = document.createElement("section")
    const container = document.createElement("div")
    const sig = createSignal(0)
    const dispose = render(
      jsx("div", { children: createPortal(jsx("button", { children: sig }), target) }),
      container,
    )

    expect(target.querySelector("button")?.textContent).toBe("0")
    sig.set(5)
    await flush()
    expect(target.querySelector("button")?.textContent).toBe("5")

    dispose()
    expect(target.querySelector("button")).toBeNull()
    expect(container.textContent).toBe("")
  })
})

describe("createPortal — edge cases", () => {
  it("throws when called during SSR", () => {
    setSSRRuntime(ssrRuntime)
    try {
      expect(() =>
        createPortal(jsx("span", { children: "p" }), document.createElement("div")),
      ).toThrow(/client-only/)
    } finally {
      setSSRRuntime(null)
    }
  })

  it("cleanup removes all fragment children from the target", () => {
    const target = document.createElement("section")
    const frag = document.createDocumentFragment()
    frag.appendChild(jsx("i", { children: "a" }))
    frag.appendChild(jsx("b", { children: "b" }))
    const anchor = createPortal(frag, target)
    expect(target.childNodes.length).toBe(2)
    cleanupWatchers(anchor)
    expect(target.childNodes.length).toBe(0)
  })

  it("cleanup of the portal anchor stops its signal bindings permanently", async () => {
    const target = document.createElement("section")
    const count = createSignal(0)
    const anchor = createPortal(jsx("span", { children: count }), target)
    const span = target.querySelector("span")!
    count.set(1)
    await flush()
    expect(span.textContent).toBe("1")
    cleanupWatchers(anchor)
    expect(target.innerHTML).toBe("")
    count.set(2)
    await flush()
    // The detached binding must stay dead after cleanup.
    expect(span.textContent).toBe("1")
    expect(target.innerHTML).toBe("")
  })

  // Verified source bug (reported to lead, still open): a portal nested in a
  // STATIC Show branch is not removed from its target when the branch is
  // retained away (Show keeps static branch nodes without running cleanup).
  // The anchor leaves the host DOM, but the portaled node stays in the target
  // and remains visible while the branch is hidden. Dynamic/function children
  // are cleaned and behave correctly.
  it.todo("a portal inside a static Show branch leaves the target when hidden", () => {})
})
