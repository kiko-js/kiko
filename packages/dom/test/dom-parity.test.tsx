/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll } from "bun:test"
import { jsx } from "../src/jsx-runtime"
import { render } from "../src/render"
import { renderToFragment, ssrRuntime } from "../src/ssr"
import { renderToStream } from "../src/ssr-stream"
import { setSSRRuntime } from "../src/ssr-mode"
import { createSignal } from "../src/signal"
import { toNodes } from "../src/jsx-runtime"

beforeAll(async () => {
  await import("./setup")
})

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

/** Render SSR HTML, restoring the default client runtime afterwards. */
async function ssrHTML(build: () => unknown): Promise<string> {
  setSSRRuntime(ssrRuntime)
  try {
    return await renderToFragment(build)
  } finally {
    setSSRRuntime(null)
  }
}

/** Build a client DOM node with the SSR runtime disabled. */
function clientElement(build: () => unknown): HTMLElement {
  setSSRRuntime(null)
  return build() as HTMLElement
}

async function streamToString(stream: ReadableStream<string>): Promise<string> {
  const reader = stream.getReader()
  let out = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    out += value
  }
  return out
}

describe("class / className normalization parity", () => {
  it("normalizes strings, nested arrays, truthy-key objects and falsy values identically", async () => {
    const cases: Array<{ props: Record<string, unknown>; expected: string | null }> = [
      { props: { class: "a b" }, expected: "a b" },
      {
        props: { class: ["a", ["b", false, null, undefined], { c: true, d: false }] },
        expected: "a b c",
      },
      { props: { class: { a: true, b: 0, c: "yes" } }, expected: "a c" },
      { props: { className: ["x", { y: 1 }] }, expected: "x y" },
      { props: { class: [] }, expected: null },
      { props: { class: {} }, expected: null },
      { props: { class: null }, expected: null },
      { props: { class: undefined }, expected: null },
      { props: { class: false }, expected: null },
      { props: { className: ["  spaced  ", "tokens "] }, expected: "spaced tokens" },
    ]
    for (const { props, expected } of cases) {
      const html = await ssrHTML(() => jsx("div", props))
      const client = clientElement(() => jsx("div", props))
      const host = document.createElement("div")
      host.innerHTML = html
      const serverClass = host.firstElementChild!.getAttribute("class")
      const clientClass = client.getAttribute("class")
      expect(serverClass).toBe(clientClass)
      expect(serverClass).toBe(expected)
      if (expected === null) expect(html).not.toContain("class=")
    }
  })

  it("normalizes class on SVG elements the same way on both sides", async () => {
    const props = { class: ["icon", { active: true }, ["spin"]] }
    const html = await ssrHTML(() => jsx("svg", props))
    const client = clientElement(() => jsx("svg", props))
    expect(html).toBe(`<svg class="icon active spin"></svg>`)
    expect(client.getAttribute("class")).toBe("icon active spin")
  })

  it("updates a signal-bound class array/object on the client", async () => {
    const cls = createSignal<unknown>(["a", { b: true, c: false }])
    const el = jsx("div", { class: cls }) as HTMLElement
    expect(el.getAttribute("class")).toBe("a b")
    cls.set({ d: true })
    await flush()
    expect(el.getAttribute("class")).toBe("d")
    cls.set(null)
    await flush()
    expect(el.hasAttribute("class")).toBe(false)
  })
})

describe("iterable children parity (Set / Generator / custom iterable)", () => {
  it("expands Set children into nodes/values on client and SSR", async () => {
    const build = (): unknown =>
      jsx("div", {
        children: new Set<unknown>(["a", null, false, ["b", 2], jsx("span", { children: "c" })]),
      })
    const html = await ssrHTML(build)
    const client = clientElement(build) as HTMLElement
    expect(html).toBe("<div>ab2<span>c</span></div>")
    expect(client.outerHTML).toBe(html)
  })

  it("expands generator children without treating strings as iterables", async () => {
    const build = (): unknown =>
      jsx("div", {
        children: (function* () {
          yield "x"
          yield jsx("i", { children: "y" })
          yield 3
        })(),
      })
    const html = await ssrHTML(build)
    const client = clientElement(build) as HTMLElement
    expect(html).toBe("<div>x<i>y</i>3</div>")
    expect(client.outerHTML).toBe(html)

    const text = jsx("p", { children: "abc" }) as HTMLElement
    expect(text.textContent).toBe("abc")
    expect(text.childNodes.length).toBe(1)
  })

  it("expands custom iterables and signals resolving to iterables identically", async () => {
    const iterable = {
      *[Symbol.iterator](): Generator<unknown> {
        yield "a"
        yield "b"
      },
    }
    const html = await ssrHTML(() => jsx("div", { children: iterable }))
    const client = clientElement(() => jsx("div", { children: iterable })) as HTMLElement
    expect(html).toBe("<div>ab</div>")
    expect(client.textContent).toBe("ab")

    const list = createSignal<unknown>(new Set(["x", "y"]))
    const sigHtml = await ssrHTML(() => jsx("div", { children: list }))
    expect(sigHtml).toBe("<div><!---->xy</div>")
    const sigClient = clientElement(() => jsx("div", { children: list }))
    expect(sigClient.textContent).toBe("xy")
  })

  it("expands iterable children in raw-text elements on both sides", async () => {
    const html = await ssrHTML(() => jsx("script", { children: new Set(["if (a < b) ", "run()"]) }))
    expect(html).toBe("<script>if (a < b) run()</script>")
    const client = clientElement(() =>
      jsx("script", { children: new Set(["if (a < b) ", "run()"]) }),
    )
    expect(client.textContent).toBe("if (a < b) run()")
  })
})

