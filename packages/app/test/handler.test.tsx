/** @jsxImportSource @kikojs/dom */
import { describe, expect, it } from "bun:test"
import { createSignal } from "@kikojs/dom"
import { Outlet, Router, redirect, useLoaderData } from "@kikojs/router"
import type { RouteRecord } from "@kikojs/router"
import {
  createRequestHandler,
  type KikoAppOptions,
  type KikoDocumentContext,
  type KikoErrorContext,
} from "../src/index"

function req(path: string, init?: RequestInit): Request {
  return new Request("http://localhost" + path, init)
}

function makeOptions(routes: RouteRecord[], extra: Partial<KikoAppOptions> = {}): KikoAppOptions {
  return {
    routes,
    render: router => (
      <Router router={router}>
        <Outlet />
      </Router>
    ),
    ...extra,
  }
}

function parseJsonScript(html: string, id: string): unknown {
  const pattern = new RegExp(
    '<script id="' + id + '" type="application/json"[^>]*>([\\s\\S]*?)</script>',
  )
  const match = pattern.exec(html)
  if (!match) throw new Error("missing json script #" + id)
  return JSON.parse(match[1]!)
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1
}

/** SSR 会在响应式文本/节点绑定前插入注释锚点（<!---->）；断言结构时剥掉。 */
function stripMarkers(html: string): string {
  return html.replace(/<!---->/g, "")
}

describe("createRequestHandler: SSR 200 / head / state / router data", () => {
  it("renders the matched route with state + router data scripts and client entry", async () => {
    const Home = () => {
      const count = createSignal(7)
      return (
        <main>
          <h1>Home</h1>
          <p id="count">{count}</p>
        </main>
      )
    }
    const routes: RouteRecord[] = [
      {
        path: "/",
        component: Home,
        head: {
          title: "Home Page",
          meta: [{ name: "description", content: "Welcome home" }],
          links: [{ rel: "canonical", href: "/" }],
        },
      },
    ]
    const handler = createRequestHandler(makeOptions(routes, { title: "Fallback Title" }))
    const res = await handler(req("/"))
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8")
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(res.headers.get("x-content-type-options")).toBe("nosniff")
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN")
    expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin")

    const html = await res.text()
    expect(html.startsWith("<!doctype html>")).toBe(true)
    expect(html).toContain('<html lang="en">')
    expect(html).toContain('<meta charset="utf-8">')
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">')
    expect(html).toContain("<title>Home Page</title>")
    expect(html).not.toContain("Fallback Title")
    expect(occurrences(html, "<title")).toBe(1)
    expect(html).toContain('<meta name="description" content="Welcome home">')
    expect(html).toContain('<link rel="canonical" href="/">')
    expect(stripMarkers(html)).toContain(
      '<div id="root"><main><h1>Home</h1><p id="count">7</p></main></div>',
    )
    expect(html).toContain('<script id="kiko-state" type="application/json">')
    expect(html).toContain('<script id="kiko-router-data" type="application/json">')
    expect(html).toContain('<script type="module" src="/client.js"></script>')

    const state = parseJsonScript(html, "kiko-state") as { v: number; s: unknown[] }
    expect(state).toEqual({ v: 1, s: [7] })
    const routerData = parseJsonScript(html, "kiko-router-data") as {
      v: number
      location: string
      matched: Array<{ path: string; params: Record<string, string> }>
      status: number
      head?: { title?: string }
      notFound?: boolean
    }
    expect(routerData.v).toBe(1)
    expect(routerData.location).toBe("/")
    expect(routerData.matched).toEqual([{ path: "/", params: {} }])
    expect(routerData.status).toBe(200)
    expect(routerData.head?.title).toBe("Home Page")
    expect(routerData.notFound).toBeUndefined()
  })

  it("uses options.title when the route has no head title, and honors lang", async () => {
    const routes: RouteRecord[] = [
      { path: "/", component: () => <p>home</p> },
      { path: "/about", component: () => <p>about</p>, head: { title: "About Title" } },
    ]
    const handler = createRequestHandler(
      makeOptions(routes, { title: "Fallback Title", lang: "zh-CN" }),
    )
    const about = await (await handler(req("/about"))).text()
    expect(about).toContain('<html lang="zh-CN">')
    expect(about).toContain("<title>About Title</title>")
    expect(occurrences(about, "<title")).toBe(1)
    expect(about).not.toContain("Fallback Title")

    const home = await (await handler(req("/"))).text()
    expect(home).toContain("<title>Fallback Title</title>")
    expect(occurrences(home, "<title")).toBe(1)
  })

  it("injects loader-based head descriptors after loaders resolve", async () => {
    const routes: RouteRecord[] = [
      {
        path: "/posts/:id",
        loader: async ({ params }) => {
          await Promise.resolve()
          return { id: params.id, title: "Post " + params.id }
        },
        head: ({ data }) => {
          const post = data as { id: string; title: string }
          return {
            title: post.title,
            meta: [{ name: "post-id", content: post.id }],
          }
        },
        component: () => {
          const data = useLoaderData<{ id: string; title: string }>()
          const local = createSignal("post-" + data()!.id)
          return (
            <article>
              <h1>{data()!.title}</h1>
              <span>{local}</span>
            </article>
          )
        },
      },
    ]
    const handler = createRequestHandler(makeOptions(routes, { title: "Fallback" }))
    const res = await handler(req("/posts/42"))
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain("<title>Post 42</title>")
    expect(html).toContain('<meta name="post-id" content="42">')
    expect(html).toContain("<h1>Post 42</h1>")
    expect(stripMarkers(html)).toContain("<span>post-42</span>")
    const state = parseJsonScript(html, "kiko-state") as { s: unknown[] }
    expect(state.s).toEqual(["post-42"])
    const data = parseJsonScript(html, "kiko-router-data") as {
      data: Array<{ index: number; value: unknown }>
    }
    expect(data.data).toEqual([{ index: 0, value: { id: "42", title: "Post 42" } }])
  })
})

