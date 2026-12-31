import { existsSync } from "node:fs"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { basename, dirname, resolve } from "node:path"
import { displayPath } from "./config"
import { CliError } from "./errors"

/** One problem reported by Bun.build, normalized for logs and /__kiko/errors. */
export interface ClientBuildError {
  message: string
  file?: string
  line?: number
  column?: number
}

export interface ClientManifest {
  version: 1
  /** Entry filename relative to the output dir, e.g. `client-abc12345.js`. */
  entry: string
  chunks: string[]
  assets: string[]
  /** Every emitted file basename (entry, chunks, assets, sourcemaps). */
  files: string[]
}

export interface ClientBuildResult {
  ok: boolean
  entry: string | null
  files: string[]
  manifest: ClientManifest | null
  errors: ClientBuildError[]
  warnings: ClientBuildError[]
  durationMs: number
}

export interface ClientBuildOptions {
  root: string
  /** Absolute path to `src/client.tsx`. */
  clientEntry: string
  /** Absolute output directory. Previous artifacts are kept when a rebuild fails. */
  outDir: string
  mode: "development" | "production"
  /** Hash the entry filename (production build). Dev uses a stable `client.js`. */
  hashed: boolean
  /** Inject the SSE full-page-reload listener into the client entry module. */
  reload?: boolean
}

interface RawBuildMessage {
  message?: string
  level?: string
  name?: string
  position?: { file?: string; line?: number; column?: number; lineText?: string }
}

function toBuildError(raw: RawBuildMessage, root: string): ClientBuildError {
  const error: ClientBuildError = { message: raw.message ?? "unknown build error" }
  const position = raw.position
  if (position?.file) {
    error.file = displayPath(root, position.file)
  }
  if (typeof position?.line === "number") error.line = position.line
  if (typeof position?.column === "number") error.column = position.column
  return error
}

function messagesFrom(error: unknown, root: string): ClientBuildError[] {
  const rawErrors = (error as { errors?: unknown })?.errors
  if (Array.isArray(rawErrors) && rawErrors.length > 0) {
    return rawErrors
      .filter((entry): entry is RawBuildMessage => typeof entry === "object" && entry !== null)
      .map(entry => toBuildError(entry, root))
  }
  if (error instanceof Error) return [{ message: error.message }]
  return [{ message: String(error) }]
}

function formatBuildError(error: ClientBuildError): string {
  const location = error.file
    ? `${error.file}${error.line !== undefined ? ":" + error.line : ""}${error.column !== undefined ? ":" + error.column : ""}`
    : ""
  return location ? `${location}: ${error.message}` : error.message
}

/** Human-readable single-line rendering of a build error (also used for dev logs). */
export function formatClientBuildError(error: ClientBuildError): string {
  return formatBuildError(error)
}

const DEV_RELOAD_SNIPPET = [
  "",
  "// Injected by @kikojs/cli dev: full-page reload on rebuild notifications.",
  'const __kikoReload = new EventSource("/__kiko/hmr")',
  '__kikoReload.addEventListener("reload", () => {',
  "  location.reload()",
  "})",
  "",
].join("\n")

/**
 * Bun.build plugin for dev: append the SSE reload listener to the user's client
 * entry module itself. Appending to the entry (instead of a wrapper module that
 * side-effect-imports it) survives packages marked `sideEffects: false` and
 * keeps source maps pointing at the real file.
 */
function createReloadPlugin(clientEntry: string): Bun.BunPlugin {
  const target = resolve(clientEntry)
  return {
    name: "kiko-dev-reload",
    setup(build) {
      build.onLoad({ filter: /.*/ }, async args => {
        if (resolve(args.path) !== target) return undefined
        const original = await Bun.file(args.path).text()
        const dot = args.path.lastIndexOf(".")
        const ext = dot === -1 ? "" : args.path.slice(dot).toLowerCase()
        const loader =
          ext === ".tsx"
            ? "tsx"
            : ext === ".jsx"
              ? "jsx"
              : ext === ".js" || ext === ".mjs"
                ? "js"
                : "ts"
        return { contents: original + DEV_RELOAD_SNIPPET, loader }
      })
    },
  }
}

/**
 * Bundle `src/client.tsx` for the browser with Bun.build (automatic JSX runtime
 * pointing at @kikojs/dom, code splitting, external sourcemaps).
 *
 * Builds into a sibling staging directory and swaps it in only on success, so a
 * failed rebuild keeps the previous working client bundle in place.
 */
