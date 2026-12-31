import { afterAll, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { makeProject, removeProject, runCliInProcess, spawnCliServer } from "./helpers"

const tempDirs: string[] = []
async function project(fixture: "basic" | "custom"): Promise<string> {
  const dir = await makeProject(fixture)
  tempDirs.push(dir)
  return dir
}

afterAll(async () => {
  for (const dir of tempDirs) await removeProject(dir)
})

async function buildProject(
  dir: string,
): Promise<{ code: number; stdout: string; stderr: string; entry: string }> {
  const result = await runCliInProcess(["build", dir], { cwd: dir, env: {} })
  let entry: string | null = null
  const manifestPath = join(dir, "dist", "client", "manifest.json")
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { entry: string }
    entry = manifest.entry
  }
  return { ...result, entry: entry ?? "" }
}

describe("kiko build", () => {
  test("builds a hashed client entry, manifest and server manifest", async () => {
    const dir = await project("basic")
    const result = await buildProject(dir)
    expect(result.code).toBe(0)
    expect(result.stderr).toBe("")
    expect(result.stdout).toContain("kiko build complete")

    const manifest = JSON.parse(
      await readFile(join(dir, "dist", "client", "manifest.json"), "utf8"),
    ) as {
      version: number
      entry: string
      chunks: string[]
      assets: string[]
      files: string[]
    }
    expect(manifest.version).toBe(1)
    expect(manifest.entry).toMatch(/^client-[a-z0-9]+\.js$/)
    expect(manifest.files).toContain(manifest.entry)
    expect(manifest.files).toContain(`${manifest.entry}.map`)
    expect(existsSync(join(dir, "dist", "client", manifest.entry))).toBe(true)
    expect(existsSync(join(dir, "dist", "client", `${manifest.entry}.map`))).toBe(true)
    expect(result.stdout).toContain(`/${manifest.entry}`)

    const serverManifest = JSON.parse(
      await readFile(join(dir, "dist", "server", "manifest.json"), "utf8"),
    ) as { appEntry: string; clientEntry: string; entry: string; clientDir: string }
    expect(serverManifest.appEntry).toBe("src/app.tsx")
    expect(serverManifest.clientEntry).toBe(`/${manifest.entry}`)
    expect(serverManifest.entry).toBe(manifest.entry)
    expect(serverManifest.clientDir).toBe("dist/client")
  })

  test("honours --out for the client directory", async () => {
    const dir = await project("basic")
    const result = await runCliInProcess(["build", dir, "--out", "public/assets"], {
      cwd: dir,
      env: {},
    })
    expect(result.code).toBe(0)
    expect(existsSync(join(dir, "public", "assets", "manifest.json"))).toBe(true)
    expect(existsSync(join(dir, "public", "server", "manifest.json"))).toBe(true)
    expect(existsSync(join(dir, "dist"))).toBe(false)
  })

  test("exits 1 with readable errors when the client build fails", async () => {
    const dir = await project("basic")
    await writeFile(join(dir, "src", "client.tsx"), "const broken = (;\n")
    const result = await buildProject(dir)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("client build failed")
    expect(result.stderr).toContain("src/client.tsx")
    expect(existsSync(join(dir, "dist", "client", "manifest.json"))).toBe(false)
  })

  test("exits 1 and names the missing export when the app module is invalid", async () => {
    const dir = await project("basic")
    const appPath = join(dir, "src", "app.tsx")
    const source = await readFile(appPath, "utf8")
    await writeFile(appPath, source.replace("export function render(", "function render("))
    const result = await buildProject(dir)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("src/app.tsx")
    expect(result.stderr).toContain("must export")
    expect(result.stderr).toContain("render")
  })

  test("exits 1 when the client entry is missing", async () => {
    const dir = await project("basic")
    const { rm } = await import("node:fs/promises")
    await rm(join(dir, "src", "client.tsx"))
    const build = await runCliInProcess(["build", dir], { cwd: dir, env: {} })
    expect(build.code).toBe(1)
    expect(build.stderr).toContain("client entry not found")
  })
})