describe("createRequestHandler: 404 pages", () => {
  it("returns 404 with the built-in not-found page when nothing matches", async () => {
    const routes: RouteRecord[] = [{ path: "/", component: () => <p>home</p> }]
    const handler = createRequestHandler(makeOptions(routes))
    const res = await handler(req("/missing"))
    expect(res.status).toBe(404)
    const html = await res.text()
    expect(html).toContain('data-kiko-status="404"')
    expect(html).toContain("<h1>404</h1>")
    expect(html).toContain("<p>Not Found</p>")
    const routerData = parseJsonScript(html, "kiko-router-data") as {
      status: number
      notFound?: boolean
    }
    expect(routerData.status).toBe(404)
    expect(routerData.notFound).toBe(true)
  })

  it("uses options.notFound and passes request context", async () => {
    const routes: RouteRecord[] = [{ path: "/", component: () => <p>home</p> }]
    const seen: Array<{ path: string; status: number; title: string }> = []
    const handler = createRequestHandler(
      makeOptions(routes, {
        title: "My App",
        notFound: ctx => {
          seen.push({ path: ctx.path, status: ctx.status, title: ctx.title })
          return (
            <main data-custom="404">
              <p>No page for {ctx.path}</p>
              <span>{String(ctx.status)}</span>
            </main>
          )
        },
      }),
    )
    const res = await handler(req("/missing?x=1"))
    expect(res.status).toBe(404)
    const html = await res.text()
    expect(html).toContain('data-custom="404"')
    expect(html).toContain("No page for /missing")
    expect(html).toContain("<span>404</span>")
    expect(html).toContain("<title>My App</title>")
    expect(seen).toEqual([{ path: "/missing?x=1", status: 404, title: "My App" }])
  })

  it("renders a catch-all route with 404 status and route status overrides", async () => {
    const routes: RouteRecord[] = [
      { path: "/", component: () => <p>home</p> },
      { path: "*", component: () => <p>Catch all page</p> },
    ]
    const handler = createRequestHandler(makeOptions(routes))
    const res = await handler(req("/nope"))
    expect(res.status).toBe(404)
    const html = await res.text()
    expect(html).toContain("<p>Catch all page</p>")
    expect(html).not.toContain("<h1>404</h1>")

    const statusRoutes: RouteRecord[] = [
      { path: "/teapot", status: 418, component: () => <p>Teapot</p> },
    ]
    const statusHandler = createRequestHandler(makeOptions(statusRoutes))
    const teapot = await statusHandler(req("/teapot"))
    expect(teapot.status).toBe(418)
    expect(await teapot.text()).toContain("<p>Teapot</p>")
  })
})

