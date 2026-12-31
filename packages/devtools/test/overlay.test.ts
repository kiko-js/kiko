import { describe, expect, it } from "bun:test"
import { createDevtools, createOverlayScript } from "../src/index"

interface FakeFetchCall {
  url: string
  init: any
  payload: any
}

class FakeElement {
  tagName: string
  children: FakeElement[] = []
  style: { cssText: string } = { cssText: "" }
  attributes: Record<string, string> = {}
  listeners: Record<string, Array<(event: any) => void>> = {}
  parentNode: FakeElement | null = null
  private text = ""

  constructor(tagName: string) {
    this.tagName = tagName
  }

  get textContent(): string {
    if (this.children.length > 0) return this.children.map(child => child.textContent).join(" ")
    return this.text
  }

  set textContent(value: string) {
    this.text = value
    this.children = []
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value
  }

  addEventListener(type: string, handler: (event: any) => void): void {
    const list = this.listeners[type] ?? []
    list.push(handler)
    this.listeners[type] = list
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentNode = this
    this.children.push(child)
    return child
  }

  removeChild(child: FakeElement): FakeElement {
    const index = this.children.indexOf(child)
    if (index >= 0) this.children.splice(index, 1)
    child.parentNode = null
    return child
  }

  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this)
  }

  findAll(predicate: (element: FakeElement) => boolean): FakeElement[] {
    const found: FakeElement[] = []
    for (const child of this.children) {
      if (predicate(child)) found.push(child)
      found.push(...child.findAll(predicate))
    }
    return found
  }
}

function createFakeBrowser(script: string) {
  const root = new FakeElement("body")
  const listeners: Record<string, Array<(event: any) => void>> = {}
  const windowObject: any = {
    location: { href: "http://localhost/page" },
    addEventListener(type: string, handler: (event: any) => void): void {
      const list = listeners[type] ?? []
      list.push(handler)
      listeners[type] = list
    },
  }
  const documentObject: any = {
    body: root,
    documentElement: root,
    createElement: (tagName: string) => new FakeElement(tagName),
  }
  const fetches: FakeFetchCall[] = []
  const fetchStub = (url: string, init: any): Promise<unknown> => {
    let payload: any = null
    try {
      payload = JSON.parse(init.body)
    } catch {
      payload = null
    }
    fetches.push({ url, init, payload })
    return Promise.resolve({ ok: true })
  }
  const run = new Function("window", "document", "fetch", script) as (
    win: any,
    doc: any,
    fetchFn: any,
  ) => void
  run(windowObject, documentObject, fetchStub)
  return {
    root,
    window: windowObject,
    document: documentObject,
    listeners,
    fetches,
    run: () => run(windowObject, documentObject, fetchStub),
  }
}

describe("createOverlayScript", () => {
  const script = createOverlayScript()

  it("is an inline-safe IIFE exposing the report globals without HTML injection", () => {
    expect(script.trim().startsWith("(function () {")).toBe(true)
    expect(script.trim().endsWith("})();")).toBe(true)
    expect(script).toContain("window.__kikoReportError = reportError")
    expect(script).toContain("window.__kikoReportMismatch = reportMismatch")
    expect(script).toContain("window.__kikoDevtoolsOverlayInstalled")
    expect(script).not.toContain("<script")
    expect(script).not.toContain("</script")
    expect(script).not.toContain("innerHTML")
    expect(() => new Function(script)).not.toThrow()
  })

  it("reports window errors and unhandled rejections to default endpoints", () => {
    expect(script).toContain('var ERRORS_ENDPOINT = "/__kiko/errors";')
    expect(script).toContain('var MISMATCHES_ENDPOINT = "/__kiko/mismatches";')
    expect(script).toContain('window.addEventListener("error"')
    expect(script).toContain('window.addEventListener("unhandledrejection"')
    expect(script).toContain('"window-error"')
    expect(script).toContain('"unhandledrejection"')
    expect(script).toContain("keepalive")
    expect(script).toContain('"content-type": "application/json"')
  })

  it("renders a fixed closable overlay with message, source and stack via textContent", () => {
    expect(script).toContain("position:fixed")
    expect(script).toContain("kiko devtools")
    expect(script).toContain("Close kiko devtools overlay")
    expect(script).toContain("closeOverlay")
    expect(script).toContain("stack")
    expect(script).toContain("source")
    expect(script).toContain("MAX_SHOWN = 6")
    expect(script).toContain("textContent")
  })

  it("resolves endpoint variants and escapes inline-breaking characters", () => {
    const trailing = createOverlayScript({ endpoint: "http://localhost:3000/__kiko/" })
    expect(trailing).toContain('var ERRORS_ENDPOINT = "http://localhost:3000/__kiko/errors";')
    expect(trailing).toContain(
      'var MISMATCHES_ENDPOINT = "http://localhost:3000/__kiko/mismatches";',
    )

    const errorsUrl = createOverlayScript({ endpoint: "/__kiko/errors" })
    expect(errorsUrl).toContain('var ERRORS_ENDPOINT = "/__kiko/errors";')
    expect(errorsUrl).toContain('var MISMATCHES_ENDPOINT = "/__kiko/mismatches";')

    const custom = createOverlayScript({ endpoint: "/custom/devtools" })
    expect(custom).toContain('var ERRORS_ENDPOINT = "/custom/devtools/errors";')
    expect(custom).toContain('var MISMATCHES_ENDPOINT = "/custom/devtools/mismatches";')

    const root = createOverlayScript({ endpoint: "/" })
    expect(root).toContain('var ERRORS_ENDPOINT = "/errors";')
    expect(root).toContain('var MISMATCHES_ENDPOINT = "/mismatches";')

    const fallback = createOverlayScript({ endpoint: "   " })
    expect(fallback).toContain('var ERRORS_ENDPOINT = "/__kiko/errors";')

    const hostile = createOverlayScript({ endpoint: "/x</script><script>alert(1)</script>" })
    expect(() => new Function(hostile)).not.toThrow()
    expect(hostile).not.toContain("</script")
    expect(hostile).not.toContain("<script")
    expect(hostile).toContain("\\u003c/script")
  })

  it("is deterministic for the same options", () => {
    expect(createOverlayScript({ endpoint: "/x" })).toBe(createOverlayScript({ endpoint: "/x" }))
  })
})

