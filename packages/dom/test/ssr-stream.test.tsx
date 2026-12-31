/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll, afterAll } from "bun:test"
import { jsx, Style } from "../src/jsx-runtime"
import { Show, For, Suspend, NoSSR, ErrorBoundary } from "../src/flow"
import { renderToStream } from "../src/ssr-stream"
import { renderToFragment } from "../src/ssr"
import { SSRElement } from "../src/ssr-engine"
import { setSSRRuntime } from "../src/ssr-mode"
import { ssrRuntime } from "../src/ssr"
import { createSignal } from "../src/signal"

beforeAll(async () => {
  await import("./setup")
  setSSRRuntime(ssrRuntime)
})

afterAll(() => {
  setSSRRuntime(null)
})

/** Collect all chunks of a ReadableStream. */
async function streamToChunks(stream: ReadableStream<string>): Promise<string[]> {
  const chunks: string[] = []
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
  }
  return chunks
}

async function streamToString(stream: ReadableStream<string>): Promise<string> {
  return (await streamToChunks(stream)).join("")
}

/** Deferred used to hold an async boundary open deterministically. */
function deferred<T>(): PromiseWithResolvers<T> {
  return Promise.withResolvers<T>()
}

/**
 * Read one chunk that MUST already be buffered: the synchronous skeleton is
 * enqueued while `renderToStream()` is being constructed (its `start` runs
 * synchronously until the first await). The guard timeout turns a regression
 * that awaits async content before flushing the skeleton into a clear failure
 * instead of a hanging test; no assertion depends on timing.
 */
async function readBuffered(
  reader: ReadableStreamDefaultReader<string>,
  label: string,
): Promise<{ done: boolean; value?: string }> {
  return Promise.race([
    reader.read(),
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(`expected ${label} to be buffered before async content resolved`)),
        1000,
      ),
    ),
  ])
}

describe("renderToStream — 同步内容", () => {
  it("streams the same HTML as renderToFragment for a basic tree", async () => {
    const tree = () =>
      jsx("div", {
        className: "app",
        children: [jsx("h1", { children: "Hello" }), jsx("p", { children: "world" })],
      })
    const html = await streamToString(renderToStream(tree))
    expect(html).toBe(await renderToFragment(tree))
    expect(html).toBe('<div class="app"><h1>Hello</h1><p>world</p></div>')
  })

  it("escapes text and attributes in streamed markup (XSS)", async () => {
    const html = await streamToString(
      renderToStream(() =>
        jsx("div", { title: `" onmouseover="alert(1)`, children: `<img src=x onerror=alert(1)>` }),
      ),
    )
    expect(html).toBe(
      '<div title="&quot; onmouseover=&quot;alert(1)">&lt;img src=x onerror=alert(1)&gt;</div>',
    )
    // Parse it: exactly one element, one attribute, no injected image.
    const host = document.createElement("div")
    host.innerHTML = html
    expect(host.querySelectorAll("*").length).toBe(1)
    expect([...host.firstElementChild!.attributes].map(a => a.name)).toEqual(["title"])
  })

  it("renders signal children with hydration markers plus Show / For control flow", async () => {
    const count = createSignal(42)
    const items = createSignal([1, 2, 3])
    const html = await streamToString(
      renderToStream(() =>
        jsx("div", {
          children: [
            jsx("span", { children: count }),
            jsx(Show, { when: true, children: jsx("p", { children: "visible" }) }),
            jsx("ul", {
              children: jsx(For, {
                each: items,
                children: (item: number) => jsx("li", { children: String(item) }),
              }),
            }),
          ],
        }),
      ),
    )
    expect(html).toBe(
      "<div><span><!---->42</span><!--show--><p>visible</p>" +
        "<ul><!--for--><li>1</li><li>2</li><li>3</li></ul></div>",
    )
  })

  it("renders void elements without a closing tag", async () => {
    const html = await streamToString(
      renderToStream(() =>
        jsx("div", { children: [jsx("input", { disabled: true }), jsx("br", {})] }),
      ),
    )
    expect(html).toBe("<div><input disabled><br></div>")
  })

  it("passes nonce to a global <style> in streaming SSR", async () => {
    const html = await streamToString(
      renderToStream(() =>
        Style({ global: true, nonce: "stream-nonce", children: ".a { color: red }" }),
      ),
    )
    expect(html).toBe(`<style nonce="stream-nonce">.a { color: red }</style>`)
  })

  it("executes lazy components in document order and skips untaken branches", async () => {
    const order: string[] = []
    const Child = (): Node => {
      order.push("child")
      return jsx("span", { children: "c" })
    }
    const Parent = (props: { children?: unknown }): Node => {
      order.push("parent")
      return jsx("button", { children: props.children })
    }
    const html = await streamToString(
      renderToStream(() =>
        jsx("div", {
          children: [
            jsx(Parent, { children: jsx(Child, null) }),
            jsx(Show, {
              when: false,
              fallback: "off",
              children: jsx(Child, null),
            }),
          ],
        }),
      ),
    )
    expect(html).toBe("<div><button><span>c</span></button><!--show-->off</div>")
    // Show 的未取分支不求值：只有父与第一个子组件
    expect(order).toEqual(["parent", "child"])
  })

  it("ErrorBoundary renders its fallback when children throw", async () => {
    const Boom = (): Node => {
      throw new Error("boom")
    }
    const html = await streamToString(
      renderToStream(() => ErrorBoundary({ fallback: "fallback", children: () => jsx(Boom, {}) })),
    )
    expect(html).toBe("<!--error-boundary-->fallback")
  })
})