describe("plain object children fail fast on both sides", () => {
  it("rejects a plain object child instead of rendering [object Object]", async () => {
    expect(() => jsx("div", { children: { a: 1 } })).toThrow(TypeError)
    expect(() => jsx("div", { children: { a: 1 } })).toThrow(/plain object/)
    expect(() => toNodes({ a: 1 })).toThrow(/plain object/)
    expect(() => jsx("div", { children: ["ok", { a: 1 }] })).toThrow(/plain object/)
    await expect(ssrHTML(() => jsx("div", { children: { a: 1 } }))).rejects.toThrow(/plain object/)
  })

  it("still renders objects with a custom toString on both sides (no regression)", async () => {
    const build = (): unknown => jsx("p", { children: { toString: () => "custom" } as never })
    expect(() => build()).not.toThrow()
    expect(await ssrHTML(build)).toBe("<p>custom</p>")
    expect(clientElement(build).textContent).toBe("custom")
  })

  it("rejects plain object children after a signal resolves to one", async () => {
    const errors: unknown[] = []
    const prev = globalThis.reportError
    globalThis.reportError = (e: unknown) => errors.push(e)
    try {
      const value = createSignal<unknown>("ok")
      const el = jsx("span", { children: value }) as HTMLElement
      expect(el.textContent).toBe("ok")
      value.set({ nope: true })
      await flush()
      expect(errors.length).toBe(1)
      expect(errors[0]).toBeInstanceOf(TypeError)
      expect(String((errors[0] as Error).message)).toMatch(/plain object/)
      // Binding stays alive after the failed render.
      value.set("recovered")
      await flush()
      expect(el.textContent).toBe("recovered")
    } finally {
      globalThis.reportError = prev
    }
  })
})

describe("innerHTML contract parity", () => {
  it("SSR emits raw innerHTML content (not an attribute) and ignores children", async () => {
    const html = await ssrHTML(() =>
      jsx("div", { class: "box", innerHTML: "<b>raw</b>", children: "ignored" }),
    )
    expect(html).toBe('<div class="box"><b>raw</b></div>')
    expect(html).not.toContain("inner-h-t-m-l")
    expect(html).not.toContain("ignored")
  })

  it("client assigns the IDL innerHTML property and ignores children", () => {
    const el = clientElement(() =>
      jsx("div", { innerHTML: "<b>raw</b>", children: "ignored" }),
    ) as HTMLElement
    expect(el.innerHTML).toBe("<b>raw</b>")
    expect(el.textContent).toBe("raw")
    expect(el.getAttribute("innerHTML")).toBeNull()
    expect(el.getAttribute("inner-h-t-m-l")).toBeNull()
  })

  it("matches string, streaming SSR and client for innerHTML", async () => {
    const tree = (): unknown =>
      jsx("div", { innerHTML: '<span data-x="1">raw</span>', children: "ignored" })
    const stringHtml = await ssrHTML(tree)
    const streamHtml = await streamToString(renderToStream(tree))
    expect(streamHtml).toBe(stringHtml)
    expect(stringHtml).toBe('<div><span data-x="1">raw</span></div>')
    const client = clientElement(tree) as HTMLElement
    expect(client.innerHTML).toBe('<span data-x="1">raw</span>')
  })

  it("treats declared innerHTML as the content slot even when nullish/false (children ignored)", async () => {
    for (const value of [null, undefined, false] as const) {
      const html = await ssrHTML(() => jsx("div", { innerHTML: value, children: "ignored" }))
      expect(html).toBe("<div></div>")
      const client = clientElement(() =>
        jsx("div", { innerHTML: value, children: "ignored" }),
      ) as HTMLElement
      expect(client.innerHTML).toBe("")
      expect(client.textContent).toBe("")
    }
  })

  it("unwraps a signal-valued innerHTML on SSR/client and updates reactively on the client", async () => {
    const content = createSignal<unknown>("<i>one</i>")
    const html = await ssrHTML(() => jsx("div", { innerHTML: content, children: "ignored" }))
    expect(html).toBe("<div><i>one</i></div>")
    expect(html).not.toContain("<!---->")
    const el = clientElement(() => jsx("div", { innerHTML: content, children: "ignored" }))
    expect(el.innerHTML).toBe("<i>one</i>")
    content.set("<b>two</b>")
    await flush()
    expect(el.innerHTML).toBe("<b>two</b>")
    expect(el.textContent).toBe("two")
  })

  it("keeps raw-text and text-escaping behavior intact alongside innerHTML", async () => {
    const scriptHtml = await ssrHTML(() => jsx("script", { innerHTML: "if (a < b) run()" }))
    expect(scriptHtml).toBe("<script>if (a < b) run()</script>")
    const guarded = await ssrHTML(() =>
      jsx("script", { innerHTML: 'x = "</script><img src=x onerror=alert(1)>"' }),
    )
    expect(guarded).not.toContain("</script><img")
    expect(guarded).toContain("<\\/script>")
    // Normal children still escape text and keep signal hydration markers.
    expect(await ssrHTML(() => jsx("p", { children: "<img>" }))).toBe("<p>&lt;img&gt;</p>")
    const count = createSignal(2)
    expect(await ssrHTML(() => jsx("p", { children: count }))).toBe("<p><!---->2</p>")
  })

  it("streaming raw-text innerHTML is guarded and unescaped like string SSR", async () => {
    const tree = (): unknown => jsx("script", { innerHTML: "if (a < b) run()" })
    expect(await streamToString(renderToStream(tree))).toBe(await ssrHTML(tree))
  })
})

