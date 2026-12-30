import { describe, it, expect } from "bun:test"
import { createServer as createHttpServer } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer as createViteServer, type ResolvedConfig, type ViteDevServer } from "vite"
import { kikoHmr, type KikoVitePlugin } from "../src/vite/index"
import { decodeHmrMessage } from "../src/protocol"

type Transform = (code: string, id: string) => { code: string; map: null } | null

function transformOf(plugin: KikoVitePlugin): Transform {
  const hook = plugin.transform
  if (!hook || typeof hook !== "function") throw new Error("plugin has no transform hook")
  return hook as unknown as Transform
}

function configResolved(
  plugin: KikoVitePlugin,
  config: { root: string; command: "serve" | "build" },
): void {
  const hook = plugin.configResolved
  if (!hook || typeof hook !== "function") throw new Error("plugin has no configResolved hook")
  hook.call({} as never, config as unknown as ResolvedConfig)
}

async function captureWarn<T>(run: () => T): Promise<{ result: T; warnings: string[] }> {
  const warnings: string[] = []
  const original = console.warn
  console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "))
  try {
    return { result: run(), warnings }
  } finally {
    console.warn = original
  }
}

const ENTRY = `export function Counter() {
  return <button>+1</button>
}
`

describe("kikoHmr Vite plugin identity", () => {
  it("is a dev-only, pre plugin with an api slot", () => {
    const plugin = kikoHmr()
    expect(plugin.name).toBe("kiko-hmr")
    expect(plugin.apply).toBe("serve")
    expect(plugin.enforce).toBe("pre")
    expect(plugin.api).toEqual({})
  })
})

describe("kikoHmr Vite transform", () => {
  it("rewrites project components with Vite self-accept glue", async () => {
    const root = await mkdtemp(join(tmpdir(), "kiko-vite-root-"))
    const file = join(root, "src", "counter.tsx")
    await mkdir(join(root, "src"), { recursive: true })
    await writeFile(file, ENTRY)

    const plugin = kikoHmr({ root })
    const result = transformOf(plugin)(ENTRY, file)
    expect(result).not.toBeNull()
    const code = result!.code
    expect(code).toContain(`__kiko_hmr.ref("src/counter.tsx", "Counter"`)
    expect(code).toContain(`__kiko_hmr.beginModule("src/counter.tsx")`)
    expect(code).toContain("import.meta.hot.accept")
    expect(code).toContain("__kiko_hmr.moduleUpdated")
    expect(code).toContain("__kiko_acceptHmrModule")
    expect(code).toContain('from "@kikojs/dom/hmr"')
    expect(code).toContain('from "@kikojs/hmr/client"')
  })

  it("strips Vite query/hash suffixes before resolving module ids", async () => {
    const root = await mkdtemp(join(tmpdir(), "kiko-vite-query-"))
    const file = join(root, "src", "App.tsx")
    await mkdir(join(root, "src"), { recursive: true })
    await writeFile(file, ENTRY)

    const plugin = kikoHmr({ root })
    const result = transformOf(plugin)(ENTRY, `${file}?t=1234#frag`)
    expect(result?.code).toContain('__kiko_hmr.ref("src/App.tsx", "Counter"')
  })

  it("uses Vite's resolved config.root when no root option is given", async () => {
    const root = await mkdtemp(join(tmpdir(), "kiko-vite-config-"))
    const file = join(root, "counter.tsx")
    await writeFile(file, ENTRY)

    const plugin = kikoHmr()
    configResolved(plugin, { root, command: "serve" })
    const result = transformOf(plugin)(ENTRY, file)
    expect(result?.code).toContain('__kiko_hmr.beginModule("counter.tsx")')
  })

  it("does not transform during build", async () => {
    const root = await mkdtemp(join(tmpdir(), "kiko-vite-build-"))
    const file = join(root, "counter.tsx")
    await writeFile(file, ENTRY)

    const plugin = kikoHmr({ root })
    configResolved(plugin, { root, command: "build" })
    expect(transformOf(plugin)(ENTRY, file)).toBeNull()
  })

  it("leaves framework sources outside root and node_modules untouched", async () => {
    const base = await mkdtemp(join(tmpdir(), "kiko-vite-scope-"))
    const root = join(base, "app")
    const framework = join(base, "packages", "dom", "src")
    await mkdir(root, { recursive: true })
    await mkdir(framework, { recursive: true })
    const outside = join(framework, "jsx-runtime.tsx")
    const dep = join(root, "node_modules", "pkg", "App.tsx")
    await mkdir(join(root, "node_modules", "pkg"), { recursive: true })
    await writeFile(outside, ENTRY)
    await writeFile(dep, ENTRY)

    const plugin = kikoHmr({ root })
    const transform = transformOf(plugin)
    expect(transform(ENTRY, outside)).toBeNull()
    expect(transform(ENTRY, dep)).toBeNull()
    expect(transform(ENTRY, root)).toBeNull()
    expect(transform(ENTRY, "\0virtual:mod")).toBeNull()
  })

  it("honors include and custom runtime/client modules", async () => {
    const root = await mkdtemp(join(tmpdir(), "kiko-vite-custom-"))
    const tsx = join(root, "widget.tsx")
    const ts = join(root, "store.ts")
    await writeFile(tsx, ENTRY)
    await writeFile(ts, "export const x = 1\n")

    const plugin = kikoHmr({
      root,
      include: /\.tsx$/,
      runtimeModule: "@custom/dom-hmr",
      clientModule: "@custom/hmr-client",
    })
    const transform = transformOf(plugin)
    const result = transform(ENTRY, tsx)
    expect(result?.code).toContain('from "@custom/dom-hmr"')
    expect(result?.code).toContain('from "@custom/hmr-client"')
    expect(transform("export const x = 1\n", ts)).toBeNull()
  })

  it("skips the endpoint client when clientModule is false or the endpoint is disabled", async () => {
    const root = await mkdtemp(join(tmpdir(), "kiko-vite-no-client-"))
    const file = join(root, "counter.tsx")
    await writeFile(file, ENTRY)

    const explicit = transformOf(kikoHmr({ root, clientModule: false }))(ENTRY, file)
    expect(explicit?.code).not.toContain("__kiko_acceptHmrModule")
    expect(explicit?.code).not.toContain("@kikojs/hmr/client")
    expect(explicit?.code).toContain("import.meta.hot.accept")

    const disabled = transformOf(kikoHmr({ root, path: false }))(ENTRY, file)
    expect(disabled?.code).not.toContain("__kiko_acceptHmrModule")
    expect(disabled?.code).toContain("import.meta.hot.accept")
  })

  it("warns and serves the original module when parsing fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "kiko-vite-broken-"))
    const file = join(root, "broken.tsx")
    const source = "export const = broken\n"
    await writeFile(file, source)

    const plugin = kikoHmr({ root })
    const { result, warnings } = await captureWarn(() => transformOf(plugin)(source, file))
    expect(result).toBeNull()
    expect(warnings.length).toBe(1)
    expect(warnings[0]).toContain("[kiko hmr] could not parse")
    expect(warnings[0]).toContain(file)
  })
})