describe("kiko generate", () => {
  test("pre-renders static routes after build with the hashed client entry", async () => {
    const dir = await project("basic")
    const build = await buildProject(dir)
    expect(build.code).toBe(0)
    const result = await runCliInProcess(["generate", dir], { cwd: dir, env: {} })
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("kiko generate wrote 2 pages")

    const home = await readFile(join(dir, "dist", "static", "index.html"), "utf8")
    expect(home).toContain("kiko fixture home")
    expect(home).toContain(`/${build.entry}`)
    expect(home).toContain("<title>Fixture Home</title>")
    const about = await readFile(join(dir, "dist", "static", "about", "index.html"), "utf8")
    expect(about).toContain("kiko fixture about")
    expect(about).toContain("<title>Fixture About</title>")
    expect(existsSync(join(dir, "dist", "static", "404", "index.html"))).toBe(false)
  })

  test("uses custom document(ctx) and getStaticPaths()", async () => {
    const dir = await project("custom")
    const build = await buildProject(dir)
    expect(build.code).toBe(0)
    const result = await runCliInProcess(["generate", dir, "--out", "dist/pages"], {
      cwd: dir,
      env: {},
    })
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("kiko generate wrote 2 pages")
    const home = await readFile(join(dir, "dist", "pages", "index.html"), "utf8")
    expect(home).toContain('data-doc="custom"')
    expect(home).toContain("kiko custom doc home")
    expect(home).toContain("<li>one</li>")
    expect(home).toContain(`/${build.entry}`)
    const extra = await readFile(join(dir, "dist", "pages", "extra", "index.html"), "utf8")
    expect(extra).toContain("kiko custom doc extra")
    expect(result.stdout).toContain("/extra")
  })
})

describe("kiko check", () => {
  test("passes through --json, text diagnostics and exit codes", async () => {
    const dir = await project("basic")
    const jsonRun = await runCliInProcess(["check", dir, "--json"], { cwd: dir, env: {} })
    expect(jsonRun.code).toBe(0)
    const parsed = JSON.parse(jsonRun.stdout) as {
      diagnostics: unknown[]
      files: number
      errorCount: number
      warningCount: number
    }
    expect(parsed.files).toBeGreaterThanOrEqual(2)
    expect(parsed.errorCount).toBe(0)
    expect(Array.isArray(parsed.diagnostics)).toBe(true)

    const cleanText = await runCliInProcess(["check", dir], { cwd: dir, env: {} })
    expect(cleanText.code).toBe(0)
    expect(cleanText.stdout).toBe("")

    await writeFile(
      join(dir, "src", "bad.tsx"),
      [
        "/** @jsxImportSource @kikojs/dom */",
        'import { Show } from "@kikojs/dom"',
        "export function Bad() {",
        "  return <Show when={() => true}><p>bad</p></Show>",
        "}",
        "",
      ].join("\n"),
    )
    const badJson = await runCliInProcess(["check", dir, "--json"], { cwd: dir, env: {} })
    expect(badJson.code).toBe(1)
    const bad = JSON.parse(badJson.stdout) as {
      diagnostics: Array<{ severity: string; message: string; file: string }>
      errorCount: number
    }
    expect(bad.errorCount).toBeGreaterThan(0)
    expect(bad.diagnostics.length).toBeGreaterThan(0)
    expect(bad.diagnostics.some(diagnostic => diagnostic.file.includes("bad.tsx"))).toBe(true)

    const badText = await runCliInProcess(["check", dir, "src/bad.tsx"], { cwd: dir, env: {} })
    expect(badText.code).toBe(1)
    expect(badText.stdout).toContain("bad.tsx")

    const missing = await runCliInProcess(["check", dir, "src/nope.tsx"], { cwd: dir, env: {} })
    expect(missing.code).toBe(2)
    expect(missing.stderr).toContain("check path not found")
  })
})

describe("kiko preview", () => {
  test("serves dist/static and falls back to dist/client assets", async () => {
    const dir = await project("basic")
    const build = await buildProject(dir)
    expect(build.code).toBe(0)
    expect((await runCliInProcess(["generate", dir], { cwd: dir, env: {} })).code).toBe(0)

    const server = await spawnCliServer(["preview", dir, "--port", "0", "--host", "127.0.0.1"], dir)
    try {
      const home = await fetch(server.url + "/")
      expect(home.status).toBe(200)
      expect(home.headers.get("content-type")).toContain("text/html")
      expect(await home.text()).toContain("kiko fixture home")

      const about = await fetch(server.url + "/about")
      expect(about.status).toBe(200)
      expect(await about.text()).toContain("kiko fixture about")

      const asset = await fetch(server.url + "/" + build.entry)
      expect(asset.status).toBe(200)
      expect(asset.headers.get("content-type")).toContain("text/javascript")
      expect(await asset.text()).toContain("kiko fixture home")

      expect((await fetch(server.url + "/missing")).status).toBe(404)
      expect((await fetch(server.url + "/", { method: "POST" })).status).toBe(405)
    } finally {
      await server.stop()
    }
  })
})