describe("renderToStream — RAW TEXT 元素", () => {
  it("renders script content verbatim with a closing-tag guard (sync)", async () => {
    const html = await streamToString(
      renderToStream(() =>
        jsx("script", {
          children: "const x = 1 < 2; if (a) {</script><img src=x onerror=alert(1)>}",
        }),
      ),
    )
    // `<` is NOT escaped (script is raw text), but `</script` is neutralized
    // so the injected closing tag stays inside the script's text.
    expect(html).toBe(
      "<script>const x = 1 < 2; if (a) {<\\/script><img src=x onerror=alert(1)>}</script>",
    )
    expect(html).not.toMatch(/<\/script><img/)
    // Parsing proves there is no live `img` element.
    const host = document.createElement("div")
    host.innerHTML = html
    expect(host.querySelector("img")).toBeNull()
    expect(host.querySelector("script")!.textContent).toContain("onerror=alert")
  })

  it("awaits a promise in raw-text content and still guards its closing tag", async () => {
    const gate = deferred<string>()
    const stream = renderToStream(() =>
      jsx("script", { type: "application/ld+json", children: gate.promise }),
    )
    const drained = streamToString(stream)
    // Resolve with a closing-tag injection attempt; the whole element is an
    // async chunk (raw-text serialization awaits its content), and the closing
    // tag inside the resolved value is neutralized.
    gate.resolve('{"x":"</script><img src=x onerror=alert(1)>"}')
    const html = await drained
    expect(html).toBe(
      '<script type="application/ld+json">{"x":"<\\/script><img src=x onerror=alert(1)>"}</script>',
    )
    expect(html).not.toMatch(/<\/script><img/)
    const host = document.createElement("div")
    host.innerHTML = html
    expect(host.querySelector("img")).toBeNull()
  })

  it("handles an array mixing sync and promise raw-text children", async () => {
    const gate = deferred<string>()
    const stream = renderToStream(() =>
      jsx("script", { children: ["var a = 1;", gate.promise, "var b = 2;"] }),
    )
    const chunksPromise = streamToChunks(stream)
    gate.resolve("</SCRIPT>")
    expect((await chunksPromise).join("")).toBe("<script>var a = 1;<\\/script>var b = 2;</script>")
  })
})

