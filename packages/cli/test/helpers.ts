import { cp, mkdtemp, rm } from "node:fs/promises"
import { join, resolve } from "node:path"

export const CLI_ENTRY = resolve(import.meta.dir, "..", "src", "cli.ts")

/** Copy a fixture's src/ into a fresh temp project under packages/cli/test (so deps resolve). */
export async function makeProject(fixture: "basic" | "custom"): Promise<string> {
  const dir = await mkdtemp(join(import.meta.dir, `.tmp-${fixture}-`))
  await cp(join(import.meta.dir, "fixtures", fixture, "src"), join(dir, "src"), { recursive: true })
  return dir
}

export async function removeProject(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true })
}

export interface CliResult {
  code: number
  stdout: string
  stderr: string
}

/** Run the CLI in-process with captured output (for non-server commands). */
export async function runCliInProcess(
  args: string[],
  options: { cwd?: string; env?: Record<string, string | undefined>; signal?: AbortSignal } = {},
): Promise<CliResult> {
  const { runCli } = await import("../src/index")
  let stdout = ""
  let stderr = ""
  const code = await runCli(args, {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    env: options.env ?? {},
    stdout: text => {
      stdout += text
    },
    stderr: text => {
      stderr += text
    },
    ...(options.signal ? { signal: options.signal } : {}),
  })
  return { code, stdout, stderr }
}

export interface SpawnedServer {
  url: string
  proc: ReturnType<typeof Bun.spawn>
  stdout: () => string
  stderr: () => string
  stop: () => Promise<void>
}

/** Spawn `bun src/cli.ts <args>` and wait for the "listening on <url>" line. */
export async function spawnCliServer(
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
): Promise<SpawnedServer> {
  const proc = Bun.spawn([process.execPath, CLI_ENTRY, ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  })
  const decoder = new TextDecoder()
  let stdout = ""
  let stderr = ""
  let settled = false
  let resolveUrl: (url: string) => void = () => {}
  let rejectUrl: (error: Error) => void = () => {}
  const urlPromise = new Promise<string>((resolve, reject) => {
    resolveUrl = resolve
    rejectUrl = reject
  })

  const readStdout = (async () => {
    const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      stdout += decoder.decode(value, { stream: true })
      if (!settled) {
        const match = /listening on (http:\/\/[^\s]+)/.exec(stdout)
        if (match?.[1]) {
          settled = true
          resolveUrl(match[1])
        }
      }
    }
  })()

  const readStderr = (async () => {
    const reader = (proc.stderr as ReadableStream<Uint8Array>).getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      stderr += decoder.decode(value, { stream: true })
    }
  })()

  void proc.exited.then(() => {
    if (!settled) {
      settled = true
      rejectUrl(
        new Error(`server exited before printing a URL\nstdout:\n${stdout}\nstderr:\n${stderr}`),
      )
    }
  })

  let url: string
  try {
    url = await Promise.race([
      urlPromise,
      Bun.sleep(20_000).then(() => {
        throw new Error(`timed out waiting for server URL\nstdout:\n${stdout}\nstderr:\n${stderr}`)
      }),
    ])
  } catch (error) {
    proc.kill("SIGKILL")
    await proc.exited
    throw error
  }

  const stop = async (): Promise<void> => {
    if (proc.exitCode !== null) {
      await Promise.allSettled([readStdout, readStderr])
      return
    }
    proc.kill("SIGTERM")
    const exited = await Promise.race([
      proc.exited.then(() => true),
      Bun.sleep(5_000).then(() => false),
    ])
    if (!exited) {
      proc.kill("SIGKILL")
      await proc.exited
    }
    await Promise.allSettled([readStdout, readStderr])
  }

  return {
    url,
    proc,
    stdout: () => stdout,
    stderr: () => stderr,
    stop,
  }
}
