import { afterEach, describe, expect, it } from "bun:test"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { makeTempDir, removeTempDir, runProcess } from "./test-helpers"

const SCRIPT = resolve(import.meta.dirname, "check-publish.ts")

async function runGuard(pkg: Record<string, unknown>): Promise<{
  status: number | null
  stdout: string
  stderr: string
}> {
  const dir = await makeTempDir("publish-guard")
  try {
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "fixture-pkg", ...pkg }))
    return runProcess(process.execPath, [SCRIPT], { cwd: dir })
  } finally {
    await removeTempDir(dir)
  }
}

describe("publish guard", () => {
  afterEach(() => {
    // Each case runs in its own temp cwd/process; nothing global to restore.
  })

  it("passes for a package whose runtime ranges are plain semver", async () => {
    const result = await runGuard({
      dependencies: { "@kikojs/dom": "^0.5.0" },
      peerDependencies: { "signal-polyfill": "^0.2.0" },
      optionalDependencies: { react: ">=18" },
      devDependencies: { "@kikojs/signal": "workspace:*" },
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("publish guard ok: fixture-pkg")
  })

  it("fails when a runtime dependency still uses the workspace protocol", async () => {
    const result = await runGuard({ dependencies: { "@kikojs/dom": "workspace:*" } })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("refusing to publish fixture-pkg")
    expect(result.stderr).toContain("dependencies.@kikojs/dom: workspace:*")
  })

  it("checks peerDependencies and optionalDependencies too", async () => {
    const result = await runGuard({
      peerDependencies: { "@kikojs/hmr": "workspace:^0.3.0" },
      optionalDependencies: { react: "workspace:~" },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("peerDependencies.@kikojs/hmr")
    expect(result.stderr).toContain("optionalDependencies.react")
  })

  it("reports every offending entry, not just the first", async () => {
    const result = await runGuard({
      dependencies: { a: "workspace:*", b: "^1.0.0", c: "workspace:^2.0.0" },
      peerDependencies: { d: "workspace:*" },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("dependencies.a")
    expect(result.stderr).toContain("dependencies.c")
    expect(result.stderr).toContain("peerDependencies.d")
    expect(result.stderr).not.toContain("dependencies.b")
  })

  it("ignores workspace protocol in devDependencies (never shipped to consumers)", async () => {
    const result = await runGuard({
      devDependencies: { "@kikojs/dom": "workspace:*", typescript: "workspace:*" },
    })
    expect(result.status).toBe(0)
  })

  it("passes a package with no runtime dependency fields at all", async () => {
    const result = await runGuard({})
    expect(result.status).toBe(0)
  })

  it("skips private workspace packages that are never published", async () => {
    const result = await runGuard({
      private: true,
      dependencies: { "@kikojs/signal": "workspace:*" },
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("publish guard ok: fixture-pkg (private, not published)")
  })
})