describe("kikoHmr Vite server endpoint", () => {
  it("mounts the /hmr endpoint on Vite middleware and closes it with the http server", async () => {
    const root = await mkdtemp(join(tmpdir(), "kiko-vite-server-"))
    const httpServer = createHttpServer()
    const middlewares: ((req: never, res: never, next: () => void) => void)[] = []
    const fakeServer = {
      middlewares: {
        use(fn: (req: never, res: never, next: () => void) => void) {
          middlewares.push(fn)
        },
      },
      httpServer,
    } as unknown as ViteDevServer

    const plugin = kikoHmr({ root, heartbeatMs: 0 })
    const configureServer = plugin.configureServer
    if (!configureServer || typeof configureServer !== "function") throw new Error("no hook")
    configureServer.call({} as never, fakeServer)
    expect(middlewares.length).toBe(1)
    expect(plugin.api.hmr).toBeDefined()

    const handler = middlewares[0]!
    const server = createHttpServer((req, res) => {
      handler(req as never, res as never, () => {
        res.statusCode = 404
        res.end("miss")
      })
    })
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()))
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("no port")
    try {
      const miss = await fetch(`http://127.0.0.1:${address.port}/other`)
      expect(miss.status).toBe(404)
      expect(await miss.text()).toBe("miss")

      const response = await fetch(`http://127.0.0.1:${address.port}/hmr`)
      expect(response.headers.get("content-type")).toContain("text/event-stream")
      const reader = response.body!.getReader()
      const { value } = await reader.read()
      const frame = new TextDecoder().decode(value)
      const data = frame
        .split("\n")
        .find(line => line.startsWith("data: "))
        ?.slice("data: ".length)
      expect(decodeHmrMessage(data ?? "")).toMatchObject({ type: "connected" })
      plugin.api.hmr?.publish("src/app.tsx")
      await reader.cancel()

      httpServer.emit("close")
      expect(plugin.api.hmr).toBeUndefined()
    } finally {
      server.closeAllConnections?.()
      await new Promise<void>(resolve => server.close(() => resolve()))
      httpServer.close()
    }
  })

  it("does not mount middleware or create a hub when path is false", () => {
    let used = 0
    const httpServer = createHttpServer()
    const fakeServer = {
      middlewares: {
        use() {
          used++
        },
      },
      httpServer,
    } as unknown as ViteDevServer
    const plugin = kikoHmr({ path: false })
    const configureServer = plugin.configureServer
    if (!configureServer || typeof configureServer !== "function") throw new Error("no hook")
    configureServer.call({} as never, fakeServer)
    expect(used).toBe(0)
    expect(plugin.api.hmr).toBeUndefined()
    httpServer.close()
  })
})

describe("kikoHmr real Vite integration", () => {
  it("rewrites components before Vite's TSX transform and keeps HMR glue in the final module", async () => {
    const root = new URL("./fixtures/vite-app", import.meta.url).pathname
    const server = await createViteServer({
      root,
      configFile: false,
      logLevel: "silent",
      appType: "custom",
      server: { middlewareMode: true, watch: null },
      plugins: [kikoHmr({ root })],
    })
    try {
      const result = await server.transformRequest("/src/counter.tsx")
      expect(result).not.toBeNull()
      const code = result!.code
      expect(code).toContain("__kiko_hmr.ref")
      expect(code).toContain("import.meta.hot")
      expect(code).toContain("__kiko_hmr.moduleUpdated")
      // Vite 在改写之后才做 TSX 转译：最终模块是合法的 JS（含 createHotContext）。
      expect(code).toContain("createHotContext")
      expect(code).not.toContain("return <button")
    } finally {
      await server.close()
    }
  }, 20000)
})