describe("createRequestHandler: redirects", () => {
  it("returns 302 with Location for route redirects", async () => {
    const routes: RouteRecord[] = [
      { path: "/new", component: () => <p>new page</p> },
      { path: "/old", redirect: "/new" },
    ]
    const handler = createRequestHandler(makeOptions(routes))
    const res = await handler(req("/old"))
    expect(res.status).toBe(302)
    expect(res.headers.get("location")).toBe("/new")
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8")
    expect(await res.text()).toBe("")

    const fresh = await handler(req("/new"))
    expect(fresh.status).toBe(200)
    expect(await fresh.text()).toContain("<p>new page</p>")
  })

  it("returns 302 for guard redirects and loader redirects", async () => {
    const routes: RouteRecord[] = [
      { path: "/login", component: () => <p>login</p> },
      {
        path: "/private",
        beforeEnter: () => "/login",
        component: () => <p>secret</p>,
      },
      {
        path: "/go",
        loader: () => redirect("/login"),
        component: () => <p>go</p>,
      },
    ]
    const handler = createRequestHandler(makeOptions(routes))

    const guard = await handler(req("/private"))
    expect(guard.status).toBe(302)
    expect(guard.headers.get("location")).toBe("/login")
    expect(await guard.text()).toBe("")

    const loader = await handler(req("/go"))
    expect(loader.status).toBe(302)
    expect(loader.headers.get("location")).toBe("/login")
    expect(await loader.text()).toBe("")
  })

  it("does not treat query-only requests as redirects", async () => {
    const routes: RouteRecord[] = [
      {
        path: "/search",
        component: () => <p>search</p>,
      },
    ]
    const handler = createRequestHandler(makeOptions(routes))
    const res = await handler(req("/search?q=kiko&page=2"))
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain("<p>search</p>")
    const routerData = parseJsonScript(html, "kiko-router-data") as { location: string }
    expect(routerData.location).toBe("/search?q=kiko&page=2")
  })
})

