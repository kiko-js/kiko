import { existsSync, statSync } from "node:fs"
import { resolve } from "node:path"
import type { CheckOptions } from "../args"
import { CliError, UsageError } from "../errors"
import { out, type CommandContext } from "../runtime"

interface CheckDiagnostic {
  code: string
  severity: "error" | "warning"
  file: string
  line: number
  column: number
  message: string
  hint?: string
}

interface CheckResult {
  diagnostics: CheckDiagnostic[]
  files: number
  errorCount: number
  warningCount: number
}

interface CheckRuntime {
  checkProject(root: string, opts?: { files?: string[]; all?: boolean }): Promise<CheckResult>
  formatDiagnostics(result: CheckResult): string
}

async function loadCheckRuntime(): Promise<CheckRuntime> {
  const specifier = "@kikojs/check"
  let mod: Record<string, unknown>
  try {
    mod = (await import(specifier)) as Record<string, unknown>
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new CliError(
      `could not load @kikojs/check: ${message}. Make sure dependencies are installed and the package is built.`,
      { cause: error },
    )
  }
  if (typeof mod.checkProject !== "function" || typeof mod.formatDiagnostics !== "function") {
    throw new CliError(
      "@kikojs/check does not export checkProject/formatDiagnostics (unexpected version)",
    )
  }
  return mod as unknown as CheckRuntime
}

/** `kiko check [paths...]`: delegate to @kikojs/check, pass through --json and exit code. */
export async function runCheck(options: CheckOptions, ctx: CommandContext): Promise<number> {
  const root = resolve(ctx.cwd, options.root)
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new UsageError(`check root not found or not a directory: ${root}`)
  }
  for (const path of options.paths) {
    if (!existsSync(resolve(root, path))) {
      throw new UsageError(`check path not found: ${path} (resolved against ${root})`)
    }
  }
  const runtime = await loadCheckRuntime()
  const opts: { files?: string[]; all?: boolean } = {}
  if (options.paths.length > 0) opts.files = options.paths
  if (options.all) opts.all = true

  let result: CheckResult
  try {
    result = await runtime.checkProject(root, opts)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new CliError(`check failed: ${message}`, { cause: error })
  }

  if (options.json) {
    out(ctx, JSON.stringify(result, null, 2))
  } else {
    let text = runtime.formatDiagnostics(result)
    if (typeof text !== "string") text = ""
    if (text.trim() !== "") out(ctx, text.replace(/\n+$/, ""))
  }
  return result.errorCount > 0 ? 1 : 0
}