describe("custom event casing parity", () => {
  it("preserves custom event casing (onMyEvent -> MyEvent) while built-ins stay lowercase", () => {
    const container = document.createElement("div")
    const seen: string[] = []
    const dispose = render(
      jsx("button", {
        onMyEvent: (e: Event) => seen.push(e.type),
        onClick: () => seen.push("click"),
        children: "go",
      }) as Node,
      container,
    )
    const el = container.querySelector("button")!
    el.dispatchEvent(new window.CustomEvent("MyEvent", { bubbles: true }))
    expect(seen).toEqual(["MyEvent"])
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    expect(seen).toEqual(["MyEvent", "click"])
    dispose()
  })

  it("preserves casing for capture variants and fires in capture order", () => {
    const container = document.createElement("div")
    const order: string[] = []
    const dispose = render(
      jsx("div", {
        onMyEventCapture: () => order.push("capture"),
        onMyEvent: () => order.push("bubble"),
        children: jsx("span", { children: "x" }),
      }) as Node,
      container,
    )
    const child = container.querySelector("span")!
    child.dispatchEvent(new window.CustomEvent("MyEvent", { bubbles: true }))
    expect(order).toEqual(["capture", "bubble"])
    dispose()
  })

  it("custom events are direct listeners (work on a bare jsx element), built-ins delegate only through render", () => {
    let custom = 0
    const bare = jsx("button", { onMyEvent: () => custom++ }) as HTMLElement
    document.body.appendChild(bare)
    try {
      bare.dispatchEvent(new window.CustomEvent("MyEvent", { bubbles: true }))
      expect(custom).toBe(1)
    } finally {
      bare.remove()
    }
  })

  it("supports signal-bound custom handlers and clears them", async () => {
    const seen: string[] = []
    const handler = createSignal<unknown>((e: Event) => seen.push(`sig:${e.type}`))
    const el = jsx("button", { onMyEvent: handler }) as HTMLElement
    document.body.appendChild(el)
    try {
      el.dispatchEvent(new window.CustomEvent("MyEvent", { bubbles: true }))
      expect(seen).toEqual(["sig:MyEvent"])
      handler.set(null)
      await flush()
      el.dispatchEvent(new window.CustomEvent("MyEvent", { bubbles: true }))
      expect(seen).toEqual(["sig:MyEvent"])
      handler.set((e: Event) => seen.push(`next:${e.type}`))
      await flush()
      el.dispatchEvent(new window.CustomEvent("MyEvent", { bubbles: true }))
      expect(seen).toEqual(["sig:MyEvent", "next:MyEvent"])
    } finally {
      el.remove()
    }
  })

  it("drops custom handlers on SSR (no attribute emitted)", async () => {
    const html = await ssrHTML(() => jsx("button", { onMyEvent: () => {}, children: "x" }))
    expect(html).toBe("<button>x</button>")
  })
})
