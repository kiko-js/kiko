/** @jsxImportSource @kikojs/dom */
import { describe, expect, it } from "bun:test"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createSignal } from "@kikojs/dom"
import { Outlet, Router, useLoaderData } from "@kikojs/router"
import type { RouteRecord } from "@kikojs/router"
import {
  generateStatic,
  pageToFilePath,
  prerender,
  staticPathsOf,
  writePrerenderPages,
  type KikoAppOptions,
} from "../src/index"

function stripMarkers(html: string): string {
  return html.replace(/<!---->/g, "")
}

function buildRoutes(): RouteRecord[] {
  const Docs = () => (
    <section>
      <h2>Docs</h2>
      <Outlet />
    </section>
  )
  return [
    {
      path: "/",
      component: () => {
        const label = createSignal("home")
        return (
          <main>
            <h1>{label}</h1>
          </main>
        )
      },
      head: { title: "Home" },
    },
    {
      path: "/about",
      component: () => (
        <main>
          <h1>About</h1>
        </main>
      ),
      head: { title: "About", meta: [{ name: "description", content: "about page" }] },
    },
    {
      path: "/docs",
      component: Docs,
      children: [{ path: "getting-started", component: () => <p>getting started</p> }],
    },
    {
      path: "/posts/:slug",
      loader: async ({ params }) => ({ slug: params.slug, title: "Post " + params.slug }),
      head: ({ data }) => ({ title: (data as { title: string }).title }),
      component: () => {
        const data = useLoaderData<{ slug: string; title: string }>()
        const local = createSignal("slug-" + data()!.slug)
        return (
          <article>
            <h1>{local}</h1>
            <p>{data()!.title}</p>
          </article>
        )
      },
    },
    { path: "/u/:id?", component: () => <p>optional</p> },
    {
      path: "/teams/:teamId",
      component: () => <p>team</p>,
      children: [{ path: "edit", component: () => <p>edit team</p> }],
    },
    { path: "/old", redirect: "/" },
    { path: "*", component: () => <p>catch all</p> },
  ]
}

function makeOptions(extra: Partial<KikoAppOptions> = {}): KikoAppOptions {
  return {
    routes: buildRoutes(),
    render: router => (
      <Router router={router}>
        <Outlet />
      </Router>
    ),
    title: "Fallback",
    ...extra,
  }
}

describe("staticPathsOf / pageToFilePath", () => {
  it("enumerates static routes recursively, skipping params, wildcards and redirects", () => {
    expect(staticPathsOf(buildRoutes())).toEqual(["/", "/about", "/docs", "/docs/getting-started"])
  })

  it("maps request paths to safe output files", () => {
    expect(pageToFilePath("/")).toBe("index.html")
    expect(pageToFilePath("/about")).toBe("about/index.html")
    expect(pageToFilePath("/about/")).toBe("about/index.html")
    expect(pageToFilePath("/a/b")).toBe("a/b/index.html")
    expect(pageToFilePath("/posts/hello?ref=1")).toBe("posts/hello/index.html")
    expect(pageToFilePath("/sitemap.xml")).toBe("sitemap.xml")
    expect(pageToFilePath("/about.html")).toBe("about.html")
    expect(pageToFilePath("/a%20b")).toBe("a b/index.html")
    expect(() => pageToFilePath("/../etc/passwd")).toThrow()
    expect(() => pageToFilePath("/a/../b")).toThrow()
    expect(() => pageToFilePath("/a/%2e%2e/b")).toThrow()
    expect(() => pageToFilePath("/a\\b")).toThrow()
  })
})