export async function buildClient(options: ClientBuildOptions): Promise<ClientBuildResult> {
  const started = performance.now()
  const { root, clientEntry, outDir, mode, hashed } = options
  if (!existsSync(clientEntry)) {
    return {
      ok: false,
      entry: null,
      files: [],
      manifest: null,
      errors: [
        {
          message: `client entry not found: ${displayPath(root, clientEntry)} (expected a hydration entry that calls hydrate())`,
        },
      ],
      warnings: [],
      durationMs: performance.now() - started,
    }
  }

  const tmpDir = `${outDir}.tmp`
  await rm(tmpDir, { recursive: true, force: true })
  await mkdir(tmpDir, { recursive: true })

  let result: Awaited<ReturnType<typeof Bun.build>> | null = null
  let errors: ClientBuildError[] = []
  let warnings: ClientBuildError[] = []
  try {
    result = await Bun.build({
      entrypoints: [clientEntry],
      outdir: tmpDir,
      // Dev only: append the reload listener to the client entry module.
      ...(options.reload ? { plugins: [createReloadPlugin(clientEntry)] } : {}),
      target: "browser",
      format: "esm",
      splitting: true,
      sourcemap: "external",
      minify: mode === "production",
      naming: {
        entry: hashed ? "client-[hash].[ext]" : "client.[ext]",
        chunk: "chunk-[hash].[ext]",
        asset: "asset-[hash].[ext]",
      },
      jsx: { runtime: "automatic", importSource: "@kikojs/dom" },
      define: { "process.env.NODE_ENV": JSON.stringify(mode) },
    })
  } catch (error) {
    errors = messagesFrom(error, root)
  }

  if (result && !result.success) {
    const logs = Array.isArray(result.logs) ? (result.logs as RawBuildMessage[]) : []
    errors = logs.filter(log => log.level === "error").map(log => toBuildError(log, root))
    if (errors.length === 0) errors = [{ message: "client build failed" }]
  }
  if (result && result.success) {
    const logs = Array.isArray(result.logs) ? (result.logs as RawBuildMessage[]) : []
    warnings = logs.filter(log => log.level === "warning").map(log => toBuildError(log, root))
  }

  if (!result || !result.success || errors.length > 0) {
    await rm(tmpDir, { recursive: true, force: true })
    return {
      ok: false,
      entry: null,
      files: [],
      manifest: null,
      errors,
      warnings,
      durationMs: performance.now() - started,
    }
  }

  const outputs = (result.outputs ?? []).map(output => ({
    kind: output.kind,
    name: basename(output.path),
  }))
  const entryOutput = outputs.find(output => output.kind === "entry-point")
  if (!entryOutput) {
    await rm(tmpDir, { recursive: true, force: true })
    return {
      ok: false,
      entry: null,
      files: [],
      manifest: null,
      errors: [{ message: "client build produced no entry-point output" }],
      warnings,
      durationMs: performance.now() - started,
    }
  }
  const manifest: ClientManifest = {
    version: 1,
    entry: entryOutput.name,
    chunks: outputs
      .filter(output => output.kind === "chunk")
      .map(output => output.name)
      .sort(),
    assets: outputs
      .filter(output => output.kind === "asset")
      .map(output => output.name)
      .sort(),
    files: outputs
      .map(output => output.name)
      .filter(name => name !== "manifest.json")
      .sort(),
  }
  await writeFile(resolve(tmpDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n")

  await rm(outDir, { recursive: true, force: true })
  await mkdir(dirname(outDir), { recursive: true })
  await rename(tmpDir, outDir)

  return {
    ok: true,
    entry: manifest.entry,
    files: manifest.files,
    manifest,
    errors: [],
    warnings,
    durationMs: performance.now() - started,
  }
}

/** Read and validate `<clientDir>/manifest.json`; returns null when absent. */
export async function readClientManifest(clientDir: string): Promise<ClientManifest | null> {
  const manifestPath = resolve(clientDir, "manifest.json")
  if (!existsSync(manifestPath)) return null
  let text: string
  try {
    text = await Bun.file(manifestPath).text()
  } catch (error) {
    throw new CliError(
      `failed to read ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new CliError(`invalid JSON in ${manifestPath}`)
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof (parsed as { entry?: unknown }).entry !== "string"
  ) {
    throw new CliError(`invalid client manifest at ${manifestPath}: missing "entry"`)
  }
  const record = parsed as Partial<ClientManifest>
  return {
    version: 1,
    entry: String(record.entry),
    chunks: Array.isArray(record.chunks) ? record.chunks.map(String) : [],
    assets: Array.isArray(record.assets) ? record.assets.map(String) : [],
    files: Array.isArray(record.files) ? record.files.map(String) : [String(record.entry)],
  }
}

/** Client entry URL path served by the CLI: hashed manifest entry, else /client.js. */
export function clientEntryUrlFor(manifest: ClientManifest | null): string {
  return manifest ? `/${manifest.entry}` : "/client.js"
}
