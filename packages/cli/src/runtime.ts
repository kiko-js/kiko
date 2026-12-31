import { dirname, resolve, sep } from "node:path"
import { appOptions, displayPath, type AppModule } from "./config"
import { CliError, errorMessage } from "./errors"
import { formatClientBuildError, type ClientBuildError } from "./build-client"

/** Shared CLI command context (injectable for tests). */
export interface CommandContext {
  cwd: string
  env: Record<string, string | undefined>
  stdout: (text: string) => void
  stderr: (text: string) => void
  signal?: AbortSignal
}

/** Write one line to stdout. */
export function out(ctx: CommandContext, line = ""): void {
  ctx.stdout(line + "\n")
}

/** Write one line to stderr. */
export function errOut(ctx: CommandContext, line = ""): void {
  ctx.stderr(line + "\n")
}

/** Runtime module import that stays independent of @kikojs/* declaration builds. */
async function importRuntime(specifier: string, label: string): Promise<Record<string, unknown>> {
  try {
    return (await import(specifier)) as Record<string, unknown>
  } catch (error) {
    throw new CliError(
      `could not load ${label} (${specifier}): ${errorMessage(error)}. Make sure dependencies are installed and the package is built.`,
      { cause: error },
    )
  }
}

export interface PrerenderPage {
  path: string
  html: string
  status: number
}

/** Subset of @kikojs/app used by the CLI. */
export interface AppRuntime {
  createRequestHandler(options: Record<string, unknown>): (request: Request) => Promise<Response>
  prerender(
    options: Record<string, unknown>,
    paths?: readonly string[],
    opts?: Record<string, unknown>,
  ): Promise<PrerenderPage[]>
  pageToFilePath?: (path: string) => string
}

/** Subset of @kikojs/devtools used by the CLI. */
export interface DevtoolsLike {
  handle(request: Request): Promise<Response | null> | Response | null
  recordError?(error: unknown, meta?: Record<string, unknown>): void
  recordMismatch?(mismatch: unknown): void
  setRoutes?(routes: unknown): void
  setState?(key: string, value: unknown): void
  getState?(): unknown
  close?(): void
}

export async function loadAppRuntime(): Promise<AppRuntime> {
  const mod = await importRuntime("@kikojs/app", "@kikojs/app")
  if (typeof mod.createRequestHandler !== "function" || typeof mod.prerender !== "function") {
    throw new CliError(
      "@kikojs/app does not export createRequestHandler/prerender (unexpected version)",
    )
  }
  return mod as unknown as AppRuntime
}

export async function loadDevtools(): Promise<DevtoolsLike> {
  const mod = await importRuntime("@kikojs/devtools", "@kikojs/devtools")
  if (typeof mod.createDevtools !== "function") {
    throw new CliError("@kikojs/devtools does not export createDevtools (unexpected version)")
  }
  const devtools = (mod.createDevtools as (options?: Record<string, unknown>) => UnknownDevtools)(
    {},
  )
  if (!devtools || typeof devtools.handle !== "function") {
    throw new CliError("@kikojs/devtools createDevtools() did not return a handle(request) method")
  }
  return devtools
}

type UnknownDevtools = Partial<DevtoolsLike> & { handle: DevtoolsLike["handle"] }

export interface PathWatcherOptions {
  roots: string[]
  cwd: string
  include?: RegExp
  debounceMs?: number
  onChange(modules: string[]): void
  onError?(error: unknown): void
}

export type CreatePathWatcher = (options: PathWatcherOptions) => () => void

export async function loadPathWatcher(): Promise<CreatePathWatcher> {
  const mod = await importRuntime("@kikojs/hmr/watcher", "@kikojs/hmr")
  if (typeof mod.createPathWatcher !== "function") {
    throw new CliError("@kikojs/hmr/watcher does not export createPathWatcher (unexpected version)")
  }
  return mod.createPathWatcher as CreatePathWatcher
}

export interface AppHandlerExtras {
  clientEntry: string
  dev: boolean
  devtools?: DevtoolsLike
  onError?: (error: unknown, ctx: unknown) => void
}