describe("kiko start", () => {
  test("serves the production app + static client and hides /__kiko by default", async () => {
    const dir = await project("basic")
    const build = await buildProject(dir)
    expect(build.code).toBe(0)

    const server = await spawnCliServer(["start", dir, "--port", "0", "--host", "127.0.0.1"], dir)
    try {
      const home = await fetch(server.url + "/")
      expect(home.status).toBe(200)
      const html = await home.text()
      expect(html).toContain("kiko fixture home")
      expect(html).toContain(`/${build.entry}`)

      const asset = await fetch(server.url + "/" + build.entry)
      expect(asset.status).toBe(200)
      expect(asset.headers.get("content-type")).toContain("text/javascript")
      expect(asset.headers.get("cache-control")).toContain("immutable")
      expect(await asset.text()).toContain("kiko fixture home")

      const missingRoute = await fetch(server.url + "/missing")
      expect(missingRoute.status).toBe(404)
      expect(await missingRoute.text()).toContain("fixture 404")

      const devtools = await fetch(server.url + "/__kiko/inspect")
      expect(devtools.status).toBe(404)
    } finally {
      await server.stop()
    }

    const withDevtools = await spawnCliServer(
      ["start", dir, "--port", "0", "--host", "127.0.0.1", "--devtools"],
      dir,
    )
    try {
      const inspect = await fetch(withDevtools.url + "/__kiko/inspect")
      expect(inspect.status).toBe(200)
      const snapshot = (await inspect.json()) as { name: string; routes: Array<{ path: string }> }
      expect(snapshot.name).toBe("kiko-devtools")
      expect(snapshot.routes.some(route => route.path === "/")).toBe(true)
      const errors = await fetch(withDevtools.url + "/__kiko/errors")
      expect(errors.status).toBe(200)
      expect(((await errors.json()) as { errors: unknown[] }).errors).toEqual([])
    } finally {
      await withDevtools.stop()
    }
  }, 30_000)

  test("fails fast with a hint when no client build exists", async () => {
    const dir = await project("basic")
    const result = await runCliInProcess(["start", dir], { cwd: dir, env: {} })
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("kiko build")
  })
})

