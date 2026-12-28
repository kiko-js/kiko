import { describe, it, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"

/**
 * Production build guards for `@kikojs/dom`.
 *
 * The browser entries must DCE the HMR hooks (and any HMR/parser dependency);
 * the SSR entry must keep the server APIs; and each entry must only carry its
 * own side. The bundler replaces `process.env.NODE_ENV` with a literal, which
 * is what enables the DCE — simulate production/development builds with
 * `Bun.build`'s `define`.
 */

const ENTRY = new URL("../src/index.ts", import.meta.url).pathname
const SERVER_ENTRY = new URL("../src/server.ts", import.meta.url).pathname

/** HMR-only markers: none may appear in a production browser bundle. */
const HMR_MARKERS = [
  "kiko:hmr",
  "takeSignal",
  "beginRenderScope",
  "endRenderScope",
  "installHmr",
  "moduleUpdated",
  "acceptHmrModule",
  "kiko:hmr:client",
  "EventSource",
]

async function bundle(
  nodeEnv: "production" | "development",
  entry: string = ENTRY,
  target: "browser" | "node" = "browser",
): Promise<string> {
  const result = await Bun.build({
    entrypoints: [entry],
    target,
    minify: true,
    define: { "process.env.NODE_ENV": JSON.stringify(nodeEnv) },
  })
  if (!result.success) throw new Error(result.logs.map(String).join("\n"))
  return await result.outputs[0]!.text()
}

describe("production build — client entry", () => {
  it("strips HMR hooks from @kikojs/dom", async () => {
    const code = await bundle("production")
    for (const marker of HMR_MARKERS) {
      expect(code, marker).not.toContain(marker)
    }
  })

  it("keeps HMR hooks in development", async () => {
    const code = await bundle("development")
    expect(code).toContain("kiko:hmr")
    expect(code).toContain("takeSignal")
    expect(code).toContain("beginRenderScope")
    expect(code).toContain("endRenderScope")
  })

  it("never bundles @kikojs/hmr or oxc-parser", async () => {
    for (const nodeEnv of ["production", "development"] as const) {
      const code = await bundle(nodeEnv)
      // Error messages may mention package names; assert no real module dep.
      expect(code).not.toMatch(/(?:from|import)\s*["']@kikojs\/hmr/)
      expect(code).not.toContain('require("@kikojs/hmr")')
      expect(code).not.toContain("installHmr")
      expect(code).not.toContain("oxc-parser")
    }
  })

  it("omits the SSR runtime and node-only code from the client bundle", async () => {
    // Client consumers must never pull the server entry: no `node:async_hooks`
    // / AsyncLocalStorage, no SSR walkers, no state-script helpers.
    const code = await bundle("production")
    for (const marker of [
      "node:async_hooks",
      "AsyncLocalStorage",
      "renderToFragment",
      "renderToStream",
      "renderToPage",
      "withSSRScope",
      "signalStateScript",
      "ssrRuntime",
    ]) {
      expect(code, marker).not.toContain(marker)
    }
    // Scoped-style rewriting IS client code — it must be present.
    expect(code).toContain("data-kiko-v")
  })

  it("is a functioning client bundle (imports and exposes createSignal)", async () => {
    // Smoke-test the actual emitted artifact: a build that tree-shakes the
    // wrong thing or emits a broken facade fails here even when marker checks
    // pass.
    // `signal-polyfill` is a peer dependency: keep it external so the temporary
    // artifact resolves the same installed copy as the rest of the process.
    // Bundling it would create a second polyfill instance and the runtime
    // singleton guard would (correctly) reject it. Build inside the package so
    // node resolution from the temp directory still reaches workspace deps.
    const dir = await mkdtemp(join(import.meta.dir, ".kiko-build-"))
    const result = await Bun.build({
      entrypoints: [ENTRY],
      target: "browser",
      format: "esm",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      external: ["signal-polyfill"],
      outdir: dir,
    })
    expect(result.success).toBe(true)
    try {
      const mod = (await import(join(dir, "index.js"))) as {
        createSignal: (v: number) => { get(): number; set(v: number): void }
        hydrate: unknown
        render: unknown
      }
      const sig = mod.createSignal(1)
      expect(sig.get()).toBe(1)
      sig.set(2)
      expect(sig.get()).toBe(2)
      expect(typeof mod.hydrate).toBe("function")
      expect(typeof mod.render).toBe("function")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("without a NODE_ENV define the dev branch is kept (bundler decides at consumer build time)", async () => {
    // The published library build (scripts/build-lib.ts, esbuild) must NOT
    // bake `process.env.NODE_ENV` in: it self-defines the expression so the
    // *consumer's* bundler performs the replacement at their build time. If
    // the library folded it to production/minified, dev consumers could never
    // turn HMR on (and the HMR hook would be stripped from the published dist).
    const { build } = await import("esbuild")
    const result = await build({
      entryPoints: [ENTRY],
      bundle: true,
      write: false,
      format: "esm",
      platform: "browser",
      target: ["es2020"],
      minify: true,
      define: { "process.env.NODE_ENV": "process.env.NODE_ENV" },
    })
    const code = result.outputFiles[0]!.text
    expect(code).toContain("kiko:hmr")
    expect(code).toContain("takeSignal")
    // The gate must survive so a dev consumer bundler can fold it to
    // "development"; a baked-in literal would already be gone.
    expect(code).toContain("process.env.NODE_ENV")
  })
})

describe("production build — server entry", () => {
  it("keeps the SSR APIs and strips client-only HMR hooks", async () => {
    const code = await bundle("production", SERVER_ENTRY, "node")
    for (const marker of HMR_MARKERS) {
      expect(code, marker).not.toContain(marker)
    }
    for (const marker of [
      "renderToFragment",
      "renderToStream",
      "renderToPage",
      "renderToStreamPage",
      "withSSRScope",
      "signalStateScript",
      "AsyncLocalStorage",
    ]) {
      expect(code, marker).toContain(marker)
    }
  })

  it("pulls in the async_hooks scope but not DOM rendering internals", async () => {
    const code = await bundle("production", SERVER_ENTRY, "node")
    // Request-scoped SSR requires AsyncLocalStorage; the HTTP cleanup path
    // marks the entry side-effectful so registration survives tree-shaking.
    expect(code).toContain("node:async_hooks")
    expect(code).toContain("AsyncLocalStorage")
    // The server entry must not pull in the HMR client/parser machinery.
    expect(code).not.toContain("installHmr")
    expect(code).not.toContain("oxc-parser")
  })

  it("emits the streaming Suspense protocol in the server bundle", async () => {
    const code = await bundle("production", SERVER_ENTRY, "node")
    expect(code).toContain("suspend-fallback")
    expect(code).toContain("data-kiko-suspend")
  })
})
