import "./setup"
import { describe, it, expect, beforeEach } from "bun:test"
import { createRouter } from "../src/router"
import { createMemoryHistory } from "../src/history"
import {
  installRouterHead,
  mergeHeads,
  normalizeHead,
  renderHead,
  renderRouterDataScript,
  renderRouterDataScriptFromData,
  serializeRouterData,
} from "../src/head"
import type { HeadDescriptor, RouterHydrationData } from "../src/types"

function flushMicrotasks(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

/** Remove every head element the tests may have injected, leaving a clean baseline. */
function resetDocumentHead(title = "Base"): void {
  document.title = title
  for (const el of Array.from(document.head.querySelectorAll("meta, link"))) {
    el.remove()
  }
}

describe("normalizeHead", () => {
  it("maps a plain string to a title descriptor", () => {
    expect(normalizeHead("About us")).toEqual({ title: "About us" })
  })

  it("passes a descriptor through unchanged", () => {
    const descriptor: HeadDescriptor = { title: "x", meta: [{ name: "a", content: "b" }] }
    expect(normalizeHead(descriptor)).toBe(descriptor)
  })

  it("maps all absent variants to null", () => {
    expect(normalizeHead(null)).toBeNull()
    expect(normalizeHead(undefined)).toBeNull()
    // An empty title string carries no head information and must not render
    // an empty <title> tag (the caller treats it as "no head").
    expect(normalizeHead("")).toBeNull()
  })
})

describe("mergeHeads", () => {
  it("returns the parent when the child has no head", () => {
    const parent: HeadDescriptor = { title: "Parent", meta: [{ name: "a", content: "1" }] }
    expect(mergeHeads(parent, null)).toBe(parent)
    expect(mergeHeads(parent, undefined)).toBe(parent)
  })

  it("clones the child when there is no parent so later edits do not leak", () => {
    const child: HeadDescriptor = { title: "Child", links: [{ rel: "canonical", href: "/c" }] }
    const merged = mergeHeads(null, child)
    expect(merged).toEqual(child)
    expect(merged).not.toBe(child)
    merged!.meta = [{ name: "added", content: "x" }]
    expect(child.meta).toBeUndefined()
  })

  it("lets the child title override the parent while inheriting meta/links", () => {
    const parent: HeadDescriptor = {
      title: "Parent",
      meta: [{ name: "description", content: "parent" }],
      links: [{ rel: "icon", href: "/favicon.ico" }],
    }
    const child: HeadDescriptor = {
      title: "Child",
      meta: [{ name: "description", content: "child" }],
      links: [{ rel: "canonical", href: "/child" }],
    }
    expect(mergeHeads(parent, child)).toEqual({
      title: "Child",
      meta: [
        { name: "description", content: "parent" },
        { name: "description", content: "child" },
      ],
      links: [
        { rel: "icon", href: "/favicon.ico" },
        { rel: "canonical", href: "/child" },
      ],
    })
  })

  it("keeps the parent title when the child only contributes meta", () => {
    expect(
      mergeHeads({ title: "Parent" }, { meta: [{ name: "robots", content: "noindex" }] }),
    ).toEqual({
      title: "Parent",
      meta: [{ name: "robots", content: "noindex" }],
    })
  })

  it("omits empty meta/links arrays and handles a child with no title", () => {
    expect(mergeHeads({ meta: [] }, { links: [] })).toEqual({})
    expect(mergeHeads(null, {})).toEqual({})
  })
})

describe("renderHead", () => {
  it("renders nothing for absent heads", () => {
    expect(renderHead(null)).toBe("")
    expect(renderHead(undefined)).toBe("")
    expect(renderHead({})).toBe("")
  })

  it("renders title, meta and links in order", () => {
    const html = renderHead({
      title: "Docs",
      meta: [
        { name: "description", content: "All docs" },
        { name: "robots", content: "index" },
      ],
      links: [{ rel: "canonical", href: "/docs" }],
    })
    expect(html).toBe(
      '<title>Docs</title><meta name="description" content="All docs"><meta name="robots" content="index"><link rel="canonical" href="/docs">',
    )
  })

  it("escapes markup in titles and attributes (no tag injection)", () => {
    const html = renderHead({
      title: `</title><script>alert("x") & 'y'</script>`,
      meta: [{ name: "description", content: `"><img src=x onerror=alert(1)>` }],
      links: [{ rel: "canonical", href: `/a?b=1&c="2"` }],
    })
    // Raw angle brackets/quotes from data must never reach the HTML as markup.
    expect(html).not.toContain("<script>")
    expect(html).not.toContain("<img")
    expect(html).toContain(
      "<title>&lt;/title&gt;&lt;script&gt;alert(&quot;x&quot;) &amp; &#39;y&#39;&lt;/script&gt;</title>",
    )
    expect(html).toContain('content="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"')
    expect(html).toContain('href="/a?b=1&amp;c=&quot;2&quot;"')
  })

  it("skips attributes whose value is undefined/null at runtime", () => {
    const html = renderHead({
      meta: [{ name: "description", content: undefined as unknown as string }],
    })
    expect(html).toBe('<meta name="description">')
  })

  it("accepts a router-like object and renders its live head signal", async () => {
    const router = createRouter({
      history: createMemoryHistory("/a"),
      routes: [
        { path: "/a", head: { title: "A" }, component: () => document.createTextNode("a") },
        {
          path: "/b",
          head: () => "B",
          loader: () => "data",
          component: () => document.createTextNode("b"),
        },
      ],
    })
    await router.ready
    expect(renderHead(router)).toBe("<title>A</title>")
    await router.navigate("/b")
    expect(renderHead(router)).toBe("<title>B</title>")
    // A router whose head is unset renders empty instead of throwing.
    const empty = createRouter({
      history: createMemoryHistory("/"),
      routes: [{ path: "/", component: () => document.createTextNode("x") }],
    })
    await empty.ready
    expect(renderHead(empty)).toBe("")
    router.dispose()
    empty.dispose()
  })
})

describe("installRouterHead (client document.head adoption)", () => {
  beforeEach(() => {
    resetDocumentHead("Base title")
  })

  it("writes the router head into the document and cleans up on dispose", async () => {
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [
        {
          path: "/",
          head: {
            title: "Home",
            meta: [{ name: "description", content: "home desc" }],
            links: [{ rel: "canonical", href: "/" }],
          },
          component: () => document.createTextNode("home"),
        },
        {
          path: "/about",
          head: { title: "About", meta: [{ name: "description", content: "about desc" }] },
          component: () => document.createTextNode("about"),
        },
      ],
    })
    await router.ready
    const stop = installRouterHead(router)
    await flushMicrotasks()

    expect(document.title).toBe("Home")
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute("content")).toBe(
      "home desc",
    )
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe("/")

    // Navigating replaces the managed nodes instead of accumulating stale ones.
    await router.navigate("/about")
    await flushMicrotasks()
    expect(document.title).toBe("About")
    expect(document.head.querySelectorAll('meta[name="description"]').length).toBe(1)
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute("content")).toBe(
      "about desc",
    )
    expect(document.head.querySelector('link[rel="canonical"]')).toBeNull()

    stop()
    // Cleanup removes everything it created and restores the mount-time title.
    expect(document.title).toBe("Base title")
    expect(document.head.querySelector('meta[name="description"]')).toBeNull()
    router.dispose()
  })

  it("adopts SSR-rendered tags instead of duplicating them (hydration)", async () => {
    // Server output already placed these in <head>; client adoption must find
    // and reuse them so a hydrating page has one meta, not two.
    const meta = document.createElement("meta")
    meta.setAttribute("name", "description")
    meta.setAttribute("content", "ssr desc")
    document.head.appendChild(meta)
    const link = document.createElement("link")
    link.setAttribute("rel", "canonical")
    link.setAttribute("href", "/doc")
    document.head.appendChild(link)

    const router = createRouter({
      history: createMemoryHistory("/doc"),
      routes: [
        {
          path: "/doc",
          head: {
            title: "Doc",
            meta: [{ name: "description", content: "ssr desc" }],
            links: [{ rel: "canonical", href: "/doc" }],
          },
          component: () => document.createTextNode("doc"),
        },
      ],
    })
    await router.ready
    const stop = installRouterHead(router)
    await flushMicrotasks()

    expect(document.title).toBe("Doc")
    expect(Array.from(document.head.querySelectorAll('meta[name="description"]'))).toEqual([meta])
    expect(Array.from(document.head.querySelectorAll('link[rel="canonical"]'))).toEqual([link])

    // An SSR tag with extra attributes does not match the descriptor, so a
    // fresh matching tag is created rather than adopting a foreign element.
    const foreign = document.createElement("meta")
    foreign.setAttribute("name", "robots")
    foreign.setAttribute("content", "noindex")
    foreign.setAttribute("data-from", "other-app")
    document.head.appendChild(foreign)
    const router2 = createRouter({
      history: createMemoryHistory("/doc"),
      routes: [
        {
          path: "/doc",
          head: { meta: [{ name: "robots", content: "noindex" }] },
          component: () => document.createTextNode("doc"),
        },
      ],
    })
    await router2.ready
    const stop2 = installRouterHead(router2)
    await flushMicrotasks()
    const robots = document.head.querySelectorAll('meta[name="robots"]')
    expect(robots.length).toBe(2)
    expect(Array.from(robots)).toContain(foreign)
    expect(Array.from(robots).some(el => el.getAttribute("data-from") === null)).toBe(true)

    stop2()
    expect(document.head.querySelector('meta[name="robots"]')).toBe(foreign)
    stop()
    expect(document.head.querySelectorAll('meta[name="description"]').length).toBe(0)
    router.dispose()
    router2.dispose()
  })

  it("restores the base title when navigation drops the title, and when head becomes null", async () => {
    const router = createRouter({
      history: createMemoryHistory("/with-title"),
      routes: [
        {
          path: "/with-title",
          head: { title: "With title" },
          component: () => document.createTextNode("a"),
        },
        {
          path: "/no-title",
          head: { meta: [{ name: "robots", content: "noindex" }] },
          component: () => document.createTextNode("b"),
        },
        {
          path: "/no-head",
          component: () => document.createTextNode("c"),
        },
      ],
    })
    await router.ready
    const stop = installRouterHead(router)
    await flushMicrotasks()
    expect(document.title).toBe("With title")

    // Head still exists but has no title: the previous route's title must not
    // linger on the page.
    await router.navigate("/no-title")
    await flushMicrotasks()
    expect(document.title).toBe("Base title")
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
      "noindex",
    )

    // Head becomes null: same restore semantics.
    await router.navigate("/with-title")
    await flushMicrotasks()
    expect(document.title).toBe("With title")
    await router.navigate("/no-head")
    await flushMicrotasks()
    expect(document.title).toBe("Base title")
    stop()
    router.dispose()
  })

  it("is a no-op when there is no document (SSR safety)", () => {
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [{ path: "/", component: () => document.createTextNode("x") }],
    })
    const originalDocument = globalThis.document
    // @ts-expect-error simulate a DOM-less environment
    globalThis.document = undefined
    try {
      const stop = installRouterHead(router)
      expect(() => stop()).not.toThrow()
    } finally {
      globalThis.document = originalDocument
      router.dispose()
    }
  })
})

