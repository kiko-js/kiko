import { UsageError } from "./errors"

export const COMMANDS = ["dev", "build", "start", "generate", "preview", "check"] as const
export type CommandName = (typeof COMMANDS)[number]

export interface CliHelp {
  command: "help"
  /** Set when help was requested for a specific command (e.g. `kiko dev --help`). */
  commandName?: CommandName
}

export interface CliVersion {
  command: "version"
}

export interface DevOptions {
  command: "dev"
  root: string
  port?: number
  host?: string
  /** Client output directory relative to root; defaults to `.kiko/dev`. */
  out?: string
  /** Inject the SSE full-page-reload client into the dev bundle. */
  reload: boolean
}

export interface BuildOptions {
  command: "build"
  root: string
  /** Client output directory relative to root; defaults to `dist/client`. */
  out?: string
}

export interface StartOptions {
  command: "start"
  root: string
  port?: number
  host?: string
  /** Expose /__kiko/* even outside dev (also enabled by KIKO_DEVTOOLS=1). */
  devtools: boolean
}

export interface GenerateOptions {
  command: "generate"
  root: string
  /** Static output directory relative to root; defaults to `dist/static`. */
  out?: string
}

export interface PreviewOptions {
  command: "preview"
  root: string
  port?: number
  host?: string
  /** Directory to serve; defaults to dist/static, then dist/client. */
  dir?: string
}

export interface CheckOptions {
  command: "check"
  root: string
  paths: string[]
  json: boolean
  all: boolean
}

export type CliOptions =
  | CliHelp
  | CliVersion
  | DevOptions
  | BuildOptions
  | StartOptions
  | GenerateOptions
  | PreviewOptions
  | CheckOptions

interface FlagDef {
  type: "string" | "boolean"
  alias?: string
}

type FlagDefs = Record<string, FlagDef>

type FlagValues = Record<string, string | boolean>

const PORT_FLAG: FlagDef = { type: "string", alias: "p" }
const HOST_FLAG: FlagDef = { type: "string" }
const OUT_FLAG: FlagDef = { type: "string", alias: "o" }

function isCommandName(value: string): value is CommandName {
  return (COMMANDS as readonly string[]).includes(value)
}

function parseFlags(
  tokens: readonly string[],
  defs: FlagDefs,
  command: CommandName,
): { flags: FlagValues; positionals: string[] } {
  const byAlias = new Map<string, string>()
  for (const [name, def] of Object.entries(defs)) {
    if (def.alias) byAlias.set(def.alias, name)
  }
  const flags: FlagValues = {}
  const positionals: string[] = []
  let afterSeparator = false
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (afterSeparator) {
      positionals.push(token)
      continue
    }
    if (token === "--") {
      afterSeparator = true
      continue
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=")
      const name = eq === -1 ? token.slice(2) : token.slice(2, eq)
      const inline = eq === -1 ? undefined : token.slice(eq + 1)
      const def = defs[name]
      if (!def) throw new UsageError(`unknown option "--${name}" for "kiko ${command}"`)
      if (def.type === "boolean") {
        if (inline === undefined) {
          flags[name] = true
        } else if (inline === "true" || inline === "false") {
          flags[name] = inline === "true"
        } else {
          throw new UsageError(`option "--${name}" does not take a value`)
        }
        continue
      }
      if (inline !== undefined) {
        flags[name] = inline
        continue
      }
      const next = tokens[i + 1]
      if (next === undefined) throw new UsageError(`option "--${name}" requires a value`)
      flags[name] = next
      i++
      continue
    }
    if (token.startsWith("-") && token !== "-") {
      const eq = token.indexOf("=")
      const shortName = eq === -1 ? token.slice(1) : token.slice(1, eq)
      const name = byAlias.get(shortName)
      if (!name) throw new UsageError(`unknown option "-${shortName}" for "kiko ${command}"`)
      const def = defs[name]!
      const inline = eq === -1 ? undefined : token.slice(eq + 1)
      if (def.type === "boolean") {
        if (inline === undefined) {
          flags[name] = true
        } else if (inline === "true" || inline === "false") {
          flags[name] = inline === "true"
        } else {
          throw new UsageError(`option "-${shortName}" does not take a value`)
        }
        continue
      }
      if (inline !== undefined) {
        flags[name] = inline
        continue
      }
      const next = tokens[i + 1]
      if (next === undefined) throw new UsageError(`option "-${shortName}" requires a value`)
      flags[name] = next
      i++
      continue
    }
    positionals.push(token)
  }
  return { flags, positionals }
}

