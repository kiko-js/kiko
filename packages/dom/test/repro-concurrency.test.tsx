/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "bun:test"
import { jsx } from "../src/jsx-runtime"
import { Suspend } from "../src/flow"
import { createSignal } from "../src/signal"
import { renderToFragment, ssrRuntime } from "../src/ssr"
import { renderToStream } from "../src/ssr-stream"
import { renderToPage, renderToStreamPage } from "../src/ssr-page"
import { setSSRRuntime } from "../src/ssr-mode"
import { withSSRScope } from "../src/ssr-scope"
import {
  isCapturing,
  serializeSignals,
  startSignalCapture,
  stopSignalCapture,
} from "../src/signal-serialize"

/**
 * Request-scoped SSR isolation (`withSSRScope`).
 *
 * The SSR runtime slot, signal capture state and lazy-realization cache are
 * process-level state. Concurrent requests (two HTTP handlers interleaving at
 * `await`) must each see only their own slot; otherwise request A's signal
 * values leak into request B's embedded state script. These tests use real
 * request entry points (`renderToPage` / `renderToStreamPage` / `renderToStream`
 * inside `withSSRScope`) with gates that force the interleaving, rather than
 * relying on timing.
 */

beforeAll(() => {
  setSSRRuntime(ssrRuntime)
})

afterEach(() => {
  // Every test must leave the process-level fallback slot clean for the next
  // file: a leaked capture session would silently record unrelated signals.
  if (isCapturing()) stopSignalCapture()
})

afterAll(() => {
  setSSRRuntime(null)
})

/** Drain a stream to a single string. */
async function drain(stream: ReadableStream<string>): Promise<string> {
  const reader = stream.getReader()
  let html = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    html += value
  }
  return html
}

describe("SSR request scopes — concurrent page renders", () => {
  it("two concurrent renderToPage requests each embed only their own signals", async () => {
    const gateA = Promise.withResolvers<void>()
    const gateB = Promise.withResolvers<void>()

    const pageA = renderToPage(async () => {
      // Signal created before the await (capture slot A, position 0).
      const early = createSignal("A-early")
      await gateA.promise
      // Signal created after the await, while request B is also in flight.
      const late = createSignal("A-late")
      return jsx("div", { children: [early, jsx("span", { children: late })] })
    })
    const pageB = renderToPage(async () => {
      await gateB.promise
      const secret = createSignal("B-secret")
      return jsx("p", { children: secret })
    })

    // Let A reach its await, then let B run its whole render while A is parked.
    await Promise.resolve()
    gateB.resolve()
    await Promise.resolve()
    gateA.resolve()
    const [a, b] = await Promise.all([pageA, pageB])

    expect(a.html).toBe("<div><!---->A-early<span><!---->A-late</span></div>")
    expect(b.html).toBe("<p><!---->B-secret</p>")

    // The payloads are the user-visible output: no cross-request leakage.
    expect(a.stateScript).toContain('{"v":1,"s":["A-early","A-late"]}')
    expect(a.stateScript).not.toContain("B-secret")
    expect(b.stateScript).toContain('{"v":1,"s":["B-secret"]}')
    expect(b.stateScript).not.toContain("A-early")
    expect(b.stateScript).not.toContain("A-late")

    // Each request's capture window closes when its page resolves.
    expect(isCapturing()).toBe(false)
  })

  it("two concurrent renderToStreamPage requests keep stream state scripts separate", async () => {
    const gateA = Promise.withResolvers<void>()
    const gateB = Promise.withResolvers<void>()

    const streamA = renderToStreamPage(async () => {
      const early = createSignal("stream-A-early")
      await gateA.promise
      const late = createSignal("stream-A-late")
      return jsx("div", { children: [early, late] })
    })
    const streamB = renderToStreamPage(async () => {
      await gateB.promise
      return jsx("section", { children: createSignal("stream-B") })
    })

    const drainA = drain(streamA)
    const drainB = drain(streamB)
    // Interleave completion in the opposite order of creation.
    gateB.resolve()
    await Promise.resolve()
    gateA.resolve()
    const [htmlA, htmlB] = await Promise.all([drainA, drainB])

    expect(htmlA).toContain("<!---->stream-A-early<!---->stream-A-late")
    expect(htmlB).toContain("<!---->stream-B")
    expect(htmlA).toContain('{"v":1,"s":["stream-A-early","stream-A-late"]}')
    expect(htmlA).not.toContain("stream-B")
    expect(htmlB).toContain('{"v":1,"s":["stream-B"]}')
    expect(htmlB).not.toContain("stream-A")
    // The state script is the last thing each stream emits.
    expect(htmlA.endsWith("</script>")).toBe(true)
    expect(htmlB.endsWith("</script>")).toBe(true)
    expect(isCapturing()).toBe(false)
  })
})