describe("serializeRouterData / renderRouterDataScript", () => {
  it("serializes matched chain, sparse loader data, status and head", async () => {
    const router = createRouter({
      history: createMemoryHistory("/users/7"),
      routes: [
        {
          path: "/",
          component: () => document.createTextNode("home"),
          children: [
            {
              path: "users/:id",
              loader: ({ params }) => `user-${params.id}`,
              head: ({ data }) => ({ title: `User ${String(data)}` }),
              component: () => document.createTextNode("user"),
            },
          ],
        },
      ],
    })
    await router.ready
    const serialized = serializeRouterData(router)
    expect(serialized.v).toBe(1)
    expect(serialized.location).toBe("/users/7")
    expect(serialized.matched).toEqual([
      { path: "/", params: {} },
      { path: "users/:id", params: { id: "7" } },
    ])
    // Only defined loader cells are emitted; the layout has no loader entry.
    expect(serialized.data).toEqual([{ index: 1, value: "user-7" }])
    expect(serialized.status).toBe(200)
    expect(serialized.head).toEqual({ title: "User user-7" })
    expect(serialized.notFound).toBeUndefined()
    router.dispose()
  })

  it("omits head when unset and records notFound + 404 for a catch-all", async () => {
    const router = createRouter({
      history: createMemoryHistory("/missing"),
      routes: [
        { path: "/", component: () => document.createTextNode("home") },
        {
          path: "*",
          head: { title: "Not found" },
          component: () => document.createTextNode("404"),
        },
      ],
    })
    await router.ready
    const serialized = serializeRouterData(router)
    expect(serialized.status).toBe(404)
    expect(serialized.notFound).toBe(true)
    expect(serialized.head).toEqual({ title: "Not found" })
    expect(serialized.matched).toEqual([{ path: "*", params: {} }])

    const noHead = createRouter({
      history: createMemoryHistory("/"),
      routes: [{ path: "/", component: () => document.createTextNode("home") }],
    })
    await noHead.ready
    expect("head" in serializeRouterData(noHead)).toBe(false)
    router.dispose()
    noHead.dispose()
  })

  it("renders a JSON script that parses back to the same data", async () => {
    const router = createRouter({
      history: createMemoryHistory("/post/1"),
      routes: [
        {
          path: "/post/:id",
          loader: () => ({ title: 'A "quoted" <title> & more' }),
          head: ({ data }) => ({ title: (data as { title: string }).title }),
          component: () => document.createTextNode("p"),
        },
      ],
    })
    await router.ready
    const script = renderRouterDataScript(router)
    expect(script.startsWith('<script id="kiko-router-data" type="application/json">')).toBe(true)
    expect(script.endsWith("</script>")).toBe(true)
    const inner = script.slice(
      '<script id="kiko-router-data" type="application/json">'.length,
      -"</script>".length,
    )
    // The payload must not be able to close the script tag early.
    expect(inner).not.toContain("</script>")
    expect(inner).not.toContain("<")
    expect(inner).not.toContain(">")
    expect(inner).not.toContain("&")
    const parsed = JSON.parse(inner) as RouterHydrationData
    expect(parsed.location).toBe("/post/1")
    expect(parsed.data).toEqual([{ index: 0, value: { title: 'A "quoted" <title> & more' } }])
    expect(parsed.head).toEqual({ title: 'A "quoted" <title> & more' })
    router.dispose()
  })

  it("escapes XSS payloads in arbitrary serialized data (from-data helper)", () => {
    const data: RouterHydrationData = {
      v: 1,
      location: "/x",
      matched: [{ path: "/x", params: {} }],
      data: [{ index: 0, value: "</script><script>globalThis.pwned=true</script>" }],
      status: 200,
      head: {
        title: "</script><img src=x onerror=alert(1)>",
        meta: [{ name: "description", content: '"><script>alert("xss")</script>' }],
      },
    }
    const script = renderRouterDataScriptFromData(data)
    const inner = script.slice(
      '<script id="kiko-router-data" type="application/json">'.length,
      -"</script>".length,
    )
    // Exactly one closing script tag (the real one); payload brackets escaped.
    expect(script.match(/<\/script>/g)?.length).toBe(1)
    expect(inner).not.toContain("<")
    expect(inner).not.toContain(">")
    expect(inner).not.toContain("&")
    expect(inner).toContain("\\u003c/script\\u003e")
    expect(inner).toContain("\\u003cscript\\u003e")
    // Round-trips to the original dangerous values.
    expect(JSON.parse(inner)).toEqual(data)
  })
})
