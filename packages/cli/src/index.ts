import { parseCli, helpText } from "./args"
import type { CliOptions } from "./args"
import { runCheck } from "./commands/check"
import { runBuild } from "./commands/build"
import { runDev } from "./commands/dev"
import { runGenerate } from "./commands/generate"
import { runPreview } from "./commands/preview"
import { runStart } from "./commands/start"
import { CliError, UsageError, errorMessage } from "./errors"
import type { CommandContext } from "./runtime"

export { COMMANDS, helpText, parseCli } from "./args"
export type {
  BuildOptions,
  CheckOptions,
  CliHelp,
  CliOptions,
  CliVersion,
  CommandName,
  DevOptions,
  GenerateOptions,
  PreviewOptions,
  StartOptions,
} from "./args"
export { runBuild } from "./commands/build"
export { runCheck } from "./commands/check"
export { runDev } from "./commands/dev"
export { runGenerate } from "./commands/generate"
export { runPreview } from "./commands/preview"
export { runStart } from "./commands/start"
export { CliError, UsageError, errorMessage } from "./errors"

export interface RunCliOptions {
  /** Working directory used to resolve relative roots (default process.cwd()). */
  cwd?: string
  /** Environment precedence source for PORT/HOST/KIKO_DEVTOOLS (default process.env). */
  env?: Record<string, string | undefined>
  /** Raw stdout sink (default process.stdout.write). */
  stdout?: (text: string) => void
  /** Raw stderr sink (default process.stderr.write). */
  stderr?: (text: string) => void
  /** Abort long-running servers (tests / embedding). */
  signal?: AbortSignal
}

async function readVersion(): Promise<string> {
  try {
    const file = new URL("../package.json", import.meta.url)
    const pkg = (await Bun.file(file).json()) as { version?: unknown }
    return typeof pkg.version === "string" ? pkg.version : "0.0.0"
  } catch {
    return "0.0.0"
  }
}

/**
 * Run the `kiko` CLI programmatically. Returns the exit code (0 success,
 * 1 runtime/build failure, 2 usage error); never calls process.exit.
 * Long-running commands (dev/start/preview) resolve after shutdown.
 */
export async function runCli(
  argv: readonly string[],
  options: RunCliOptions = {},
): Promise<number> {
  const ctx: CommandContext = {
    cwd: options.cwd ?? process.cwd(),
    env: options.env ?? (process.env as Record<string, string | undefined>),
    stdout: options.stdout ?? (text => process.stdout.write(text)),
    stderr: options.stderr ?? (text => process.stderr.write(text)),
    ...(options.signal ? { signal: options.signal } : {}),
  }
  try {
    const parsed: CliOptions = parseCli(argv)
    switch (parsed.command) {
      case "help":
        ctx.stdout(helpText(parsed.commandName) + "\n")
        return 0
      case "version":
        ctx.stdout(`kiko ${await readVersion()}\n`)
        return 0
      case "dev":
        return await runDev(parsed, ctx)
      case "build":
        return await runBuild(parsed, ctx)
      case "start":
        return await runStart(parsed, ctx)
      case "generate":
        return await runGenerate(parsed, ctx)
      case "preview":
        return await runPreview(parsed, ctx)
      case "check":
        return await runCheck(parsed, ctx)
    }
  } catch (error) {
    if (error instanceof UsageError) {
      ctx.stderr(`kiko: ${error.message}\n`)
      ctx.stderr(`Run "kiko --help" or "kiko <command> --help" for usage.\n`)
      return 2
    }
    if (error instanceof CliError) {
      ctx.stderr(`kiko: ${error.message}\n`)
      if (ctx.env.KIKO_DEBUG === "1" && error.stack) ctx.stderr(error.stack + "\n")
      return 1
    }
    ctx.stderr(`kiko: unexpected error: ${errorMessage(error)}\n`)
    if (error instanceof Error && error.stack && ctx.env.KIKO_DEBUG === "1") {
      ctx.stderr(error.stack + "\n")
    }
    return 1
  }
}

/** Entrypoint used by src/cli.ts and the built bin. */
export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<never> {
  const code = await runCli(argv)
  process.exit(code)
}
