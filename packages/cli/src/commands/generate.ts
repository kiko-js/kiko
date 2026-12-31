import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { dirname, resolve, sep } from "node:path"
import type { GenerateOptions } from "../args"
import { clientEntryUrlFor, readClientManifest } from "../build-client"
import { appOptions, displayPath, loadAppModule, loadConfig } from "../config"
import { CliError, errorMessage } from "../errors"
import { errOut, loadAppRuntime, out, type CommandContext } from "../runtime"

function defaultPageToFilePath(path: string): string {
  const clean = path.split("#")[0]!.split("?")[0]!
  const trimmed = clean.replace(/^\/+/, "").replace(/\/+$/, "")
  if (trimmed === "") return "index.html"
  if (trimmed.endsWith(".html")) return trimmed
  return `${trimmed}/index.html`
}

/**
 * `kiko generate`: pre-render pages via @kikojs/app prerender (static routes ∪
 * getStaticPaths) and write them under dist/static (directory-style:
 * / -> index.html, /about -> about/index.html).
 */
export async function runGenerate(options: GenerateOptions, ctx: CommandContext): Promise<number> {
  const config = await loadConfig(options.root, ctx.cwd)
  const app = await loadAppModule(config.root, config.appEntry, `generate-${Date.now()}`)
  const runtime = await loadAppRuntime()
  const outDir = options.out ? resolve(config.root, options.out) : config.staticOutDir

  const manifest = await readClientManifest(config.clientOutDir)
  const clientEntry = clientEntryUrlFor(manifest)
  if (!manifest) {
    errOut(
      ctx,
      `hint: dist/client/manifest.json not found; generated pages reference ${clientEntry}. Run "kiko build" first for hashed assets.`,
    )
  }
  const pageToFilePath = runtime.pageToFilePath ?? defaultPageToFilePath

  const tmpDir = `${outDir}.tmp`
  await rm(tmpDir, { recursive: true, force: true })
  await mkdir(tmpDir, { recursive: true })

  let pages
  try {
    pages = await runtime.prerender(
      {
        ...appOptions(app),
        clientEntry,
        dev: false,
      },
      undefined,
      { outDir: tmpDir, write: false },
    )
  } catch (error) {
    await rm(tmpDir, { recursive: true, force: true })
    throw new CliError(`prerender failed: ${errorMessage(error)}`, { cause: error })
  }
  if (!Array.isArray(pages)) {
    await rm(tmpDir, { recursive: true, force: true })
    throw new CliError("@kikojs/app prerender() did not return an array of pages")
  }

  const written: Array<{ path: string; file: string; status: number }> = []
  const skipped: Array<{ path: string; status: number }> = []
  try {
    for (const page of pages) {
      if (!page || typeof page.path !== "string" || typeof page.html !== "string") {
        throw new CliError("@kikojs/app prerender() returned a malformed page entry")
      }
      if (page.status < 200 || page.status >= 300) {
        skipped.push({ path: page.path, status: page.status })
        continue
      }
      const rel = pageToFilePath(page.path)
      const file = resolve(tmpDir, rel)
      if (file !== tmpDir && !file.startsWith(tmpDir + sep)) {
        throw new CliError(`refusing to write prerendered page outside output dir: ${page.path}`)
      }
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, page.html, "utf8")
      written.push({ path: page.path, file: rel, status: page.status })
    }
  } catch (error) {
    await rm(tmpDir, { recursive: true, force: true })
    if (error instanceof CliError) throw error
    throw new CliError(`failed to write prerendered pages: ${errorMessage(error)}`, {
      cause: error,
    })
  }

  await rm(outDir, { recursive: true, force: true })
  await mkdir(dirname(outDir), { recursive: true })
  await rename(tmpDir, outDir)

  out(
    ctx,
    `kiko generate wrote ${written.length} ${written.length === 1 ? "page" : "pages"} to ${displayPath(config.root, outDir)}`,
  )
  for (const page of written) {
    out(ctx, `  ${page.path.padEnd(28)} -> ${page.file} (${page.status})`)
  }
  for (const page of skipped) {
    out(ctx, `  ${page.path.padEnd(28)} -> skipped (status ${page.status})`)
  }
  if (written.length === 0) {
    errOut(
      ctx,
      "hint: no static pages were generated; add static routes or export getStaticPaths() from src/app.tsx",
    )
  }
  return 0
}