function readString(flags: FlagValues, name: string): string | undefined {
  const value = flags[name]
  return typeof value === "string" ? value : undefined
}

function readPort(flags: FlagValues): number | undefined {
  const raw = readString(flags, "port")
  if (raw === undefined) return undefined
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new UsageError(`invalid value for "--port": "${raw}" (expected a port number 0-65535)`)
  }
  return port
}

function oneRoot(positionals: readonly string[], command: CommandName): string {
  if (positionals.length > 1) {
    throw new UsageError(
      `unexpected argument "${positionals[1]}" for "kiko ${command}" (only one project root is accepted)`,
    )
  }
  return positionals[0] ?? "."
}

/**
 * Parse `kiko` argv (without the runtime/script prefix). Pure: never reads env,
 * never prints. Throws `UsageError` on malformed input.
 */
export function parseCli(argv: readonly string[]): CliOptions {
  const args = [...argv]
  if (args.length === 0) return { command: "help" }
  if (args[0] === "help") {
    const topic = args.slice(1).find(token => isCommandName(token))
    return { command: "help", ...(topic ? { commandName: topic } : {}) }
  }
  let separatorAt = args.indexOf("--")
  if (separatorAt === -1) separatorAt = args.length
  const flagTokens = args.slice(0, separatorAt)
  if (flagTokens.includes("-h") || flagTokens.includes("--help")) {
    const topic = flagTokens.find(token => isCommandName(token))
    return { command: "help", ...(topic ? { commandName: topic } : {}) }
  }
  if (flagTokens.includes("-v") || flagTokens.includes("--version")) {
    return { command: "version" }
  }
  const commandToken = args[0]!
  if (!isCommandName(commandToken)) {
    if (commandToken.startsWith("-")) {
      throw new UsageError(`unknown option "${commandToken}"`)
    }
    throw new UsageError(`unknown command "${commandToken}"`)
  }
  const rest = args.slice(1)
  switch (commandToken) {
    case "dev": {
      const { flags, positionals } = parseFlags(
        rest,
        { port: PORT_FLAG, host: HOST_FLAG, out: OUT_FLAG, "no-reload": { type: "boolean" } },
        "dev",
      )
      return {
        command: "dev",
        root: oneRoot(positionals, "dev"),
        port: readPort(flags),
        host: readString(flags, "host"),
        out: readString(flags, "out"),
        reload: flags["no-reload"] !== true,
      }
    }
    case "build": {
      const { flags, positionals } = parseFlags(rest, { out: OUT_FLAG }, "build")
      return {
        command: "build",
        root: oneRoot(positionals, "build"),
        out: readString(flags, "out"),
      }
    }
    case "start": {
      const { flags, positionals } = parseFlags(
        rest,
        { port: PORT_FLAG, host: HOST_FLAG, devtools: { type: "boolean" } },
        "start",
      )
      return {
        command: "start",
        root: oneRoot(positionals, "start"),
        port: readPort(flags),
        host: readString(flags, "host"),
        devtools: flags.devtools === true,
      }
    }
    case "generate": {
      const { flags, positionals } = parseFlags(rest, { out: OUT_FLAG }, "generate")
      return {
        command: "generate",
        root: oneRoot(positionals, "generate"),
        out: readString(flags, "out"),
      }
    }
    case "preview": {
      const { flags, positionals } = parseFlags(
        rest,
        { port: PORT_FLAG, host: HOST_FLAG, dir: { type: "string", alias: "d" } },
        "preview",
      )
      return {
        command: "preview",
        root: oneRoot(positionals, "preview"),
        port: readPort(flags),
        host: readString(flags, "host"),
        dir: readString(flags, "dir"),
      }
    }
    case "check": {
      const { flags, positionals } = parseFlags(
        rest,
        {
          root: { type: "string", alias: "r" },
          json: { type: "boolean" },
          all: { type: "boolean" },
        },
        "check",
      )
      return {
        command: "check",
        root: readString(flags, "root") ?? ".",
        paths: positionals,
        json: flags.json === true,
        all: flags.all === true,
      }
    }
  }
}