describe("createRequestHandler: 500 errors", () => {
  it("renders a 500 error page and calls onError / devtools for render throws", async () => {
    const routes: RouteRecord[] = [
      {
        path: "/boom",
        component: () => {
          throw new Error("render boom")
        },
      },
    ]
    const errors: Array<{ error: unknown; ctx: KikoErrorContext }> = []
    const recorded: Array<{ error: unknown; meta?: Record<string, unknown> }> = []
    const states: Array<{ key: string; value: unknown }> = []
    const handler = createRequestHandler(
      makeOptions(routes, {
        onError: (error, ctx) => {
          errors.push({ error, ctx })
        },
        devtools: {
          recordError: (error, meta) => {
            recorded.push({ error, meta })
          },
          setState: (key, value) => {
            states.push({ key, value })
          },
        },
      }),
    )
    const res = await handler(req("/boom"))
    expect(res.status).toBe(500)
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8")
    const html = await res.text()
    expect(html).toContain('data-kiko-status="500"')
    expect(html).toContain("<h1>500</h1>")
    expect(html).toContain("<p>Internal Server Error</p>")
    expect(html).not.toContain("render boom")
    expect(errors).toHaveLength(1)
    expect((errors[0]!.error as Error).message).toBe("render boom")
    expect(errors[0]!.ctx.path).toBe("/boom")
    expect(errors[0]!.ctx.status).toBe(500)
    expect(errors[0]!.ctx.phase).toBe("ssr")
    expect(recorded).toHaveLength(1)
    expect(recorded[0]!.meta).toEqual({
      request: "http://localhost/boom",
      path: "/boom",
      phase: "ssr",
    })
    expect(states.some(s => s.key === "ssr")).toBe(true)
    const ssrState = states.find(s => s.key === "ssr")!.value as { status: number; path: string }
    expect(ssrState.status).toBe(500)
    expect(ssrState.path).toBe("/boom")
  })

  it("shows error details on the 500 page in dev mode", async () => {
    const routes: RouteRecord[] = [
      {
        path: "/boom",
        component: () => {
          throw new Error("render boom dev")
        },
      },
    ]
    const handler = createRequestHandler(makeOptions(routes, { dev: true }))
    const res = await handler(req("/boom"))
    expect(res.status).toBe(500)
    expect(res.headers.get("cache-control")).toBe("no-store")
    const html = await res.text()
    expect(html).toContain("render boom dev")
    expect(html).toContain("<pre>")
  })

  it("returns 500 when a loader throws and reports it with phase loader", async () => {
    const routes: RouteRecord[] = [
      {
        path: "/loader-boom",
        loader: async () => {
          throw new Error("loader boom")
        },
        component: () => <p>never</p>,
      },
    ]
    const errors: Array<{ error: unknown; ctx: KikoErrorContext }> = []
    const recorded: Array<{ error: unknown; meta?: Record<string, unknown> }> = []
    const handler = createRequestHandler(
      makeOptions(routes, {
        onError: (error, ctx) => {
          errors.push({ error, ctx })
        },
        devtools: {
          recordError: (error, meta) => {
            recorded.push({ error, meta })
          },
        },
      }),
    )
    const res = await handler(req("/loader-boom"))
    expect(res.status).toBe(500)
    const html = await res.text()
    expect(html).toContain("<h1>500</h1>")
    expect(errors).toHaveLength(1)
    expect((errors[0]!.error as Error).message).toBe("loader boom")
    expect(errors[0]!.ctx.phase).toBe("loader")
    expect(errors[0]!.ctx.path).toBe("/loader-boom")
    expect(recorded).toHaveLength(1)
    expect(recorded[0]!.meta?.phase).toBe("loader")
  })

  it("returns 500 when a guard throws (router reportError is captured per request)", async () => {
    const routes: RouteRecord[] = [
      {
        path: "/guard-boom",
        beforeEnter: () => {
          throw new Error("guard boom")
        },
        component: () => <p>never</p>,
      },
    ]
    const errors: Array<{ error: unknown; ctx: KikoErrorContext }> = []
    const handler = createRequestHandler(
      makeOptions(routes, {
        onError: (error, ctx) => {
          errors.push({ error, ctx })
        },
      }),
    )
    const res = await handler(req("/guard-boom"))
    expect(res.status).toBe(500)
    expect(await res.text()).toContain("<h1>500</h1>")
    expect(errors).toHaveLength(1)
    expect((errors[0]!.error as Error).message).toBe("guard boom")
    expect(errors[0]!.ctx.phase).toBe("ssr")
    expect(errors[0]!.ctx.status).toBe(500)
  })

  it("keeps head function errors non-fatal but reports them", async () => {
    const routes: RouteRecord[] = [
      {
        path: "/head-boom",
        head: (() => {
          throw new Error("head boom")
        }) as RouteRecord["head"],
        component: () => <p>head fallback content</p>,
      },
    ]
    const errors: Array<{ error: unknown; ctx: KikoErrorContext }> = []
    const recorded: Array<{ error: unknown; meta?: Record<string, unknown> }> = []
    const handler = createRequestHandler(
      makeOptions(routes, {
        title: "Fallback Title",
        onError: (error, ctx) => {
          errors.push({ error, ctx })
        },
        devtools: {
          recordError: (error, meta) => {
            recorded.push({ error, meta })
          },
        },
      }),
    )
    const res = await handler(req("/head-boom"))
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain("<p>head fallback content</p>")
    expect(html).toContain("<title>Fallback Title</title>")
    expect(errors).toHaveLength(1)
    expect((errors[0]!.error as Error).message).toBe("head boom")
    expect(errors[0]!.ctx.status).toBe(200)
    expect(errors[0]!.ctx.phase).toBe("ssr")
    expect(recorded).toHaveLength(1)
  })

  it("supports a custom errorPage and falls back safely when errorPage throws", async () => {
    const routes: RouteRecord[] = [
      {
        path: "/boom",
        component: () => {
          throw new Error("original failure")
        },
      },
    ]
    const custom = createRequestHandler(
      makeOptions(routes, {
        errorPage: ctx => (
          <main data-custom="500">
            <p>Path {ctx.path}</p>
            <span>{String(ctx.status)}</span>
            <code>{ctx.error instanceof Error ? ctx.error.message : "unknown"}</code>
          </main>
        ),
      }),
    )
    const customRes = await custom(req("/boom"))
    expect(customRes.status).toBe(500)
    const customHtml = await customRes.text()
    expect(customHtml).toContain('data-custom="500"')
    expect(customHtml).toContain("Path /boom")
    expect(customHtml).toContain("<span>500</span>")
    expect(customHtml).toContain("original failure")

    const pageErrors: unknown[] = []
    const broken = createRequestHandler(
      makeOptions(routes, {
        onError: error => {
          pageErrors.push(error)
        },
        errorPage: () => {
          throw new Error("errorPage itself failed")
        },
      }),
    )
    const brokenRes = await broken(req("/boom"))
    expect(brokenRes.status).toBe(500)
    const brokenHtml = await brokenRes.text()
    expect(brokenHtml).toContain('data-kiko-status="500"')
    expect(brokenHtml).toContain("<h1>500</h1>")
    expect(pageErrors.map(e => (e as Error).message)).toContain("errorPage itself failed")
  })

  it("falls back to the built-in document when a custom document throws", async () => {
    const routes: RouteRecord[] = [{ path: "/", component: () => <p>home</p> }]
    const errors: unknown[] = []
    const handler = createRequestHandler(
      makeOptions(routes, {
        document: () => {
          throw new Error("document boom")
        },
        onError: error => {
          errors.push(error)
        },
      }),
    )
    const res = await handler(req("/"))
    expect(res.status).toBe(500)
    const html = await res.text()
    expect(html.startsWith("<!doctype html>")).toBe(true)
    expect(html).toContain('data-kiko-status="500"')
    expect(html).toContain("<h1>500</h1>")
    expect(errors.map(e => (e as Error).message)).toContain("document boom")
  })
})

