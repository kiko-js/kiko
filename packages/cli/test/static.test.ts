import { afterAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { createReloadHub } from "../src/sse"
import { decodeStaticPath, mimeTypeFor, resolveStaticFile, tryServeStatic } from "../src/static"

const tempDirs: string[] = []
async function makeStaticDir(): Promise<string> {
  const tempDir = await mkdtemp(join(import.meta.dir, ".tmp-static-"))
  tempDirs.push(tempDir)
  await mkdir(join(tempDir, "about"), { recursive: true })
  await mkdir(join(tempDir, "assets"), { recursive: true })
  await writeFile(join(tempDir, "index.html"), "<h1>home</h1>")
  await writeFile(join(tempDir, "about", "index.html"), "<h1>about</h1>")
  await writeFile(join(tempDir, "assets", "app-abc123.js"), "console.log(1)")
  await writeFile(join(tempDir, "robots.txt"), "User-agent: *")
  return tempDir
}

afterAll(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true })
})

describe("static file helpers", () => {
  test("decodeStaticPath rejects traversal and malformed encodings", () => {
    expect(decodeStaticPath("/")).toBe("")
    expect(decodeStaticPath("/about/")).toBe("about")
    expect(decodeStaticPath("/assets/app.js")).toBe("assets/app.js")
    expect(decodeStaticPath("/%2e%2e/secret")).toBeNull()
    expect(decodeStaticPath("/a/../b")).toBeNull()
    expect(decodeStaticPath("/%E0%A4%A")).toBeNull()
    expect(decodeStaticPath("/%00")).toBeNull()
  })

  test("mime types cover build output", () => {
    expect(mimeTypeFor("a.html")).toContain("text/html")
    expect(mimeTypeFor("a.js")).toContain("text/javascript")
    expect(mimeTypeFor("a.css")).toContain("text/css")
    expect(mimeTypeFor("a.json")).toContain("application/json")
    expect(mimeTypeFor("a.map")).toContain("application/json")
    expect(mimeTypeFor("a.svg")).toBe("image/svg+xml")
    expect(mimeTypeFor("a.unknown")).toBe("application/octet-stream")
  })

  test("resolveStaticFile supports directory index and .html fallback", async () => {
    const dir = await makeStaticDir()
    expect((await resolveStaticFile(dir, "/"))?.relative).toBe("index.html")
    expect((await resolveStaticFile(dir, "/about"))?.relative).toBe("about/index.html")
    expect((await resolveStaticFile(dir, "/about/"))?.relative).toBe("about/index.html")
    expect((await resolveStaticFile(dir, "/assets/app-abc123.js"))?.relative).toBe(
      "assets/app-abc123.js",
    )
    expect(await resolveStaticFile(dir, "/missing")).toBeNull()
    expect(await resolveStaticFile(dir, "/../etc/passwd")).toBeNull()
  })

  test("tryServeStatic serves GET/HEAD and returns null otherwise", async () => {
    const dir = await makeStaticDir()
    const home = await tryServeStatic(dir, new Request("http://localhost/"), {
      cacheControl: () => "no-cache",
    })
    expect(home?.status).toBe(200)
    expect(home?.headers.get("content-type")).toContain("text/html")
    expect(home?.headers.get("cache-control")).toBe("no-cache")
    expect(await home?.text()).toBe("<h1>home</h1>")

    const head = await tryServeStatic(
      dir,
      new Request("http://localhost/robots.txt", { method: "HEAD" }),
    )
    expect(head?.status).toBe(200)
    expect(head?.headers.get("content-length")).toBe("13")
    expect(await head?.text()).toBe("")

    expect(await tryServeStatic(dir, new Request("http://localhost/missing"))).toBeNull()
    expect(
      await tryServeStatic(dir, new Request("http://localhost/", { method: "POST" })),
    ).toBeNull()
    const outside = await tryServeStatic(dir, new Request("http://localhost/%2e%2e/secret"))
    expect(outside).toBeNull()
  })
})

describe("dev reload SSE hub", () => {
  test("ignores non-hmr paths and broadcasts reload events", async () => {
    const hub = createReloadHub()
    expect(hub.handle(new Request("http://localhost/__kiko/inspect"))).toBeNull()
    expect(hub.handle(new Request("http://localhost/__kiko/hmr", { method: "POST" }))?.status).toBe(
      405,
    )

    const response = hub.handle(new Request("http://localhost/__kiko/hmr"))
    expect(response?.status).toBe(200)
    expect(response?.headers.get("content-type")).toContain("text/event-stream")
    expect(response?.headers.get("cache-control")).toContain("no-cache")

    const reader = response!.body!.getReader()
    const decoder = new TextDecoder()
    const first = await reader.read()
    expect(decoder.decode(first.value)).toContain(": connected")
    expect(hub.clients).toBe(1)

    hub.broadcast("reload", { reason: "changed" })
    const second = await reader.read()
    const payload = decoder.decode(second.value)
    expect(payload).toContain("event: reload")
    expect(payload).toContain('"reason":"changed"')

    await reader.cancel()
    hub.close()
    expect(hub.clients).toBe(0)
  })
})
