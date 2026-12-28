/**
 * Shared helpers for the root scripts' behavioral tests.
 *
 * Scripts under `scripts/` are entrypoints (several run `main()` at import),
 * so tests need a real process boundary or a controlled module reload. These
 * helpers keep that plumbing in one place: fresh imports with argv/cwd/exit
 * interception, console capture, and subprocess execution.
 */

import { spawnSync } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const require = createRequire(import.meta.url)
let importCounter = 0
void importCounter

/** Thrown by the exit stub so a script's `process.exit` unwinds to the test. */
export class ScriptExit extends Error {
  constructor(readonly code: number | undefined) {
    super(`script exited with code ${code ?? "undefined"}`)
    this.name = "ScriptExit"
  }
}

export interface ConsoleCapture {
  logs: string[]
  errors: string[]
  restore: () => void
}

/** Capture `console.log`/`console.error` lines instead of printing them. */
export function captureConsole(): ConsoleCapture {
  const logs: string[] = []
  const errors: string[] = []
  const originalLog = console.log
  const originalError = console.error
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "))
  }
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "))
  }
  return {
    logs,
    errors,
    restore() {
      console.log = originalLog
      console.error = originalError
    },
  }
}

export interface ExitCapture {
  readonly exitCode: number | undefined
  restore: () => void
}

/** Replace `process.exit` with a throw so exit codes can be asserted in-process. */
export function interceptExit(): ExitCapture {
  const originalExit = process.exit
  let exitCode: number | undefined
  process.exit = ((code?: number) => {
    exitCode = code
    throw new ScriptExit(code)
  }) as typeof process.exit
  return {
    get exitCode() {
      return exitCode
    },
    restore() {
      process.exit = originalExit
    },
  }
}

export interface ScriptRunResult {
  logs: string[]
  errors: string[]
  exitCode: number | undefined
  error: unknown
}

/**
 * Import a script entrypoint as if it were launched fresh from `cwd` with
 * `argv` (script path included), capturing its output and exit code.
 */
export async function runScriptFresh(
  scriptPath: string,
  options: { cwd: string; argv?: string[] },
): Promise<ScriptRunResult> {
  const absolute = resolve(scriptPath)
  const previousCwd = process.cwd()
  const previousArgv = process.argv
  const consoleCapture = captureConsole()
  const exitCapture = interceptExit()
  let error: unknown

  process.argv = [process.execPath, absolute, ...(options.argv ?? [])]
  process.chdir(options.cwd)
  try {
    // Scripts compute cwd/root at import time, so force a fresh evaluation.
    for (const key of Object.keys(require.cache)) {
      if (key === absolute || key.startsWith(`${absolute}?`)) delete require.cache[key]
    }
    await import(`${pathToFileURL(absolute).href}?kiko-test=${++importCounter}`)
  } catch (caught) {
    error = caught
  } finally {
    process.argv = previousArgv
    process.chdir(previousCwd)
    exitCapture.restore()
    consoleCapture.restore()
  }

  return {
    logs: consoleCapture.logs,
    errors: consoleCapture.errors,
    exitCode: exitCapture.exitCode,
    error,
  }
}

/** Run `fn` with `process.cwd()` set to `dir`. */
export async function withCwd<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const previous = process.cwd()
  process.chdir(dir)
  try {
    return await fn()
  } finally {
    process.chdir(previous)
  }
}

export async function makeTempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `kiko-${prefix}-`))
}

export async function removeTempDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true })
}

export interface ProcessResult {
  status: number | null
  stdout: string
  stderr: string
}

/** Spawn a real child process and capture its exit status and output. */
export function runProcess(
  command: string,
  args: string[],
  options: { cwd: string; env?: Record<string, string | undefined> },
): ProcessResult {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: "utf8",
  })
  if (result.error) throw result.error
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" }
}