describe("kiko dev", () => {
  test("serves SSR + client bundle + devtools, injects the overlay reporter, and reloads on change", async () => {
    const dir = await project("basic")
    const server = await spawnCliServer(["dev", dir, "--port", "0", "--host", "127.0.0.1"], dir)
    try {
      // Initial SSR page (default app document) with the injected dev script.
      const home = await fetch(server.url + "/")
      expect(home.status).toBe(200)
      const html = await home.text()
      expect(html).toContain("kiko fixture home")
      expect(html).toContain('src="/client.js"')
      expect(html).toContain("__kikoReportMismatch")

      // Dev client bundle: user client + SSE reload wrapper (stable /client.js name).
      const client = await fetch(server.url + "/client.js")
      expect(client.status).toBe(200)
      expect(client.headers.get("content-type")).toContain("text/javascript")
      expect(client.headers.get("cache-control")).toContain("no-store")
      const clientSource = await client.text()
      expect(clientSource).toContain("/__kiko/hmr")
      expect(clientSource).toContain("kiko fixture home")

      // Devtools endpoints.
      const inspectRes = await fetch(server.url + "/__kiko/inspect")
      expect(inspectRes.status).toBe(200)
      const inspect = (await inspectRes.json()) as {
        name: string
        routes: Array<{ path: string }>
        health: { status: string }
      }
      expect(inspect.name).toBe("kiko-devtools")
      expect(inspect.routes.some(route => route.path === "/")).toBe(true)
      expect(inspect.health.status).toBe("ok")
      const errorsRes = await fetch(server.url + "/__kiko/errors")
      expect(errorsRes.status).toBe(200)
      expect(((await errorsRes.json()) as { errors: unknown[] }).errors).toEqual([])

      // Subscribe to SSE and trigger a server + client rebuild.
      const controller = new AbortController()
      const sse = await fetch(server.url + "/__kiko/hmr", { signal: controller.signal })
      expect(sse.status).toBe(200)
      expect(sse.headers.get("content-type")).toContain("text/event-stream")
      const reader = sse.body!.getReader()
      const decoder = new TextDecoder()
      const firstChunk = await reader.read()
      expect(decoder.decode(firstChunk.value)).toContain(": connected")

      const appPath = join(dir, "src", "app.tsx")
      const appSource = await readFile(appPath, "utf8")
      await writeFile(appPath, appSource.replace("kiko fixture home", "kiko fixture home v2"))

      const waitForEvent = async (fragment: string): Promise<string> => {
        let buffer = ""
        const deadline = Date.now() + 15_000
        for (;;) {
          const remaining = deadline - Date.now()
          if (remaining <= 0)
            throw new Error(`timed out waiting for SSE "${fragment}"; saw: ${buffer}`)
          const next = await Promise.race([
            reader.read(),
            Bun.sleep(remaining).then(() => ({ done: true as const, value: undefined })),
          ])
          if (next.done)
            throw new Error(`SSE closed while waiting for "${fragment}"; saw: ${buffer}`)
          buffer += decoder.decode(next.value, { stream: true })
          if (buffer.includes(fragment)) return buffer
        }
      }

      const reloadChunk = await waitForEvent("event: reload")
      expect(reloadChunk).toContain("event: reload")

      // Server module (app.tsx) was re-imported: the response reflects the edit.
      const homeV2 = await (await fetch(server.url + "/")).text()
      expect(homeV2).toContain("kiko fixture home v2")

      // Break the client entry: build errors are recorded and exposed on
      // /__kiko/errors; the previous client bundle is kept and the app reloads.
      const clientPath = join(dir, "src", "client.tsx")
      const clientSourceFile = await readFile(clientPath, "utf8")
      await writeFile(clientPath, clientSourceFile + "\nconst broken = (;\n")
      await waitForEvent("event: reload")

      const failedErrors = (await (await fetch(server.url + "/__kiko/errors")).json()) as {
        errors: Array<{ message: string; phase?: string; kind?: string }>
      }
      expect(
        failedErrors.errors.some(
          error =>
            error.phase === "build" ||
            error.kind === "build" ||
            error.message.includes("client.tsx"),
        ),
      ).toBe(true)
      const inspectFailed = (await (await fetch(server.url + "/__kiko/inspect")).json()) as {
        state: { buildErrors?: unknown[] }
        health: { buildErrors: number; status: string }
      }
      expect(Array.isArray(inspectFailed.state.buildErrors)).toBe(true)
      expect((inspectFailed.state.buildErrors ?? []).length).toBeGreaterThan(0)
      expect(inspectFailed.health.buildErrors).toBeGreaterThan(0)
      // Stale-good bundle remains available.
      expect((await fetch(server.url + "/client.js")).status).toBe(200)

      // Fix the client entry; a further save clears build errors.
      await writeFile(clientPath, clientSourceFile)
      await waitForEvent("event: reload")
      const inspectRecovered = (await (await fetch(server.url + "/__kiko/inspect")).json()) as {
        state: { buildErrors?: unknown[] }
        health: { buildErrors: number }
      }
      expect(inspectRecovered.state.buildErrors ?? []).toEqual([])
      expect(inspectRecovered.health.buildErrors).toBe(0)

      controller.abort()
      await reader.cancel().catch(() => {})
    } finally {
      await server.stop()
    }
  }, 60_000)

  test("exits 1 with clear messages when app/client entries are missing", async () => {
    const dir = await project("basic")
    const clientPath = join(dir, "src", "client.tsx")
    const appPath = join(dir, "src", "app.tsx")
    const clientSource = await readFile(clientPath, "utf8")
    const appSource = await readFile(appPath, "utf8")

    await writeFile(clientPath, clientSource)
    // Remove the app module first.
    await writeFile(appPath, "")
    const missingApp = await runCliInProcess(["dev", dir], { cwd: dir, env: {} })
    expect(missingApp.code).toBe(1)
    expect(missingApp.stderr).toContain("must export")

    // Restore app, remove client.
    await writeFile(appPath, appSource)
    await import("node:fs/promises").then(fs => fs.rm(clientPath))
    const missingClient = await runCliInProcess(["dev", dir], { cwd: dir, env: {} })
    expect(missingClient.code).toBe(1)
    expect(missingClient.stderr).toContain("client entry not found")
  })
})