describe("renderToStream — scoped <Style>", () => {
  it("omits scoped <Style>, warns once, does not leak css, and keeps an empty <style> with nonce", async () => {
    const warnings: string[] = []
    const orig = console.warn
    console.warn = (m: unknown) => warnings.push(String(m))
    let html = ""
    try {
      html = await streamToString(
        renderToStream(() =>
          jsx("div", {
            children: [
              Style({ nonce: "stream-nonce", children: ".card { color: red }" }),
              jsx("div", { class: "card", children: "x" }),
            ],
          }),
        ),
      )
    } finally {
      console.warn = orig
    }
    // The structure matches renderToFragment (an empty <style> node keeps the
    // hydration alignment), but the scoped css was dropped rather than leaked
    // globally.
    expect(html).toBe('<div><style nonce="stream-nonce"></style><div class="card">x</div></div>')
    expect(html).not.toContain(".card { color: red }")
    expect(html).not.toMatch(/data-kiko-v\d/)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain("omitted (no effect)")
  })

  it("does not emit a scope attribute when a scoped <Style> is at the stream root", async () => {
    const warnings: string[] = []
    const orig = console.warn
    console.warn = (m: unknown) => warnings.push(String(m))
    let html = ""
    try {
      html = await streamToString(renderToStream(() => Style({ children: ".a { color: red }" })))
    } finally {
      console.warn = orig
    }
    expect(html).toBe("<style></style>")
    expect(warnings.some(w => w.includes("omitted (no effect)"))).toBe(true)
  })

  it("drops structured scope attributes carried by an SSRElement in streaming output", async () => {
    // Even if an external value carries scope metadata (internal API), the
    // streaming walker has no opening-tag retro-rewriting, so it must ignore
    // the marker chunk rather than emit a dangling/fake attribute.
    const html = await streamToString(
      renderToStream(() =>
        jsx("div", {
          children: new SSRElement("<style>[data-kiko-v9] .a{}</style>", ["data-kiko-v9"]),
        }),
      ),
    )
    expect(html).toBe("<div><style>[data-kiko-v9] .a{}</style></div>")
    expect(html).not.toMatch(/<div data-kiko-v/)
  })

  it("emits nothing for null/false children (empty chunks)", async () => {
    const html = await streamToString(
      renderToStream(() =>
        jsx("div", { children: [null, false, true, jsx("b", { children: "x" }), undefined] }),
      ),
    )
    expect(html).toBe("<div><b>x</b></div>")
    expect(await streamToString(renderToStream(() => jsx("div", { children: null })))).toBe(
      "<div></div>",
    )
  })
})

