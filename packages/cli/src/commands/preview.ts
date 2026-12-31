import { stat } from "node:fs/promises"
import { resolve } from "node:path"
import type { PreviewOptions } from "../args"
import { displayPath, loadConfig, resolveServerBinding } from "../config"
import { CliError } from "../errors"
import { formatServerUrl, out, waitForShutdown, type CommandContext } from "../runtime"
import { tryServeStatic } from "../static"

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** `kiko preview`: serve dist/static (with dist/client asset fallback) or dist/client. */
export async function runPreview(options: PreviewOptions, ctx: CommandContext): Promise<number> {
  const config = await loadConfig(options.root, ctx.cwd)
  let primary: string
  const fallbacks: string[] = []
  if (options.dir) {
    primary = resolve(config.root, options.dir)
    if (!(await isDirectory(primary))) {
      throw new CliError(`preview directory not found: ${displayPath(config.root, primary)}`)
    }
  } else if (await isDirectory(config.staticOutDir)) {
    primary = config.staticOutDir
    // Static pages reference /client-*.js; keep serving them from dist/client
    // so `kiko build && kiko generate && kiko preview` works out of the box.
    if (await isDirectory(config.clientOutDir)) fallbacks.push(config.clientOutDir)
  } else if (await isDirectory(config.clientOutDir)) {
    primary = config.clientOutDir
  } else {
    throw new CliError(
      `no static output found (${displayPath(config.root, config.staticOutDir)} or ${displayPath(config.root, config.clientOutDir)}); run "kiko build" or "kiko generate" first`,
    )
  }

  const fetch = async (request: Request): Promise<Response> => {
    for (const dir of [primary, ...fallbacks]) {
      const response = await tryServeStatic(dir, request, { cacheControl: () => "no-cache" })
      if (response) return response
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD" } })
    }
    return new Response("Not Found", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    })
  }

  const binding = resolveServerBinding(config, ctx.env, options)
  const server = Bun.serve({
    port: binding.port,
    hostname: binding.host,
    fetch,
  })

  out(
    ctx,
    `kiko preview listening on ${formatServerUrl(binding.host, server.port ?? binding.port)}`,
  )
  out(ctx, `  root: ${config.root}`)
  out(ctx, `  dir:  ${displayPath(config.root, primary)}`)
  for (const fallback of fallbacks) {
    out(ctx, `  also: ${displayPath(config.root, fallback)} (asset fallback)`)
  }

  await waitForShutdown(ctx.signal)
  await Promise.resolve(server.stop(true))
  out(ctx, "kiko preview stopped")
  return 0
}