describe("GET /__kiko/overlay.js", () => {
  it("serves the overlay script with JS content-type, CORS and no-store", async () => {
    const devtools = createDevtools()
    const response = await devtools.handle(new Request("http://localhost/__kiko/overlay.js"))
    expect(response).not.toBeNull()
    expect(response?.status).toBe(200)
    expect(response?.headers.get("content-type")).toBe("text/javascript; charset=utf-8")
    expect(response?.headers.get("cache-control")).toBe("no-store")
    expect(response?.headers.get("access-control-allow-origin")).toBe("*")
    expect(response?.headers.get("x-content-type-options")).toBe("nosniff")
    expect(await response?.text()).toBe(createOverlayScript())
  })

  it("rejects non-GET methods, handles OPTIONS and trailing slashes", async () => {
    const devtools = createDevtools()
    const post = await devtools.handle(
      new Request("http://localhost/__kiko/overlay.js", { method: "POST" }),
    )
    expect(post?.status).toBe(405)
    expect(post?.headers.get("allow")).toBe("GET, OPTIONS")
    expect(post?.headers.get("access-control-allow-origin")).toBe("*")
    expect(await post?.json()).toMatchObject({
      error: "method_not_allowed",
      allowed: ["GET", "OPTIONS"],
    })

    const preflight = await devtools.handle(
      new Request("http://localhost/__kiko/overlay.js", { method: "OPTIONS" }),
    )
    expect(preflight?.status).toBe(204)
    expect(preflight?.headers.get("access-control-allow-origin")).toBe("*")

    const trailing = await devtools.handle(new Request("http://localhost/__kiko/overlay.js/"))
    expect(trailing?.status).toBe(200)
  })
})

