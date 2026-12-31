import { mkdir, writeFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import type { BuildOptions as CliBuildOptions } from "../args"
import { buildClient, formatClientBuildError } from "../build-client"
import { displayPath, loadAppModule, loadConfig, validateClientEntry } from "../config"
import { CliError, errorMessage } from "../errors"
import { errOut, loadAppRuntime, out, printBuildErrors, type CommandContext } from "../runtime"

/** `kiko build`: validate the app module, build the hashed client bundle + manifest. */
export async function runBuild(options: CliBuildOptions, ctx: CommandContext): Promise<number> {
  const config = await loadConfig(options.root, ctx.cwd)
  validateClientEntry(config.root, config.clientEntry)
  const app = await loadAppModule(config.root, config.appEntry, `build-${Date.now()}`)
  // Fail fast when @kikojs/app is missing/mismatched before spending time bundling.
  await loadAppRuntime()
  const outDir = options.out ? resolve(config.root, options.out) : config.clientOutDir

  let result
  try {
    result = await buildClient({
      root: config.root,
      clientEntry: config.clientEntry,
      outDir,
      mode: "production",
      hashed: true,
      reload: false,
    })
  } catch (error) {
    throw new CliError(`client build failed: ${errorMessage(error)}`, { cause: error })
  }
  if (!result.ok) {
    printBuildErrors(ctx, "client build failed", result.errors)
    return 1
  }
  for (const warning of result.warnings) {
    errOut(ctx, `client build warning: ${formatClientBuildError(warning)}`)
  }

  // Optional server-entry manifest: records which app/client entry the build
  // belongs to so deploy/server scripts can locate the hashed client entry.
  const serverDir = resolve(dirname(outDir), "server")
  await mkdir(serverDir, { recursive: true })
  const serverManifest = {
    version: 1,
    appEntry: displayPath(config.root, config.appEntry),
    clientEntry: `/${result.entry}`,
    clientDir: displayPath(config.root, outDir),
    clientManifest: displayPath(config.root, resolve(outDir, "manifest.json")),
    entry: result.entry,
    chunks: result.manifest?.chunks ?? [],
  }
  await writeFile(
    resolve(serverDir, "manifest.json"),
    JSON.stringify(serverManifest, null, 2) + "\n",
  )

  out(ctx, `kiko build complete in ${result.durationMs.toFixed(0)}ms`)
  out(
    ctx,
    `  app:    ${displayPath(config.root, config.appEntry)} (${app.routes.length} top-level routes)`,
  )
  out(
    ctx,
    `  client: /${result.entry} -> ${displayPath(config.root, resolve(outDir, result.entry!))}`,
  )
  out(
    ctx,
    `  output: ${displayPath(config.root, outDir)} (${result.files.length} files + manifest.json)`,
  )
  out(ctx, `  server: ${displayPath(config.root, resolve(serverDir, "manifest.json"))}`)
  return 0
}