describe("createRequestHandler: document override, nonce, headers, security", () => {
  it("calls options.document with html/head/stateScript/routerScript/status/title/nonce", async () => {
    const routes: RouteRecord[] = [
      {
        path: "/",
        component: () => <p>custom doc body</p>,
        head: { title: "Doc Title", meta: [{ name: "doc", content: "meta" }] },
      },
    ]
    let seen: KikoDocumentContext | null = null
    const handler = createRequestHandler(
      makeOptions(routes, {
        title: "Fallback",
        nonce: "n0nce",
        clientEntry: "/assets/client-x.js",
        document: ctx => {
          seen = ctx
          return (
            '<!doctype html><html data-custom="doc"><head>' +
            ctx.head +
            "<title>" +
            ctx.title +
            '</title></head><body data-status="' +
            String(ctx.status) +
            '" data-nonce="' +
            (ctx.nonce ?? "") +
            '">' +
            ctx.html +
            ctx.stateScript +
            ctx.routerScript +
            '<script nonce="' +
            (ctx.nonce ?? "") +
            '">window.__custom = true</script></body></html>'
          )
        },
      }),
    )
    const res = await handler(req("/"))
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('<html data-custom="doc">')
    expect(html).toContain('data-status="200"')
    expect(html).toContain('data-nonce="n0nce"')
    expect(html).toContain("custom doc body")
    expect(html).toContain("Doc Title")
    expect(html).toContain('<meta name="doc" content="meta">')
    expect(html).toContain("window.__custom = true")
    expect(seen).not.toBeNull()
    expect(seen!.status).toBe(200)
    expect(seen!.title).toBe("Doc Title")
    expect(seen!.nonce).toBe("n0nce")
    expect(seen!.clientEntry).toBe("/assets/client-x.js")
    expect(seen!.path).toBe("/")
    expect(seen!.head).toContain('<meta name="doc" content="meta">')
    expect(seen!.stateScript).toContain('nonce="n0nce"')
    expect(seen!.routerScript).toContain('nonce="n0nce"')
    expect(seen!.router).toBeDefined()
  })

  it("adds nonce to inline scripts and client entry, and builds CSP from the nonce", async () => {
    const routes: RouteRecord[] = [{ path: "/", component: () => <p>nonce page</p> }]
    const handler = createRequestHandler(
      makeOptions(routes, {
        security: {
          nonce: () => "abc123",
          csp: nonce => "default-src 'self'; script-src 'nonce-" + String(nonce) + "'",
        },
      }),
    )
    const res = await handler(req("/"))
    expect(res.headers.get("content-security-policy")).toBe(
      "default-src 'self'; script-src 'nonce-abc123'",
    )
    const html = await res.text()
    expect(occurrences(html, 'nonce="abc123"')).toBe(3)
    expect(html).toContain('<script nonce="abc123" id="kiko-state" type="application/json">')
    expect(html).toContain('<script nonce="abc123" id="kiko-router-data" type="application/json">')
    expect(html).toContain('<script type="module" src="/client.js" nonce="abc123"></script>')
  })

  it("applies custom headers/cacheControl and lets headers override defaults", async () => {
    const routes: RouteRecord[] = [{ path: "/", component: () => <p>headers</p> }]
    const handler = createRequestHandler(
      makeOptions(routes, {
        cacheControl: "public, max-age=60",
        headers: ctx => ({
          "x-path": ctx.path,
          "cache-control": "private, max-age=5",
          "x-empty": undefined,
        }),
      }),
    )
    const res = await handler(req("/?a=1"))
    expect(res.headers.get("cache-control")).toBe("private, max-age=5")
    expect(res.headers.get("x-path")).toBe("/?a=1")
    expect(res.headers.get("x-empty")).toBeNull()
    expect(res.headers.get("x-content-type-options")).toBe("nosniff")

    const noCache = createRequestHandler(
      makeOptions(routes, { cacheControl: false, headers: { "x-static": "1" } }),
    )
    const noCacheRes = await noCache(req("/"))
    expect(noCacheRes.headers.get("cache-control")).toBeNull()
    expect(noCacheRes.headers.get("x-static")).toBe("1")

    const devHandler = createRequestHandler(
      makeOptions(routes, { dev: true, cacheControl: "public, max-age=60" }),
    )
    const devRes = await devHandler(req("/"))
    expect(devRes.headers.get("cache-control")).toBe("no-store")
  })

  it("supports security overrides and security: false", async () => {
    const routes: RouteRecord[] = [{ path: "/", component: () => <p>sec</p> }]
    const handler = createRequestHandler(
      makeOptions(routes, {
        security: {
          xFrameOptions: "DENY",
          referrerPolicy: false,
          csp: "default-src 'self'",
          permissionsPolicy: "geolocation=()",
        },
      }),
    )
    const res = await handler(req("/"))
    expect(res.headers.get("x-frame-options")).toBe("DENY")
    expect(res.headers.get("referrer-policy")).toBeNull()
    expect(res.headers.get("content-security-policy")).toBe("default-src 'self'")
    expect(res.headers.get("permissions-policy")).toBe("geolocation=()")

    const off = createRequestHandler(makeOptions(routes, { security: false }))
    const offRes = await off(req("/"))
    expect(offRes.headers.get("content-type")).toBe("text/html; charset=utf-8")
    expect(offRes.headers.get("x-content-type-options")).toBeNull()
    expect(offRes.headers.get("x-frame-options")).toBeNull()
    expect(offRes.headers.get("referrer-policy")).toBeNull()
    expect(offRes.headers.get("content-security-policy")).toBeNull()
  })

  it("honors custom clientEntry and omits the module script when disabled", async () => {
    const routes: RouteRecord[] = [{ path: "/", component: () => <p>entry</p> }]
    const custom = createRequestHandler(
      makeOptions(routes, { clientEntry: "/assets/client-123.js" }),
    )
    const customHtml = await (await custom(req("/"))).text()
    expect(customHtml).toContain('<script type="module" src="/assets/client-123.js"></script>')
    expect(customHtml).not.toContain("/client.js")

    const disabled = createRequestHandler(makeOptions(routes, { clientEntry: false }))
    const disabledHtml = await (await disabled(req("/"))).text()
    expect(disabledHtml).not.toContain('type="module"')
    expect(disabledHtml).toContain('<script id="kiko-state"')
  })

  it("returns 405 with Allow for non-GET/HEAD methods", async () => {
    const routes: RouteRecord[] = [{ path: "/", component: () => <p>home</p> }]
    const handler = createRequestHandler(makeOptions(routes))
    const res = await handler(req("/", { method: "POST", body: "a=1" }))
    expect(res.status).toBe(405)
    expect(res.headers.get("allow")).toBe("GET, HEAD")
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8")
    expect(res.headers.get("x-content-type-options")).toBe("nosniff")
    expect(await res.text()).toBe("Method Not Allowed")
  })
})

