import { existsSync } from "node:fs"
import { stat } from "node:fs/promises"
import { relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { CliError } from "./errors"

/** Optional `kiko.config.ts` (or .js/.mjs) default export. */
export interface KikoConfigFile {
  /** App module path relative to root (default `src/app.tsx`). */
  appEntry?: string
  /** Client entry path relative to root (default `src/client.tsx`). */
  clientEntry?: string
  /** Dev client output dir relative to root (default `.kiko/dev`). */
  devOutDir?: string
  /** Production client output dir relative to root (default `dist/client`). */
  clientOutDir?: string
  /** SSG output dir relative to root (default `dist/static`). */
  staticOutDir?: string
  /** Default server port (overridden by --port and PORT). */
  port?: number
  /** Default server host (overridden by --host and HOST). */
  host?: string
}

export interface ResolvedConfig {
  root: string
  appEntry: string
  clientEntry: string
  devOutDir: string
  clientOutDir: string
  staticOutDir: string
  port?: number
  host?: string
  configFile: string | null
}

const CONFIG_FILES = ["kiko.config.ts", "kiko.config.js", "kiko.config.mjs"] as const

const STRING_KEYS = [
  "appEntry",
  "clientEntry",
  "devOutDir",
  "clientOutDir",
  "staticOutDir",
  "host",
] as const

/** Relative path for logs, falling back to the absolute path outside root. */
export function displayPath(root: string, file: string): string {
  const rel = relative(root, file)
  if (rel === "") return "."
  if (rel.startsWith("..")) return file
  return rel.replaceAll("\\", "/")
}

async function findConfigFile(root: string): Promise<string | null> {
  for (const name of CONFIG_FILES) {
    const candidate = resolve(root, name)
    if (existsSync(candidate)) return candidate
  }
  return null
}

/**
 * Resolve the project root configuration. Validates that the root directory
 * exists and that an optional kiko.config.* default-exports a plain object with
 * the documented key types.
 */
export async function loadConfig(rootInput: string, cwd: string): Promise<ResolvedConfig> {
  const root = resolve(cwd, rootInput)
  let rootStat
  try {
    rootStat = await stat(root)
  } catch {
    throw new CliError(`project root not found: ${root}`)
  }
  if (!rootStat.isDirectory()) throw new CliError(`project root is not a directory: ${root}`)

  let raw: Record<string, unknown> = {}
  const configFile = await findConfigFile(root)
  if (configFile) {
    const label = displayPath(root, configFile)
    let mod: Record<string, unknown>
    try {
      mod = (await import(`${pathToFileURL(configFile).href}?kiko=${Date.now()}`)) as Record<
        string,
        unknown
      >
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new CliError(`failed to load ${label}: ${message}`, { cause: error })
    }
    const value = mod.default
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new CliError(`${label} must default-export a plain object`)
    }
    raw = value as Record<string, unknown>
  }

  for (const key of STRING_KEYS) {
    const value = raw[key]
    if (value !== undefined && (typeof value !== "string" || value.trim() === "")) {
      throw new CliError(`kiko.config: "${key}" must be a non-empty string`)
    }
  }
  if (raw.port !== undefined) {
    const port = raw.port
    if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535) {
      throw new CliError(`kiko.config: "port" must be an integer between 0 and 65535`)
    }
  }

  const strings = raw as Partial<Record<(typeof STRING_KEYS)[number], string>>
  return {
    root,
    appEntry: resolve(root, strings.appEntry ?? "src/app.tsx"),
    clientEntry: resolve(root, strings.clientEntry ?? "src/client.tsx"),
    devOutDir: resolve(root, strings.devOutDir ?? ".kiko/dev"),
    clientOutDir: resolve(root, strings.clientOutDir ?? "dist/client"),
    staticOutDir: resolve(root, strings.staticOutDir ?? "dist/static"),
    ...(typeof raw.port === "number" ? { port: raw.port } : {}),
    ...(typeof strings.host === "string" ? { host: strings.host } : {}),
    configFile,
  }
}

const REQUIRED_APP_EXPORTS = "must export `routes` (array) and `render(router)` (function)"

/** Load the user app module (`src/app.tsx`) with a cache-busting query. */
export async function importAppModule(
  appEntry: string,
  cacheKey: string,
  root: string,
): Promise<Record<string, unknown>> {
  if (!existsSync(appEntry)) {
    throw new CliError(
      `app module not found: ${displayPath(root, appEntry)} (expected ${REQUIRED_APP_EXPORTS})`,
    )
  }
  const url = pathToFileURL(appEntry)
  url.searchParams.set("kiko", cacheKey)
  try {
    return (await import(url.href)) as Record<string, unknown>
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new CliError(`failed to import ${displayPath(root, appEntry)}: ${message}`, {
      cause: error,
    })
  }
}