describe("prerender / generateStatic", () => {
  it("prerenders enumerated static routes plus getStaticPaths with hydration scripts", async () => {
    const options = makeOptions({ getStaticPaths: () => ["/posts/hello", "/posts/world"] })
    const pages = await prerender(options)
    expect(pages.map(page => page.path)).toEqual([
      "/",
      "/about",
      "/docs",
      "/docs/getting-started",
      "/posts/hello",
      "/posts/world",
    ])
    expect(pages.every(page => page.status === 200)).toBe(true)

    const home = pages[0]!.html
    expect(home.startsWith("<!doctype html>")).toBe(true)
    expect(home).toContain("<title>Home</title>")
    expect(home).toContain('<script id="kiko-state" type="application/json">')
    expect(home).toContain('<script id="kiko-router-data" type="application/json">')
    expect(home).toContain('<script type="module" src="/client.js"></script>')

    const about = pages[1]!.html
    expect(about).toContain("<title>About</title>")
    expect(about).toContain('<meta name="description" content="about page">')
    expect(about).toContain("<h1>About</h1>")

    const docsChild = pages[3]!.html
    expect(stripMarkers(docsChild)).toContain("<h2>Docs</h2>")
    expect(docsChild).toContain("<p>getting started</p>")

    const post = pages.find(page => page.path === "/posts/hello")!
    expect(post.html).toContain("<title>Post hello</title>")
    expect(stripMarkers(post.html)).toContain("<h1>slug-hello</h1>")
    expect(post.html).toContain("<p>Post hello</p>")
    expect(post.html).toContain('"location":"/posts/hello"')
    expect(post.html).toContain('"slug":"hello"')
  })

  it("treats an explicit paths argument as the full target list (normalized, deduped)", async () => {
    let getStaticPathsCalled = false
    const options: KikoAppOptions = {
      routes: [
        {
          path: "/about",
          component: () => {
            const label = createSignal("about-only")
            return <p>{label}</p>
          },
        },
        { path: "/blog/:slug", component: () => <p>blog</p> },
      ],
      render: router => (
        <Router router={router}>
          <Outlet />
        </Router>
      ),
      getStaticPaths: () => {
        getStaticPathsCalled = true
        return ["/blog/from-get-static-paths"]
      },
    }
    const pages = await prerender(options, ["about", "/blog/x", "about", "/missing"])
    expect(pages.map(page => page.path)).toEqual(["/about", "/blog/x", "/missing"])
    expect(pages.map(page => page.status)).toEqual([200, 200, 404])
    expect(getStaticPathsCalled).toBe(false)
    expect(stripMarkers(pages[0]!.html)).toContain("<p>about-only</p>")
    expect(pages[1]!.html).toContain("<p>blog</p>")
    expect(pages[2]!.html).toContain('data-kiko-status="404"')
  })

  it("prefers opts.getStaticPaths over options.getStaticPaths and still includes static routes", async () => {
    let optionCalls = 0
    const options = makeOptions({
      getStaticPaths: () => {
        optionCalls++
        return ["/posts/from-options"]
      },
    })
    const pages = await prerender(options, undefined, {
      getStaticPaths: () => ["/posts/override", "/posts/hello"],
    })
    const paths = pages.map(page => page.path)
    expect(paths).toContain("/")
    expect(paths).toContain("/about")
    expect(paths).toContain("/posts/override")
    expect(paths).toContain("/posts/hello")
    expect(paths).not.toContain("/posts/from-options")
    expect(optionCalls).toBe(0)
  })

  it("writes 2xx pages to outDir (directory style), skips non-2xx, and reports files via onPage", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kiko-app-prerender-"))
    try {
      const seen: Array<{ path: string; status: number; file: string | null }> = []
      const options = makeOptions({ routes: buildRoutes().filter(route => route.path !== "*") })
      const pages = await prerender(options, ["/", "/about", "/docs/getting-started", "/missing"], {
        outDir: dir,
        onPage: (page, file) => {
          seen.push({ path: page.path, status: page.status, file })
        },
      })
      expect(pages.map(page => page.status)).toEqual([200, 200, 200, 404])
      expect(await readFile(join(dir, "index.html"), "utf8")).toBe(pages[0]!.html)
      expect(await readFile(join(dir, "about", "index.html"), "utf8")).toBe(pages[1]!.html)
      expect(await readFile(join(dir, "docs", "getting-started", "index.html"), "utf8")).toBe(
        pages[2]!.html,
      )
      await expect(stat(join(dir, "missing"))).rejects.toThrow()
      expect(seen).toEqual([
        { path: "/", status: 200, file: join(dir, "index.html") },
        { path: "/about", status: 200, file: join(dir, "about", "index.html") },
        {
          path: "/docs/getting-started",
          status: 200,
          file: join(dir, "docs", "getting-started", "index.html"),
        },
        { path: "/missing", status: 404, file: null },
      ])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("respects write: false and requires outDir when write: true", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kiko-app-prerender-"))
    try {
      const pages = await prerender(makeOptions(), ["/"], { outDir: dir, write: false })
      expect(pages).toHaveLength(1)
      await expect(stat(join(dir, "index.html"))).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
    await expect(prerender(makeOptions(), ["/"], { write: true })).rejects.toThrow("outDir")
  })

  it("injects a configured clientEntry and supports generateStatic alias", async () => {
    expect(generateStatic).toBe(prerender)
    const options = makeOptions({
      routes: [{ path: "/about", component: () => <p>alias</p> }],
      clientEntry: "/assets/app-abc.js",
    })
    const pages = await generateStatic(options, ["/about"])
    expect(pages).toHaveLength(1)
    expect(pages[0]!.html).toContain('<script type="module" src="/assets/app-abc.js"></script>')
    expect(pages[0]!.html).toContain("<p>alias</p>")
  })

  it("writePrerenderPages writes only 2xx pages and returns absolute files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kiko-app-write-"))
    try {
      const written = await writePrerenderPages(
        [
          { path: "/a", html: "<p>a</p>", status: 200 },
          { path: "/b", html: "", status: 302 },
          { path: "/c", html: "<p>c</p>", status: 201 },
        ],
        dir,
      )
      expect(written).toEqual([join(dir, "a", "index.html"), join(dir, "c", "index.html")])
      expect(await readFile(join(dir, "a", "index.html"), "utf8")).toBe("<p>a</p>")
      await expect(stat(join(dir, "b"))).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