describe("renderToStream — 异步 Suspend", () => {
  it("flushes the synchronous skeleton (header + fallback) before async content resolves", async () => {
    const gate = deferred<Node>()
    const stream = renderToStream(() =>
      jsx("div", {
        children: [
          jsx("h1", { children: "Sync Header" }),
          jsx(Suspend, {
            fallback: jsx("p", { children: "loading" }),
            children: gate.promise,
          }),
        ],
      }),
    )
    const reader = stream.getReader()
    let skeleton = ""
    // Read until the whole synchronous skeleton is flushed — all of this must
    // be buffered before the promise settles.
    while (!skeleton.includes("<!--/suspend--></div>")) {
      const chunk = await readBuffered(reader, "suspense fallback skeleton")
      if (chunk.done) break
      skeleton += chunk.value
    }
    expect(skeleton).toContain("<div><h1>Sync Header</h1><!--suspend--><!--suspend-fallback:")
    expect(skeleton).toContain("<p>loading</p><!--/suspend-fallback--><!--/suspend--></div>")
    expect(skeleton).not.toContain("<p>loaded</p>")

    // Late content arrives as a <template> plus its replacement <script>.
    gate.resolve(jsx("p", { children: "loaded" }))
    let rest = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      rest += value
    }
    expect(rest).toContain("<template data-kiko-suspend=")
    expect(rest).toContain("<p>loaded</p></template>")
    expect(rest).toContain("data-kiko-suspend-apply")
  })

  it("does not block synchronous content after an async boundary", async () => {
    const gate = deferred<Node>()
    const stream = renderToStream(() =>
      jsx("div", {
        children: [
          jsx(Suspend, { fallback: "wait", children: gate.promise }),
          jsx("footer", { children: "after" }),
        ],
      }),
    )
    const reader = stream.getReader()
    let first = ""
    while (!first.includes("<footer>after</footer>")) {
      const chunk = await readBuffered(reader, "footer after async boundary")
      if (chunk.done) break
      first += chunk.value
    }
    expect(first).toContain("wait<!--/suspend-fallback-->")
    expect(first).toContain("<footer>after</footer>")
    expect(first).not.toContain("<p>late</p>")
    gate.resolve(jsx("p", { children: "late" }))
    await reader.cancel()
  })

  it("renders fallback and reports the error when a promise rejects (stream still closes cleanly)", async () => {
    const reported: unknown[] = []
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const html = await streamToString(
        renderToStream(() =>
          jsx(Suspend, {
            fallback: jsx("p", { children: "load failed" }),
            children: Promise.reject(new Error("boom")),
          }),
        ),
      )
      expect(html).toContain("<!--suspend--><!--suspend-fallback:")
      expect(html).toContain("<p>load failed</p><!--/suspend-fallback--><!--/suspend-->")
      // The late template replaces the fallback with the fallback markup again.
      expect(html).toContain("<template data-kiko-suspend=")
      expect(html).toContain("<p>load failed</p></template>")
      expect(reported).toHaveLength(1)
      expect((reported[0] as Error).message).toBe("boom")
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })

  it("renders fallback when any promise in an array rejects", async () => {
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = () => {}
    try {
      const html = await streamToString(
        renderToStream(() =>
          jsx(Suspend, {
            fallback: "load failed",
            children: [Promise.resolve("fine"), Promise.reject(new Error("boom"))],
          }),
        ),
      )
      expect(html).toContain("<!--suspend--><!--suspend-fallback:")
      expect(html).toContain("load failed<!--/suspend-fallback--><!--/suspend-->")
      expect(html).toContain("<template data-kiko-suspend=")
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })

  it("keeps the header and footer buffered while a nested inner Suspense resolves", async () => {
    // Two Suspense boundaries resolve in reverse creation order; each gets its
    // own template + id, so each replace script targets its own fallback.
    const inner = deferred<Node>()
    const stream = renderToStream(() =>
      jsx("div", {
        children: [
          jsx(Suspend, { fallback: jsx("i", { children: "first-fb" }), children: inner.promise }),
          jsx("footer", { children: "tail" }),
        ],
      }),
    )
    const reader = stream.getReader()
    let skeleton = ""
    while (!skeleton.includes("<footer>tail</footer>")) {
      const chunk = await readBuffered(reader, "footer after first suspense")
      if (chunk.done) break
      skeleton += chunk.value
    }
    expect(skeleton).toContain("<i>first-fb</i>")
    inner.resolve(jsx("b", { children: "first" }))
    let rest = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      rest += value
    }
    expect(rest).toContain("<template data-kiko-suspend=")
    expect(rest).toContain("<b>first</b></template>")
    expect((rest.match(/data-kiko-suspend="/g) ?? []).length).toBe(1)
  })

  it("nested Suspense inside late content: the outer template preserves the inner boundary markers", async () => {
    const innerGate = deferred<Node>()
    const outerGate = deferred<Node>()
    const stream = renderToStream(() =>
      jsx("div", {
        children: jsx(Suspend, {
          fallback: jsx("i", { children: "outer-fb" }),
          children: outerGate.promise.then(() =>
            jsx("div", {
              children: jsx(Suspend, {
                fallback: jsx("i", { children: "inner-fb" }),
                children: innerGate.promise,
              }),
            }),
          ),
        }),
      }),
    )
    innerGate.resolve(jsx("span", { children: "inner" }))
    outerGate.resolve(jsx("div", { children: "placeholder" }))
    const html = await streamToString(stream)
    // First paint only shows the outer fallback.
    expect(html).toContain("<i>outer-fb</i>")
    // The outer late template inlines the inner final content and keeps the
    // inner `<!--suspend-->...<!--/suspend-->` alignment markers.
    expect(html).toMatch(
      /<template data-kiko-suspend="\d+"><div><!--suspend--><span>inner<\/span><!--\/suspend--><\/div><\/template>/,
    )
    // Inner fallback never reaches the first paint.
    expect(html).not.toContain("inner-fb</i>")
  })

  it("late content may contain nested promises and empty values without emitting stray markup", async () => {
    const html = await streamToString(
      renderToStream(() =>
        jsx("div", {
          children: jsx(Suspend, {
            fallback: "fb",
            children: Promise.resolve([
              null,
              false,
              Promise.resolve(jsx("b", { children: "async-late" })),
            ]),
          }),
        }),
      ),
    )
    expect(html).toContain("<template data-kiko-suspend=")
    expect(html).toContain("<b>async-late</b></template>")
    // Two null/false items produce no elements in the template (the replace
    // script legitimately mentions `null`, so inspect the template content).
    const template = /<template data-kiko-suspend="\d+">([\s\S]*?)<\/template>/.exec(html)
    expect(template?.[1]).toBe("<b>async-late</b>")
  })

  it("resolving late content to nothing yields an empty template", async () => {
    const html = await streamToString(
      renderToStream(() =>
        jsx("div", {
          children: jsx(Suspend, { fallback: "fb", children: Promise.resolve(null) }),
        }),
      ),
    )
    expect(html).toContain("<template data-kiko-suspend=")
    expect(html).toContain("></template>")
    expect(html).toContain("<!--suspend-fallback:")
  })

  it("drops a scope marker carried by an SSRElement in late Suspense content", async () => {
    const html = await streamToString(
      renderToStream(() =>
        jsx("div", {
          children: jsx(Suspend, {
            fallback: "fb",
            children: Promise.resolve(new SSRElement("<b>x</b>", ["data-kiko-v9"])),
          }),
        }),
      ),
    )
    expect(html).toContain("<template data-kiko-suspend=")
    expect(html).toContain("<b>x</b></template>")
    expect(html).not.toContain("data-kiko-v9")
  })
})

describe("renderToStream — abort / cancel / error", () => {
  it("abort while suspended errors the stream with the abort reason and emits no late content", async () => {
    const ac = new AbortController()
    const gate = deferred<Node>()
    const stream = renderToStream(
      () =>
        jsx("div", {
          children: jsx(Suspend, {
            fallback: jsx("p", { children: "..." }),
            children: gate.promise,
          }),
        }),
      { signal: ac.signal },
    )
    const chunks: string[] = []
    const drained = (async () => {
      const reader = stream.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value)
      }
    })()
    // Wait for the skeleton (fallback) to be flushed, then abort before the
    // promise resolves.
    await Promise.resolve()
    await Promise.resolve()
    ac.abort(new Error("client gone"))
    await expect(drained).rejects.toThrow("client gone")
    const html = chunks.join("")
    expect(html).toContain("<!--suspend-->")
    expect(html).not.toContain("late")
    gate.resolve(jsx("p", { children: "late" }))
    await Promise.resolve()
  })

  it("aborts with the default reason when no reason is supplied", async () => {
    const ac = new AbortController()
    const gate = deferred<Node>()
    const stream = renderToStream(() => jsx("div", { children: gate.promise }), {
      signal: ac.signal,
    })
    const reader = stream.getReader()
    expect((await readBuffered(reader, "div opening tag")).value).toBe("<div>")
    ac.abort()
    // No explicit reason: the DOM's default AbortError is used, not a silent
    // truncation.
    await expect(reader.read()).rejects.toMatchObject({ name: "AbortError" })
    gate.resolve(jsx("p", { children: "x" }))
  })

  it("a pre-aborted signal errors immediately without running the component", async () => {
    const ac = new AbortController()
    ac.abort(new Error("pre-aborted"))
    let ran = false
    const stream = renderToStream(
      () => {
        ran = true
        return jsx("p", { children: "never" })
      },
      { signal: ac.signal },
    )
    await expect(stream.getReader().read()).rejects.toThrow("pre-aborted")
    expect(ran).toBe(false)
  })

  it("completes normally when the signal never aborts; aborting after close is harmless", async () => {
    const ac = new AbortController()
    const stream = renderToStream(() => jsx("p", { children: "ok" }), { signal: ac.signal })
    expect(await streamToString(stream)).toBe("<p>ok</p>")
    // The listener must have been removed — aborting a closed stream is a no-op.
    ac.abort(new Error("too late"))
    await Promise.resolve()
  })

  it("aborting a parked async leaf (non-Suspend) rejects with the reason", async () => {
    const ac = new AbortController()
    const gate = deferred<string>()
    const stream = renderToStream(() => jsx("div", { children: gate.promise }), {
      signal: ac.signal,
    })
    const reader = stream.getReader()
    expect((await readBuffered(reader, "div opening tag")).value).toBe("<div>")
    ac.abort(new Error("aborted-async-leaf"))
    await expect(reader.read()).rejects.toThrow("aborted-async-leaf")
    gate.resolve("late")
  })

  it("cancelling the stream while a Suspend is pending stops output without erroring", async () => {
    const gate = deferred<Node>()
    const stream = renderToStream(() =>
      jsx("div", {
        children: jsx(Suspend, {
          fallback: jsx("p", { children: "wait" }),
          children: gate.promise,
        }),
      }),
    )
    const reader = stream.getReader()
    let first = ""
    while (!first.includes("<!--suspend-->")) {
      const chunk = await readBuffered(reader, "suspense skeleton")
      if (chunk.done) break
      first += chunk.value
    }
    expect(first).toContain("<!--suspend-->")
    await reader.cancel("gone")
    // After cancel the stream is done; the pending content must not be emitted.
    const after = await reader.read()
    expect(after.done).toBe(true)
    gate.resolve(jsx("p", { children: "late" }))
    await Promise.resolve()
  })

  it("propagates a synchronous render error to the consumer", async () => {
    const stream = renderToStream(() => {
      throw new Error("render boom")
    })
    await expect(stream.getReader().read()).rejects.toThrow("render boom")
  })

  it("propagates a rejected async leaf (outside Suspend) to the consumer", async () => {
    const stream = renderToStream(() =>
      jsx("div", { children: Promise.reject(new Error("async boom")) }),
    )
    const reader = stream.getReader()
    // The opening tag may flush first; the rejection surfaces on the next read.
    const chunks: string[] = []
    await expect(
      (async () => {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          chunks.push(value)
        }
      })(),
    ).rejects.toThrow("async boom")
    expect(chunks.join("")).toBe("<div>")
  })

  it("restores the SSR runtime after an error so subsequent renders work", async () => {
    const bad = renderToStream(() => {
      throw new Error("boom")
    })
    await expect(bad.getReader().read()).rejects.toThrow("boom")
    expect(await renderToFragment(() => jsx("p", { children: "next" }))).toBe("<p>next</p>")
  })
})

