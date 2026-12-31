import { existsSync } from "node:fs"
import { resolve } from "node:path"
import type { StartOptions } from "../args"
import { clientEntryUrlFor, readClientManifest, type ClientManifest } from "../build-client"
import { displayPath, loadAppModule, loadConfig, resolveServerBinding } from "../config"
import { CliError, errorMessage } from "../errors"
import {
  createAppHandler,
  errOut,
  formatServerUrl,
  loadAppRuntime,
  loadDevtools,
  makeOnError,
  out,
  waitForShutdown,
  type CommandContext,
} from "../runtime"
import { tryServeStatic } from "../static"

const HASHED_ASSET = /^(?:client|chunk|asset)-[a-z0-9]+\.[^/]+$/i

function cacheControlFor(relative: string, manifest: ClientManifest | null): string {
  if (relative === "manifest.json") return "no-cache"
  if (
    manifest &&
    (relative === manifest.entry ||
      manifest.chunks.includes(relative) ||
      manifest.assets.includes(relative))
  ) {
    return "public, max-age=31536000, immutable"
  }
  if (HASHED_ASSET.test(relative)) return "public, max-age=31536000, immutable"
  return "no-cache"
}

/** `kiko start`: production server (SSR app handler + dist/client static assets). */
export async function runStart(options: StartOptions, ctx: CommandContext): Promise<number> {
  const config = await loadConfig(options.root, ctx.cwd)
  const manifest = await readClientManifest(config.clientOutDir)
  const clientEntry = clientEntryUrlFor(manifest)
  const entryFile = resolve(config.clientOutDir, manifest ? manifest.entry : "client.js")
  if (!existsSync(entryFile)) {
    throw new CliError(
      `production client bundle not found (${displayPath(config.root, entryFile)}); run "kiko build" first`,
    )
  }
  const app = await loadAppModule(config.root, config.appEntry, `start-${Date.now()}`)
  const appRuntime = await loadAppRuntime()

  const devtoolsEnabled = options.devtools || ctx.env.KIKO_DEVTOOLS === "1"
  const devtools = devtoolsEnabled ? await loadDevtools() : null
  if (devtools) {
    try {
      devtools.setRoutes?.(app.routes)
    } catch {
      // best-effort
    }
  }
  const onError = makeOnError(devtools, ctx)
  const handler = createAppHandler(appRuntime, app, {
    clientEntry,
    dev: false,
    ...(devtools ? { devtools } : {}),
    onError,
  })

  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    if (url.pathname === "/__kiko" || url.pathname.startsWith("/__kiko/")) {
      if (!devtoolsEnabled || !devtools) {
        return new Response("Not Found", {
          status: 404,
          headers: { "content-type": "text/plain; charset=utf-8" },
        })
      }
      try {
        const handled = await devtools.handle(request)
        if (handled) return handled
      } catch (error) {
        errOut(ctx, `devtools error: ${errorMessage(error)}`)
        devtools.recordError?.(error, { phase: "devtools" })
      }
      return new Response("Not Found", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8" },
      })
    }
    const asset = await tryServeStatic(config.clientOutDir, request, {
      cacheControl: relative => cacheControlFor(relative, manifest),
    })
    if (asset) return asset
    try {
      return await handler(request)
    } catch (error) {
      errOut(ctx, `unhandled request error: ${errorMessage(error)}`)
      devtools?.recordError?.(error, { phase: "request", request: request.url })
      return new Response("Internal Server Error", {
        status: 500,
        headers: { "content-type": "text/plain; charset=utf-8" },
      })
    }
  }

  const binding = resolveServerBinding(config, ctx.env, options)
  const server = Bun.serve({
    port: binding.port,
    hostname: binding.host,
    idleTimeout: 30,
    fetch,
  })

  out(ctx, `kiko start listening on ${formatServerUrl(binding.host, server.port ?? binding.port)}`)
  out(ctx, `  root:     ${config.root}`)
  out(
    ctx,
    `  app:      ${displayPath(config.root, config.appEntry)} (${app.routes.length} top-level routes)`,
  )
  out(ctx, `  client:   ${clientEntry} -> ${displayPath(config.root, config.clientOutDir)}`)
  out(
    ctx,
    devtoolsEnabled
      ? "  devtools: enabled (/__kiko/*)"
      : "  devtools: disabled (set KIKO_DEVTOOLS=1 or --devtools to expose /__kiko/*)",
  )

  await waitForShutdown(ctx.signal)
  await Promise.resolve(server.stop(true))
  devtools?.close?.()
  out(ctx, "kiko start stopped")
  return 0
}