describe("overlay script runtime in a fake browser", () => {
  it("reports errors and mismatches, renders entries, caps entries and closes while still reporting", () => {
    const browser = createFakeBrowser(createOverlayScript())
    const { root, listeners, fetches } = browser
    const win = browser.window
    const reportError = win["__kikoReportError"] as (
      input: unknown,
      meta?: Record<string, unknown>,
    ) => void
    const reportMismatch = win["__kikoReportMismatch"] as (input: unknown) => void
    expect(typeof reportError).toBe("function")
    expect(typeof reportMismatch).toBe("function")
    expect(typeof win["__kikoDevtoolsOverlay"].close).toBe("function")
    expect(listeners.error).toHaveLength(1)
    expect(listeners.unhandledrejection).toHaveLength(1)
    expect(fetches).toHaveLength(0)

    reportError(new Error("boom"), { phase: "loader", request: "/x" })
    expect(fetches).toHaveLength(1)
    expect(fetches[0]!.url).toBe("/__kiko/errors")
    expect(fetches[0]!.init.method).toBe("POST")
    expect(fetches[0]!.init.headers["content-type"]).toBe("application/json")
    expect(fetches[0]!.init.keepalive).toBe(true)
    expect(fetches[0]!.payload).toMatchObject({
      name: "Error",
      message: "boom",
      phase: "loader",
      request: "/x",
    })
    expect(fetches[0]!.payload.stack).toContain("boom")
    expect(fetches[0]!.payload.meta).toMatchObject({ phase: "loader", request: "/x" })

    expect(root.children).toHaveLength(1)
    const overlay = root.children[0]!
    expect(overlay.style.cssText).toContain("position:fixed")
    expect(overlay.textContent).toContain("kiko devtools")
    expect(overlay.textContent).toContain("boom")
    expect(overlay.textContent).toContain("/x")
    expect(overlay.textContent).toContain("1 issue")
    expect(overlay.findAll(element => element.tagName === "pre")).toHaveLength(1)

    reportMismatch({
      kind: "tag",
      message: "expected <b>, found <div>",
      path: "main>ul",
      position: { index: 2, total: 5 },
      expected: "<b>",
      found: "div",
      recovered: true,
      node: { nodeName: "DIV", nodeType: 1, textContent: "hello", extra: "dropped" },
    })
    expect(fetches).toHaveLength(2)
    expect(fetches[1]!.url).toBe("/__kiko/mismatches")
    expect(fetches[1]!.payload).toEqual({
      kind: "tag",
      message: "expected <b>, found <div>",
      path: "main>ul",
      expected: "<b>",
      found: "div",
      recovered: true,
      position: { index: 2, total: 5 },
      node: { nodeName: "DIV", textContent: "hello" },
    })
    expect(overlay.textContent).toContain("hydration tag")
    expect(overlay.textContent).toContain("expected <b>, found <div>")
    expect(overlay.textContent).toContain("main>ul")
    expect(overlay.textContent).toContain("expected: <b>")
    expect(overlay.textContent).toContain("2 issues")
    expect(overlay.findAll(element => element.tagName === "b")).toHaveLength(0)

    listeners.error![0]!({
      message: "window boom",
      filename: "/app/main.ts",
      lineno: 10,
      colno: 4,
      error: {
        name: "TypeError",
        message: "window boom",
        stack: "TypeError: window boom\n    at main (/app/main.ts:10:4)",
      },
    })
    expect(fetches).toHaveLength(3)
    expect(fetches[2]!.url).toBe("/__kiko/errors")
    expect(fetches[2]!.payload).toMatchObject({
      name: "TypeError",
      message: "window boom",
      kind: "window-error",
      phase: "client",
      request: "http://localhost/page",
      meta: {
        source: "/app/main.ts:10:4",
        filename: "/app/main.ts",
        lineno: 10,
        colno: 4,
      },
    })
    expect(fetches[2]!.payload.stack).toContain("at main")
    expect(overlay.textContent).toContain("window-error")
    expect(overlay.textContent).toContain("/app/main.ts:10:4")

    listeners.unhandledrejection![0]!({ reason: new Error("nope") })
    expect(fetches).toHaveLength(4)
    expect(fetches[3]!.payload).toMatchObject({
      name: "Error",
      message: "nope",
      kind: "unhandledrejection",
      phase: "client",
      request: "http://localhost/page",
      meta: { source: "unhandledrejection" },
    })
    expect(overlay.textContent).toContain("unhandledrejection")
    expect(overlay.textContent).toContain("nope")

    for (let index = 0; index < 8; index++) reportError(`e${index}`)
    const list = overlay.children[1]!
    expect(list.children).toHaveLength(6)
    expect(overlay.textContent).toContain("6 issues")
    expect(overlay.textContent).toContain("e7")
    expect(overlay.textContent).not.toContain("e0")

    const closeButton = overlay.findAll(element => element.tagName === "button")[0]!
    expect(closeButton.attributes["aria-label"]).toBe("Close kiko devtools overlay")
    const fetchesBeforeClose = fetches.length
    closeButton.listeners.click![0]!({})
    expect(root.children).toHaveLength(0)
    reportError("after close")
    expect(fetches).toHaveLength(fetchesBeforeClose + 1)
    expect(root.children).toHaveLength(0)

    const listenersBeforeReinject = listeners.error!.length
    browser.run()
    expect(listeners.error).toHaveLength(listenersBeforeReinject)
  })

  it("sends to custom endpoint URLs", () => {
    const browser = createFakeBrowser(
      createOverlayScript({ endpoint: "https://dev.example/__kiko/errors" }),
    )
    browser.window["__kikoReportError"]("custom")
    browser.window["__kikoReportMismatch"]({ kind: "text", message: "m" })
    expect(browser.fetches[0]!.url).toBe("https://dev.example/__kiko/errors")
    expect(browser.fetches[1]!.url).toBe("https://dev.example/__kiko/mismatches")
  })
})