/** Build the @kikojs/app request handler from a validated app module. */
export function createAppHandler(
  runtime: AppRuntime,
  app: AppModule,
  extras: AppHandlerExtras,
): (request: Request) => Promise<Response> {
  const options: Record<string, unknown> = {
    ...appOptions(app),
    clientEntry: extras.clientEntry,
    dev: extras.dev,
  }
  if (extras.devtools) options.devtools = extras.devtools
  if (extras.onError) options.onError = extras.onError
  const handler = runtime.createRequestHandler(options)
  if (typeof handler !== "function") {
    throw new CliError("@kikojs/app createRequestHandler() did not return a function")
  }
  return handler
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

/** onError hook for @kikojs/app: records into devtools and logs a readable line. */
export function makeOnError(
  devtools: DevtoolsLike | null,
  ctx: CommandContext,
): (error: unknown, info: unknown) => void {
  return (error, info) => {
    const meta: Record<string, unknown> = {}
    if (isRecord(info)) {
      if (typeof info.phase === "string") meta.phase = info.phase
      if (typeof info.path === "string") meta.path = info.path
      if (typeof info.status === "number") meta.status = info.status
      if (isRecord(info.request) && typeof info.request.url === "string")
        meta.request = info.request.url
    }
    try {
      devtools?.recordError?.(error, meta)
    } catch {
      // Recording must never mask the original error.
    }
    const phase = typeof meta.phase === "string" ? ` (${meta.phase})` : ""
    errOut(ctx, `app error${phase}: ${errorMessage(error)}`)
  }
}

/** Publish the current set of Bun.build errors to devtools (state + error ring). */
export function publishBuildErrors(
  devtools: DevtoolsLike | null,
  errors: readonly ClientBuildError[],
): void {
  if (!devtools) return
  try {
    devtools.setState?.(
      "buildErrors",
      errors.map(error => ({
        message: error.message,
        ...(error.file !== undefined ? { file: error.file } : {}),
        ...(error.line !== undefined ? { line: error.line } : {}),
        ...(error.column !== undefined ? { column: error.column } : {}),
      })),
    )
  } catch {
    // best-effort
  }
  for (const error of errors) {
    const meta: Record<string, unknown> = { phase: "build" }
    if (error.file !== undefined) meta.file = error.file
    if (error.line !== undefined) meta.line = error.line
    if (error.column !== undefined) meta.column = error.column
    try {
      devtools.recordError?.(
        { name: "BuildError", kind: "build", message: formatClientBuildError(error) },
        meta,
      )
    } catch {
      // best-effort
    }
  }
}

/** Print build errors to stderr in a readable, grep-friendly format. */
export function printBuildErrors(
  ctx: CommandContext,
  prefix: string,
  errors: readonly ClientBuildError[],
): void {
  for (const error of errors) {
    errOut(ctx, `${prefix}: ${formatClientBuildError(error)}`)
  }
}

const HOST_IS_WILDCARD = new Set(["0.0.0.0", "::", "[::]"])

/** URL to print for a server binding (wildcard hosts are shown as localhost). */
export function formatServerUrl(host: string, port: number): string {
  const display = HOST_IS_WILDCARD.has(host) ? "localhost" : host
  const bracketed = display.includes(":") && !display.startsWith("[") ? `[${display}]` : display
  return `http://${bracketed}:${port}`
}

/**
 * Resolve when SIGINT/SIGTERM arrives (or the provided signal aborts). Resolves
 * only; callers are responsible for closing servers/watchers before returning.
 */
export function waitForShutdown(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve()
  return new Promise(resolvePromise => {
    const done = (): void => {
      process.off("SIGINT", done)
      process.off("SIGTERM", done)
      signal?.removeEventListener("abort", done)
      resolvePromise()
    }
    process.once("SIGINT", done)
    process.once("SIGTERM", done)
    signal?.addEventListener("abort", done, { once: true })
  })
}

/**
 * Runtime import plugin used by `kiko dev`: appends the current generation to
 * every project-local relative/aliased import, so re-importing `src/app.tsx`
 * after a change also re-evaluates nested server modules (routes, loaders,
 * data access) instead of reusing Bun's module cache. Workspace packages and
 * node_modules stay cached.
 */
export function installDevImportPlugin(root: string, getGeneration: () => number): void {
  const rootPrefix = root.endsWith(sep) ? root : root + sep
  const shouldBust = (file: string): boolean => {
    if (!file.startsWith(rootPrefix) && file !== root) return false
    if (file.includes(`${sep}node_modules${sep}`)) return false
    if (file.includes(`${sep}.kiko${sep}`)) return false
    return true
  }
  Bun.plugin({
    name: "kiko-dev-import-bust",
    setup(build) {
      build.onResolve({ filter: /.*/ }, args => {
        const specifier = args.path
        if (
          specifier.startsWith("node:") ||
          specifier === "bun" ||
          specifier.startsWith("bun:") ||
          specifier.startsWith("@kikojs/") ||
          specifier === "signal-polyfill"
        ) {
          return undefined
        }
        const importer = args.importer.split("?")[0]
        if (!importer || !shouldBust(importer)) return undefined
        let resolvedPath: string
        try {
          resolvedPath = Bun.resolveSync(specifier, dirname(importer))
        } catch {
          return undefined
        }
        if (!shouldBust(resolvedPath)) return undefined
        return { path: `${resolvedPath}?kiko=${getGeneration()}` }
      })
    },
  })
}

/** Resolve an app-relative file for display/logging. */
export function relativeToRoot(root: string, file: string): string {
  return displayPath(root, file)
}

/** Resolve a possibly-relative path against root. */
export function underRoot(root: string, value: string): string {
  return resolve(root, value)
}
/**
 * Inline dev scripts appended to HTML in `kiko dev`: the @kikojs/devtools
 * browser overlay/reporter (when exported) plus a minimal mismatch reporter so
 * `window.__kikoReportMismatch` always exists for hydrate({ onMismatch }).
 */
const MISMATCH_REPORTER_SCRIPT = [
  "(function () {",
  '  if (typeof window === "undefined") return',
  '  if (typeof window.__kikoReportMismatch === "function") return',
  "  window.__kikoReportMismatch = function (mismatch) {",
  "    try {",
  '      fetch("/__kiko/mismatches", {',
  '        method: "POST",',
  '        headers: { "content-type": "application/json" },',
  "        body: JSON.stringify(mismatch),",
  "        keepalive: true,",
  "      }).catch(function () {})",
  "    } catch (error) {}",
  "  }",
  "})()",
].join("\n")

/** Build the dev-only inline script injected into HTML responses. */
export async function loadOverlayScriptBuilder(): Promise<() => string> {
  const mod = await importRuntime("@kikojs/devtools", "@kikojs/devtools")
  const createOverlayScript = mod.createOverlayScript
  return () => {
    let overlay = ""
    if (typeof createOverlayScript === "function") {
      try {
        const script = (createOverlayScript as (options?: Record<string, unknown>) => unknown)({
          endpoint: "/__kiko",
        })
        if (typeof script === "string") overlay = script
      } catch {
        // Fall back to the built-in mismatch reporter only.
      }
    }
    return overlay === "" ? MISMATCH_REPORTER_SCRIPT : `${overlay}\n${MISMATCH_REPORTER_SCRIPT}`
  }
}

/** Reuse a CSP nonce already present on a page script so dev injection keeps working. */
export function extractHtmlNonce(html: string): string | undefined {
  const match = /<script[^>]*\bnonce="([^"]+)"/i.exec(html)
  return match?.[1]
}

/** Insert an inline script just before the final </body> (or append when absent). */
export function injectHtmlScript(html: string, script: string, nonce?: string): string {
  const nonceAttr = nonce ? ` nonce="${nonce}"` : ""
  const tag = `<script${nonceAttr}>\n${script}\n</script>`
  const index = html.toLowerCase().lastIndexOf("</body>")
  if (index === -1) return html + "\n" + tag + "\n"
  return html.slice(0, index) + tag + "\n" + html.slice(index)
}