const MAIN_HELP = `kiko — fullstack CLI for kiko apps

Usage:
  kiko <command> [root] [options]

Commands:
  dev [root]        Development server (SSR + client build + SSE full-page reload)
  build [root]      Build the client bundle into dist/client (hashed entry + manifest.json)
  start [root]      Serve the production app + dist/client static assets
  generate [root]   Pre-render static pages into dist/static (SSG)
  preview [root]    Serve dist/static (or dist/client) statically
  check [paths...]  Run @kikojs/check diagnostics (--json, --root, --all)

Project convention:
  src/app.tsx       exports routes, render(router), optional document(ctx) / getStaticPaths()
  src/client.tsx    hydration entry (createRouter + hydrate)
  kiko.config.ts    optional { appEntry, clientEntry, devOutDir, clientOutDir, staticOutDir, port, host }

Environment:
  PORT, HOST        default server port / host (overridden by --port / --host)
  KIKO_DEVTOOLS=1   expose /__kiko/* in "kiko start" (dev always exposes them)
  KIKO_DEBUG=1      print stack traces for unexpected errors

Run "kiko <command> --help" for command options. Options: -h/--help, -v/--version.`

const COMMAND_HELP: Record<CommandName, string> = {
  dev: `kiko dev [root] [options]

Start the development server. Watches src/ for changes, rebuilds the client
bundle into .kiko/dev, reloads the server app module, and notifies connected
browsers to reload over SSE (/__kiko/hmr). /__kiko/* is served by
@kikojs/devtools.

Options:
  -p, --port <port>     port to listen on (default: PORT or 3000; 0 = random)
      --host <host>     hostname to listen on (default: HOST or localhost)
  -o, --out <dir>       client output dir, relative to root (default: .kiko/dev)
      --no-reload       do not inject the SSE reload client into the bundle

Files:
  src/app.tsx must export routes and render(router); src/client.tsx must exist.`,
  build: `kiko build [root] [options]

Build the client entry (src/client.tsx) for production. The entry filename is
content-hashed (client-<hash>.js); chunks use chunk-<hash>.js and sourcemaps are
emitted alongside. A manifest.json (entry/chunks/files) is written to the output
directory, and dist/server/manifest.json records the server entry + client entry.

Options:
  -o, --out <dir>       client output dir, relative to root (default: dist/client)

Exits non-zero on build or app-module validation failure.`,
  start: `kiko start [root] [options]

Serve the production app (src/app.tsx) plus static files from dist/client.
Run "kiko build" first. /__kiko/* is not exposed unless --devtools or
KIKO_DEVTOOLS=1 is set.

Options:
  -p, --port <port>     port to listen on (default: PORT or 3000; 0 = random)
      --host <host>     hostname to listen on (default: HOST or localhost)
      --devtools        expose @kikojs/devtools endpoints /__kiko/*`,
  generate: `kiko generate [root] [options]

Pre-render static pages via @kikojs/app prerender: static route patterns plus
paths returned by the app module's getStaticPaths(). Writes <out>/index.html for
"/" and <out>/<path>/index.html for other paths.

Options:
  -o, --out <dir>       output dir, relative to root (default: dist/static)`,
  preview: `kiko preview [root] [options]

Serve a static build output directory. Defaults to dist/static when present,
otherwise dist/client. Supports SPA-style directory index fallback
(/users -> users/index.html or users.html).

Options:
  -p, --port <port>     port to listen on (default: PORT or 3000; 0 = random)
      --host <host>     hostname to listen on (default: HOST or localhost)
  -d, --dir <dir>       directory to serve, relative to root`,
  check: `kiko check [paths...] [options]

Run @kikojs/check diagnostics. With no paths, checkProject discovers kiko files
under src/ (and similar roots). A path that is a file or directory is checked
explicitly.

Options:
  -r, --root <dir>      project root (default: cwd)
      --json            print the CheckResult JSON (diagnostics/files/errorCount/warningCount)
      --all             include files without kiko imports/pragmas

Exit code: 0 clean (warnings allowed), 1 when any error diagnostic is found,
2 for usage errors (unknown option, missing path).`,
}

export function helpText(commandName?: CommandName): string {
  return commandName ? COMMAND_HELP[commandName] : MAIN_HELP
}