describe("SSR request scopes — overlapping stream and fragment renders", () => {
  it("a stream parked on an async boundary does not corrupt a concurrent fragment render", async () => {
    const gate = Promise.withResolvers<void>()
    const stream = withSSRScope(() =>
      renderToStream(async () => {
        await gate.promise
        return jsx("p", { children: "stream" })
      }),
    )
    const drained = drain(stream)
    // The stream is inside its render window (awaiting the gate) and has
    // swapped in the streaming SSR runtime. A separate request renders in its
    // own scope concurrently.
    const fragment = await withSSRScope(async () => {
      const signal = createSignal("fragment")
      return renderToFragment(() => jsx("p", { children: signal }))
    })
    expect(fragment).toBe("<p><!---->fragment</p>")

    gate.resolve()
    const html = await drained
    expect(html).toContain("<p>stream</p>")
    // A second standalone render after the stream finishes must still work
    // (the streaming runtime slot was restored, not left swapped in).
    expect(await withSSRScope(() => renderToFragment(() => jsx("p", { children: "after" })))).toBe(
      "<p>after</p>",
    )
  })

  it("signal capture inside a scoped request stays scoped between two interleaved fragments", async () => {
    const gateA = Promise.withResolvers<void>()
    const renderA = withSSRScope(async () => {
      startSignalCapture()
      try {
        await renderToFragment(async () => {
          await gateA.promise
          return jsx("p", { children: createSignal("A-secret") })
        })
        return serializeSignals()
      } finally {
        stopSignalCapture()
      }
    })
    const renderB = withSSRScope(async () => {
      startSignalCapture()
      try {
        await renderToFragment(() => jsx("p", { children: createSignal("B-secret") }))
        return serializeSignals()
      } finally {
        stopSignalCapture()
      }
    })

    // B completes its whole render while A is parked on its await.
    const jsonB = await renderB
    expect(jsonB).toBe('{"v":1,"s":["B-secret"]}')

    gateA.resolve()
    const jsonA = await renderA
    expect(jsonA).toBe('{"v":1,"s":["A-secret"]}')
    expect(jsonB).not.toContain("A-secret")
    expect(jsonA).not.toContain("B-secret")
    expect(isCapturing()).toBe(false)
  })

  it("nested scopes inherit the outer capture session (signals in nested render land in the outer payload)", async () => {
    const payload = await withSSRScope(async () => {
      startSignalCapture()
      try {
        const outer = createSignal("outer")
        // A nested scope is part of the same request: same runtime and capture
        // slot, so component signals created inside still belong to the page.
        const inner = await withSSRScope(async () => {
          return createSignal("inner")
        })
        return serializeSignals() + `|${String(outer.get())}|${String(inner.get())}`
      } finally {
        stopSignalCapture()
      }
    })
    expect(payload).toBe('{"v":1,"s":["outer","inner"]}|outer|inner')
  })

  it("a Suspense boundary inside a scoped stream does not capture the next request's signals", async () => {
    const gate = Promise.withResolvers<void>()
    const stream = withSSRScope(() =>
      renderToStream(() =>
        jsx("div", {
          children: jsx(Suspend, {
            fallback: jsx("p", { children: "wait" }),
            children: gate.promise.then(() => jsx("p", { children: "late" })),
          }),
        }),
      ),
    )
    const drained = drain(stream)
    // While the stream is parked, render an independent scoped fragment with
    // its own capture window.
    const other = await withSSRScope(async () => {
      startSignalCapture()
      try {
        const html = await renderToFragment(() => jsx("p", { children: createSignal("other") }))
        return { html, json: serializeSignals() }
      } finally {
        stopSignalCapture()
      }
    })
    expect(other.html).toBe("<p><!---->other</p>")
    expect(other.json).toBe('{"v":1,"s":["other"]}')

    gate.resolve()
    const html = await drained
    expect(html).toContain("<p>late</p>")
    expect(html).not.toContain("other")
    expect(isCapturing()).toBe(false)
  })
})