describe("renderToStream — NoSSR 抠洞", () => {
  it("emits only the skeleton and never executes children", async () => {
    let invoked = false
    const html = await streamToString(
      renderToStream(() =>
        jsx(NoSSR, {
          fallback: jsx("p", { children: "骨架屏" }),
          children: () => {
            invoked = true
            return jsx("p", { children: "real" })
          },
        }),
      ),
    )
    expect(html).toBe("<!--nossr--><p>骨架屏</p>")
    expect(invoked).toBe(false)
  })
})

describe("renderToStream — replacement script execution", () => {
  it("replaces the fallback in place, then removes the template and script", async () => {
    const html = await streamToString(
      renderToStream(() =>
        jsx("div", {
          children: jsx(Suspend, {
            fallback: jsx("p", { children: "loading" }),
            children: Promise.resolve(jsx("section", { children: "loaded" })),
          }),
        }),
      ),
    )
    // Simulate browser parsing (innerHTML does not execute scripts): the
    // fallback section, the late <template>, and the apply <script> are all
    // present in the parsed DOM before the script runs.
    const holder = document.createElement("div")
    holder.innerHTML = html
    const scripts = Array.from(holder.querySelectorAll("script[data-kiko-suspend-apply]"))
    expect(scripts.length).toBe(1)
    expect(holder.querySelector("template[data-kiko-suspend]")).not.toBeNull()
    expect(holder.textContent).toContain("loading")

    document.body.appendChild(holder)
    try {
      for (const script of scripts) {
        new Function(script.textContent ?? "")()
      }
      expect(holder.textContent).not.toContain("loading")
      expect(holder.textContent).toContain("loaded")
      expect(holder.querySelector("template[data-kiko-suspend]")).toBeNull()
      expect(holder.querySelector("script[data-kiko-suspend-apply]")).toBeNull()
    } finally {
      holder.remove()
    }
  })

  it("the replace script is idempotent when the fallback section is already gone", async () => {
    const html = await streamToString(
      renderToStream(() =>
        jsx("div", {
          children: jsx(Suspend, {
            fallback: jsx("p", { children: "loading" }),
            children: Promise.resolve(jsx("section", { children: "loaded" })),
          }),
        }),
      ),
    )
    const holder = document.createElement("div")
    holder.innerHTML = html
    // Remove the fallback markers, simulating an outer replacement that
    // already swapped this region.
    for (const n of Array.from(holder.childNodes)) {
      if (n.nodeType === Node.COMMENT_NODE) holder.removeChild(n)
    }
    document.body.appendChild(holder)
    try {
      const script = holder.querySelector("script[data-kiko-suspend-apply]")!
      // The script must clean up its own template/script and not throw.
      expect(() => new Function(script.textContent ?? "")()).not.toThrow()
      expect(holder.querySelector("template[data-kiko-suspend]")).toBeNull()
      expect(holder.querySelector("script[data-kiko-suspend-apply]")).toBeNull()
      expect(holder.textContent).not.toContain("loading")
    } finally {
      holder.remove()
    }
  })
})