describe("createRequestHandler: HEAD", () => {
  it("returns status/headers with an empty body for HEAD", async () => {
    const routes: RouteRecord[] = [
      { path: "/", component: () => <p>home</p>, head: { title: "Home" } },
    ]
    const handler = createRequestHandler(makeOptions(routes, { dev: true }))

    const getRes = await handler(req("/"))
    const getBody = await getRes.text()
    expect(getBody.length).toBeGreaterThan(0)

    const headRes = await handler(req("/", { method: "HEAD" }))
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get("content-type")).toBe("text/html; charset=utf-8")
    expect(headRes.headers.get("cache-control")).toBe("no-store")
    expect(headRes.headers.get("x-content-type-options")).toBe("nosniff")
    expect(await headRes.text()).toBe("")

    const missing = await handler(req("/missing", { method: "HEAD" }))
    expect(missing.status).toBe(404)
    expect(await missing.text()).toBe("")
  })
})

describe("createRequestHandler: concurrent request isolation", () => {
  it("keeps signals, head, status and router data isolated across concurrent requests", async () => {
    const delay = (ms: number): Promise<void> =>
      new Promise(resolve => {
        setTimeout(resolve, ms)
      })
    const makeRoute = (id: string, ms: number): RouteRecord => ({
      path: "/" + id,
      loader: async () => {
        await delay(ms)
        return { label: id.toUpperCase() }
      },
      head: ({ data }) => {
        const value = data as { label: string }
        return {
          title: "Title " + value.label,
          meta: [{ name: "x-label", content: value.label }],
        }
      },
      component: () => {
        const data = useLoaderData<{ label: string }>()
        const local = createSignal(data()!.label + "-state")
        return (
          <main>
            <h1>{data()!.label}</h1>
            <p>{local}</p>
          </main>
        )
      },
    })
    const routes: RouteRecord[] = [makeRoute("alpha", 30), makeRoute("beta", 5)]
    const handler = createRequestHandler(makeOptions(routes))
    const [alphaRes, betaRes, missingRes] = await Promise.all([
      handler(req("/alpha")),
      handler(req("/beta")),
      handler(req("/missing")),
    ])
    expect(alphaRes.status).toBe(200)
    expect(betaRes.status).toBe(200)
    expect(missingRes.status).toBe(404)
    const [alphaHtml, betaHtml, missingHtml] = await Promise.all([
      alphaRes.text(),
      betaRes.text(),
      missingRes.text(),
    ])

    expect(alphaHtml).toContain("<title>Title ALPHA</title>")
    expect(alphaHtml).toContain('<meta name="x-label" content="ALPHA">')
    expect(alphaHtml).toContain("<h1>ALPHA</h1>")
    expect(stripMarkers(alphaHtml)).toContain("<p>ALPHA-state</p>")
    expect(alphaHtml).not.toContain("BETA")
    expect(alphaHtml).not.toContain("Title BETA")
    expect(alphaHtml).not.toContain("/beta")

    expect(betaHtml).toContain("<title>Title BETA</title>")
    expect(betaHtml).toContain('<meta name="x-label" content="BETA">')
    expect(betaHtml).toContain("<h1>BETA</h1>")
    expect(stripMarkers(betaHtml)).toContain("<p>BETA-state</p>")
    expect(betaHtml).not.toContain("ALPHA")
    expect(betaHtml).not.toContain("/alpha")

    expect(missingHtml).toContain('data-kiko-status="404"')
    expect(missingHtml).not.toContain("ALPHA")
    expect(missingHtml).not.toContain("BETA")

    const alphaState = parseJsonScript(alphaHtml, "kiko-state") as { s: unknown[] }
    const betaState = parseJsonScript(betaHtml, "kiko-state") as { s: unknown[] }
    expect(alphaState.s).toEqual(["ALPHA-state"])
    expect(betaState.s).toEqual(["BETA-state"])

    const alphaData = parseJsonScript(alphaHtml, "kiko-router-data") as {
      location: string
      status: number
      head?: { title?: string }
    }
    const betaData = parseJsonScript(betaHtml, "kiko-router-data") as {
      location: string
      status: number
      head?: { title?: string }
    }
    expect(alphaData.location).toBe("/alpha")
    expect(alphaData.status).toBe(200)
    expect(alphaData.head?.title).toBe("Title ALPHA")
    expect(betaData.location).toBe("/beta")
    expect(betaData.status).toBe(200)
    expect(betaData.head?.title).toBe("Title BETA")
  })
})
