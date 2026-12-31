import { existsSync } from "node:fs"
import { dirname, resolve } from "node:path"
import type { DevOptions } from "../args"
import { buildClient, formatClientBuildError, type ClientBuildResult } from "../build-client"
import {
  displayPath,
  loadAppModule,
  loadConfig,
  resolveServerBinding,
  validateClientEntry,
  type AppModule,
} from "../config"
import { CliError, errorMessage } from "../errors"
import {
  createAppHandler,
  errOut,
  formatServerUrl,
  installDevImportPlugin,
  loadAppRuntime,
  loadDevtools,
  extractHtmlNonce,
  injectHtmlScript,
  loadOverlayScriptBuilder,
  loadPathWatcher,
  makeOnError,
  out,
  printBuildErrors,
  publishBuildErrors,
  waitForShutdown,
  type CommandContext,
} from "../runtime"
import { createReloadHub } from "../sse"
import { tryServeStatic } from "../static"

const WATCH_INCLUDE = /\.(tsx|jsx|ts|js|mjs|css|html)$/

/** `kiko dev`: SSR + client bundle + SSE full-page reload + devtools endpoints. */
export async function runDev(options: DevOptions, ctx: CommandContext): Promise<number> {
  const config = await loadConfig(options.root, ctx.cwd)
  const clientOutDir = options.out ? resolve(config.root, options.out) : config.devOutDir
  validateClientEntry(config.root, config.clientEntry)
  if (!existsSync(config.appEntry)) {
    throw new CliError(
      `app module not found: ${displayPath(config.root, config.appEntry)} (expected src/app.tsx exporting routes and render(router))`,
    )
  }

  const appRuntime = await loadAppRuntime()
  const devtools = await loadDevtools()
  const buildOverlayScript = await loadOverlayScriptBuilder()
  const overlayScript = buildOverlayScript()
  const createPathWatcher = await loadPathWatcher()
  const onError = makeOnError(devtools, ctx)

  let generation = 1
  installDevImportPlugin(config.root, () => generation)

  const build = (): Promise<ClientBuildResult> =>
    buildClient({
      root: config.root,
      clientEntry: config.clientEntry,
      outDir: clientOutDir,
      mode: "development",
      hashed: false,
      reload: options.reload,
    })

  let app: AppModule = await loadAppModule(config.root, config.appEntry, `dev-${generation}`)
  let handler = createAppHandler(appRuntime, app, {
    clientEntry: "/client.js",
    dev: true,
    devtools,
    onError,
  })
  try {
    devtools.setRoutes?.(app.routes)
  } catch (error) {
    errOut(ctx, `devtools.setRoutes failed: ${errorMessage(error)}`)
  }

  const initialBuild = await build()
  if (initialBuild.ok) {
    publishBuildErrors(devtools, [])
    for (const warning of initialBuild.warnings) {
      errOut(ctx, `client build warning: ${formatClientBuildError(warning)}`)
    }
  } else {
    publishBuildErrors(devtools, initialBuild.errors)
    printBuildErrors(ctx, "client build failed", initialBuild.errors)
  }

  const hub = createReloadHub()
  const binding = resolveServerBinding(config, ctx.env, options)

  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    // CLI-owned reload stream (intercepted before devtools so unknown /__kiko/*
    // endpoints still fall through to devtools' 404).
    if (url.pathname === "/__kiko/hmr") {
      const sse = hub.handle(request)
      if (sse) return sse
    }
    try {
      const handled = await devtools.handle(request)
      if (handled) return handled
    } catch (error) {
      errOut(ctx, `devtools error: ${errorMessage(error)}`)
      devtools.recordError?.(error, { phase: "devtools" })
    }
    const asset = await tryServeStatic(clientOutDir, request, { cacheControl: () => "no-store" })
    if (asset) return asset
    try {
      const response = await handler(request)
      if (overlayScript === "" || request.method !== "GET") return response
      const contentType = response.headers.get("content-type") ?? ""
      if (!contentType.toLowerCase().includes("text/html")) return response
      try {
        const html = await response.clone().text()
        const nonce = extractHtmlNonce(html)
        const body = injectHtmlScript(html, overlayScript, nonce)
        const headers = new Headers(response.headers)
        headers.delete("content-length")
        return new Response(body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        })
      } catch {
        return response
      }
    } catch (error) {
      errOut(ctx, `unhandled request error: ${errorMessage(error)}`)
      devtools.recordError?.(error, { phase: "request", request: request.url })
      return new Response(`Internal Server Error\n\n${errorMessage(error)}\n`, {
        status: 500,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      })
    }
  }

  const server = Bun.serve({
    port: binding.port,
    hostname: binding.host,
    idleTimeout: 30,
    fetch,
  })

  out(ctx, `kiko dev listening on ${formatServerUrl(binding.host, server.port ?? binding.port)}`)
  out(ctx, `  root:     ${config.root}`)
  out(
    ctx,
    `  app:      ${displayPath(config.root, config.appEntry)} (${app.routes.length} top-level routes)`,
  )
  out(ctx, `  client:   /client.js -> ${displayPath(config.root, clientOutDir)}`)
  out(
    ctx,
    options.reload
      ? "  reload:   SSE /__kiko/hmr (full-page reload on change)"
      : "  reload:   disabled (--no-reload)",
  )
  out(
    ctx,
    "  devtools: /__kiko/inspect, /__kiko/errors, /__kiko/mcp (overlay script injected into HTML)",
  )

  const handleChange = async (changed: string[]): Promise<void> => {
    out(ctx, `[kiko] change: ${changed.join(", ")}`)

    // 1) Rebuild the client bundle (keeps the old bundle if the rebuild fails).
    let clientOk = false
    try {
      const result = await build()
      if (result.ok) {
        clientOk = true
        publishBuildErrors(devtools, [])
        out(ctx, `  client rebuilt: ${result.entry} (${result.durationMs.toFixed(0)}ms)`)
        for (const warning of result.warnings) {
          errOut(ctx, `client build warning: ${formatClientBuildError(warning)}`)
        }
      } else {
        publishBuildErrors(devtools, result.errors)
        printBuildErrors(ctx, "client rebuild failed", result.errors)
      }
    } catch (error) {
      const message = errorMessage(error)
      errOut(ctx, `client rebuild failed: ${message}`)
      devtools.recordError?.(error, { phase: "build" })
    }

    // 2) Re-import the server app module (nested project-local imports are
    // cache-busted by the runtime plugin, so route/loader edits take effect).
    let appOk = false
    generation += 1
    try {
      const next = await loadAppModule(config.root, config.appEntry, `dev-${generation}`)
      app = next
      handler = createAppHandler(appRuntime, next, {
        clientEntry: "/client.js",
        dev: true,
        devtools,
        onError,
      })
      try {
        devtools.setRoutes?.(next.routes)
      } catch {
        // best-effort
      }
      // Do not clear build errors here: a failed client rebuild in the same
      // change batch must stay visible on /__kiko/inspect until a client build
      // succeeds again.
      appOk = true
      out(ctx, `  server module reloaded (${next.routes.length} top-level routes)`)
    } catch (error) {
      errOut(ctx, `server reload failed: ${errorMessage(error)}`)
      devtools.recordError?.(error, { phase: "server" })
    }

    if (clientOk || appOk) {
      hub.broadcast("reload", { reason: changed.join(", ") })
      out(ctx, "  reload: notified browser")
    }
  }

  let dirty: string[] = []
  let flushing = false
  const schedule = (modules: string[]): void => {
    dirty.push(...modules)
    if (flushing) return
    flushing = true
    void (async () => {
      try {
        while (dirty.length > 0) {
          const changed = [...new Set(dirty.splice(0))]
          try {
            await handleChange(changed)
          } catch (error) {
            errOut(ctx, `rebuild failed: ${errorMessage(error)}`)
            devtools.recordError?.(error, { phase: "build" })
          }
        }
      } finally {
        flushing = false
      }
    })()
  }

  const watchRoots = [
    ...new Set(
      [dirname(config.appEntry), dirname(config.clientEntry), resolve(config.root, "src")].filter(
        existsSync,
      ),
    ),
  ]
  const stopWatcher = createPathWatcher({
    roots: watchRoots,
    cwd: config.root,
    include: WATCH_INCLUDE,
    debounceMs: 40,
    onChange: schedule,
    onError: error => errOut(ctx, `watch error: ${errorMessage(error)}`),
  })

  await waitForShutdown(ctx.signal)
  stopWatcher()
  hub.close()
  await Promise.resolve(server.stop(true))
  devtools.close?.()
  out(ctx, "kiko dev stopped")
  return 0
}