describe("renderToStream — D3 control-flow thunks and accessors", () => {
  it("accepts a Suspend children thunk (called once) in stream mode", async () => {
    let calls = 0
    const html = await streamToString(
      renderToStream(() =>
        Suspend({
          fallback: "loading",
          children: () => {
            calls++
            return Promise.resolve(jsx("b", { children: "done" }))
          },
        }),
      ),
    )
    expect(calls).toBe(1)
    expect(html).toContain("<!--suspend-->")
    expect(html).toContain("<b>done</b>")
  })

  it("evaluates a Suspend fallback thunk once even when the promise rejects", async () => {
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = () => {}
    let fallbackCalls = 0
    try {
      const html = await streamToString(
        renderToStream(() =>
          Suspend({
            fallback: () => {
              fallbackCalls++
              return jsx("p", { children: "loading" })
            },
            children: Promise.reject(new Error("boom")),
          }),
        ),
      )
      expect(html).toContain("<p>loading</p><!--/suspend-fallback-->")
      expect(html).toContain("<template data-kiko-suspend=")
      expect(fallbackCalls).toBe(1)
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })

  it("keyed For direct item/index bindings stream the same signal markers", async () => {
    const html = await streamToString(
      renderToStream(() =>
        For({
          each: ["a", "b"],
          getKey: item => item,
          children: (item, index) => jsx("li", { children: [item, ":", index] }),
        }),
      ),
    )
    expect(html).toBe(`<!--for--><li><!---->a:<!---->0</li><li><!---->b:<!---->1</li>`)
  })

  it("Show passes the falsy condition to a function fallback in stream mode", async () => {
    const html = await streamToString(
      renderToStream(() =>
        Show({
          when: false,
          children: "on",
          fallback: (v: unknown) => jsx("i", { children: `off:${String(v)}` }),
        }),
      ),
    )
    expect(html).toBe(`<!--show--><i>off:false</i>`)
  })
})

describe("renderToStream — 嵌套 async 与流式 ErrorBoundary 限制", () => {
  it("flushes fallback for an async component nested in an element under Suspend", async () => {
    const gate = deferred<Node>()
    const Async = async (): Promise<Node> => gate.promise
    const stream = renderToStream(() =>
      jsx("div", {
        children: [
          jsx("h1", { children: "Sync Header" }),
          jsx(Suspend, {
            fallback: jsx("p", { children: "nested-fb" }),
            children: jsx("div", { children: jsx(Async, {}) }),
          }),
        ],
      }),
    )
    const reader = stream.getReader()
    let skeleton = ""
    while (!skeleton.includes("<!--/suspend--></div>")) {
      const chunk = await readBuffered(reader, "nested async fallback skeleton")
      if (chunk.done) break
      skeleton += chunk.value
    }
    expect(skeleton).toContain("<div><h1>Sync Header</h1><!--suspend--><!--suspend-fallback:")
    expect(skeleton).toContain("<p>nested-fb</p><!--/suspend-fallback--><!--/suspend--></div>")
    expect(skeleton).not.toContain("<span>nested</span>")
    gate.resolve(jsx("span", { children: "nested" }))
    let rest = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      rest += value
    }
    expect(rest).toContain("<template data-kiko-suspend=")
    expect(rest).toContain("<div><span>nested</span></div></template>")
  })

  it("renders fallback when a nested async component rejects", async () => {
    const reported: unknown[] = []
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const gate = deferred<Node>()
      const Async = async (): Promise<Node> => gate.promise
      const pending = streamToString(
        renderToStream(() =>
          jsx(Suspend, {
            fallback: "nested-fb",
            children: jsx("div", { children: jsx(Async, {}) }),
          }),
        ),
      )
      gate.reject(new Error("nested boom"))
      const html = await pending
      expect(html).toContain("nested-fb<!--/suspend-fallback-->")
      expect(html).toContain("<template data-kiko-suspend=")
      expect(html).toContain("nested-fb</template>")
      expect(reported.length).toBe(1)
      expect((reported[0] as Error).message).toBe("nested boom")
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })

  it("keeps the Suspend fallback for an async error inside ErrorBoundary (streaming limitation)", async () => {
    // 流式内容已 flush 后无法回滚到 boundary fallback；保留 Suspend fallback 并
    // 上报错误（字符串模式会走 ErrorBoundary fallback，见 ssr.test.tsx）。
    const reported: unknown[] = []
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      let boundaryErrors = 0
      const gate = deferred<Node>()
      const Async = async (): Promise<Node> => gate.promise
      const pending = streamToString(
        renderToStream(() =>
          jsx(ErrorBoundary, {
            fallback: "boundary-fb",
            onError: () => {
              boundaryErrors++
            },
            children: () =>
              jsx(Suspend, {
                fallback: "nested-fb",
                children: jsx("div", { children: jsx(Async, {}) }),
              }),
          }),
        ),
      )
      gate.reject(new Error("stream boom"))
      const html = await pending
      expect(html).toContain("nested-fb<!--/suspend-fallback-->")
      expect(html).not.toContain("boundary-fb")
      expect(boundaryErrors).toBe(0)
      expect(reported.length).toBe(1)
      expect((reported[0] as Error).message).toBe("stream boom")
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })
})