/** Validate the route table recursively; reports the exact route location of a bad entry. */
export function validateRoutes(routes: readonly unknown[], label: string): void {
  const visit = (list: readonly unknown[], prefix: string): void => {
    for (let i = 0; i < list.length; i++) {
      const record = list[i]
      const at = `${prefix}[${i}]`
      if (typeof record !== "object" || record === null || Array.isArray(record)) {
        throw new CliError(`${label}: ${at} must be a route object`)
      }
      const route = record as Record<string, unknown>
      if (typeof route.path !== "string" || route.path.length === 0) {
        throw new CliError(`${label}: ${at}.path must be a non-empty string (e.g. "/" or "*")`)
      }
      if (route.component !== undefined && typeof route.component !== "function") {
        throw new CliError(`${label}: ${at}.component must be a function`)
      }
      if (route.loader !== undefined && typeof route.loader !== "function") {
        throw new CliError(`${label}: ${at}.loader must be a function`)
      }
      if (route.action !== undefined && typeof route.action !== "function") {
        throw new CliError(`${label}: ${at}.action must be a function`)
      }
      if (route.children !== undefined) {
        if (!Array.isArray(route.children)) {
          throw new CliError(`${label}: ${at}.children must be an array`)
        }
        visit(route.children, `${at}.children`)
      }
    }
  }
  visit(routes, `${label}: routes`)
}

export interface AppModule {
  routes: readonly unknown[]
  render: (router: unknown) => unknown
  /** Optional document shell (shape defined by @kikojs/app); passed through untouched. */
  document?: unknown
  getStaticPaths?: () => unknown
  /** Optional fallback page title (passed to @kikojs/app as `title`). */
  title?: string
  /** Optional document language (passed to @kikojs/app as `lang`). */
  lang?: string
  raw: Record<string, unknown>
}

/** Known app-module exports forwarded to @kikojs/app as handler/prerender options. */
export function appOptions(app: AppModule): Record<string, unknown> {
  const options: Record<string, unknown> = {
    routes: app.routes,
    render: app.render,
  }
  if (app.document !== undefined) options.document = app.document
  if (app.getStaticPaths) options.getStaticPaths = app.getStaticPaths
  if (app.title !== undefined) options.title = app.title
  if (app.lang !== undefined) options.lang = app.lang
  return options
}

/** Import and validate an app module. Throws CliError with a readable message. */
export async function loadAppModule(
  root: string,
  appEntry: string,
  cacheKey: string,
): Promise<AppModule> {
  if (!existsSync(appEntry)) {
    throw new CliError(
      `app module not found: ${displayPath(root, appEntry)} (expected ${REQUIRED_APP_EXPORTS})`,
    )
  }
  const raw = await importAppModule(appEntry, cacheKey, root)
  const label = displayPath(root, appEntry)
  if (!Array.isArray(raw.routes)) {
    throw new CliError(`${label} ${REQUIRED_APP_EXPORTS}; \`routes\` is missing or not an array`)
  }
  if (typeof raw.render !== "function") {
    throw new CliError(`${label} ${REQUIRED_APP_EXPORTS}; \`render\` is missing or not a function`)
  }
  const document = raw.document
  if (document !== undefined && typeof document !== "function" && typeof document !== "object") {
    throw new CliError(`${label}: \`document\` must be a function or object when exported`)
  }
  const getStaticPaths = raw.getStaticPaths
  if (getStaticPaths !== undefined && typeof getStaticPaths !== "function") {
    throw new CliError(`${label}: \`getStaticPaths\` must be a function when exported`)
  }
  for (const key of ["title", "lang"] as const) {
    if (raw[key] !== undefined && typeof raw[key] !== "string") {
      throw new CliError(`${label}: \`${key}\` must be a string when exported`)
    }
  }
  validateRoutes(raw.routes, label)
  return {
    routes: raw.routes,
    render: raw.render as (router: unknown) => unknown,
    ...(document !== undefined ? { document } : {}),
    ...(typeof getStaticPaths === "function"
      ? { getStaticPaths: getStaticPaths as () => unknown }
      : {}),
    ...(typeof raw.title === "string" ? { title: raw.title } : {}),
    ...(typeof raw.lang === "string" ? { lang: raw.lang } : {}),
    raw,
  }
}

/** Ensure the client entry exists (dev/build/start). */
export function validateClientEntry(root: string, clientEntry: string): void {
  if (!existsSync(clientEntry)) {
    throw new CliError(
      `client entry not found: ${displayPath(root, clientEntry)} (expected a hydration entry that calls hydrate())`,
    )
  }
}

/** Port/host precedence: CLI flag > environment > kiko.config > built-in default. */
export function resolveServerBinding(
  config: ResolvedConfig,
  env: Record<string, string | undefined>,
  flags: { port?: number; host?: string },
): { port: number; host: string } {
  let port = flags.port ?? config.port
  if (port === undefined) {
    const envPort = env.PORT
    if (envPort !== undefined && envPort !== "") {
      const parsed = Number(envPort)
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new CliError(`invalid PORT environment variable: "${envPort}" (expected 0-65535)`)
      }
      port = parsed
    }
  }
  const host = flags.host ?? env.HOST ?? config.host ?? "localhost"
  return { port: port ?? 3000, host }
}
