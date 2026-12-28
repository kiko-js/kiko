import { describe, expect, it } from "bun:test"
import { cp, mkdir, readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { makeTempDir, removeTempDir, runProcess } from "./test-helpers"

const SCRIPT_SOURCE = resolve(import.meta.dirname, "prebuild-deps.ts")

interface PkgSpec {
  name: string
  version?: string
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  /** Whether the package advertises a `build` script (defaults to true). */
  buildable?: boolean
  /** Whether running its build should fail. */
  failBuild?: boolean
}

/**
 * Build a self-contained workspace fixture: the script under test is copied to
 * `<root>/scripts/prebuild-deps.ts`, so its `import.meta.dirname/../packages`
 * lookup targets the fixture. Each package's `build` appends its name to the
 * shared BUILD_LOG, which records the exact build order.
 */
async function createWorkspace(specs: PkgSpec[]): Promise<string> {
  const root = await makeTempDir("prebuild")
  await mkdir(join(root, "scripts"), { recursive: true })
  await cp(SCRIPT_SOURCE, join(root, "scripts/prebuild-deps.ts"))
  for (const spec of specs) {
    const dir = join(root, "packages", spec.name)
    await mkdir(join(dir, "src"), { recursive: true })
    const scripts: Record<string, string> = {}
    if (spec.buildable !== false) {
      scripts.build = "bun build.ts"
      await writeFile(
        join(dir, "build.ts"),
        `import { appendFileSync } from "node:fs"\n` +
          `appendFileSync(process.env.BUILD_LOG!, ${JSON.stringify(spec.name)} + "\\n")\n` +
          (spec.failBuild ? `throw new Error("build failed for ${spec.name}")\n` : ""),
      )
    }
    const manifest: Record<string, unknown> = {
      name: spec.name,
      version: spec.version ?? "0.0.0",
      type: "module",
      scripts,
    }
    if (spec.dependencies) manifest.dependencies = spec.dependencies
    if (spec.peerDependencies) manifest.peerDependencies = spec.peerDependencies
    if (spec.optionalDependencies) manifest.optionalDependencies = spec.optionalDependencies
    await writeFile(join(dir, "package.json"), JSON.stringify(manifest, null, 2))
  }
  return root
}

async function runPrebuild(
  root: string,
  packageName: string,
): Promise<{ status: number | null; stdout: string; stderr: string; order: string[] }> {
  const logPath = join(root, "build.log")
  const result = runProcess(process.execPath, [join(root, "scripts/prebuild-deps.ts")], {
    cwd: join(root, "packages", packageName),
    env: { ...process.env, BUILD_LOG: logPath },
  })
  let order: string[] = []
  try {
    order = (await readFile(logPath, "utf8")).trim().split("\n").filter(Boolean)
  } catch {
    order = []
  }
  return { ...result, order }
}

const WORKSPACE_FIXTURES: PkgSpec[] = [
  { name: "sync", version: "1.0.0" },
  { name: "core", dependencies: { sync: "^1.0.0" } },
  { name: "ui", peerDependencies: { core: "^1.0.0" }, optionalDependencies: { sync: "^1.0.0" } },
  { name: "app", dependencies: { ui: "^1.0.0", core: "^1.0.0" } },
]

describe("prebuild-deps", () => {
  it("builds in-repo dependencies before the package, in topological order", async () => {
    const root = await createWorkspace(WORKSPACE_FIXTURES)
    try {
      const result = await runPrebuild(root, "app")
      expect(result.status, result.stderr).toBe(0)
      // sync → core → ui, each exactly once; app itself is not built here.
      expect(result.order).toEqual(["sync", "core", "ui"])
    } finally {
      await removeTempDir(root)
    }
  })

  it("skips packages with no in-repo build dependencies", async () => {
    const root = await createWorkspace(WORKSPACE_FIXTURES)
    try {
      const result = await runPrebuild(root, "sync")
      expect(result.status).toBe(0)
      expect(result.order).toEqual([])
      expect(result.stdout).toContain("no in-repo build dependencies")
    } finally {
      await removeTempDir(root)
    }
  })

  it("ignores external dependencies and in-repo packages without a build script", async () => {
    const root = await createWorkspace([
      { name: "types", buildable: false },
      { name: "lib", dependencies: { types: "^1.0.0", "signal-polyfill": "^0.2.0" } },
      { name: "app", dependencies: { lib: "^1.0.0" } },
    ])
    try {
      const result = await runPrebuild(root, "app")
      expect(result.status).toBe(0)
      expect(result.order).toEqual(["lib"])
    } finally {
      await removeTempDir(root)
    }
  })

  it("builds each dependency only once in a diamond dependency graph", async () => {
    const root = await createWorkspace([
      { name: "base" },
      { name: "left", dependencies: { base: "^1.0.0" } },
      { name: "right", dependencies: { base: "^1.0.0", left: "^1.0.0" } },
      { name: "top", dependencies: { left: "^1.0.0", right: "^1.0.0" } },
    ])
    try {
      const result = await runPrebuild(root, "top")
      expect(result.status).toBe(0)
      expect(result.order).toEqual(["base", "left", "right"])
      expect(new Set(result.order).size).toBe(result.order.length)
    } finally {
      await removeTempDir(root)
    }
  })

  it("breaks dependency cycles without looping forever", async () => {
    const root = await createWorkspace([
      { name: "a", dependencies: { b: "^1.0.0" } },
      { name: "b", dependencies: { a: "^1.0.0" } },
      { name: "app", dependencies: { a: "^1.0.0" } },
    ])
    try {
      const result = await runPrebuild(root, "app")
      expect(result.status).toBe(0)
      expect(result.order.sort()).toEqual(["a", "b"])
    } finally {
      await removeTempDir(root)
    }
  })

  it("propagates a dependency build failure with its exit code", async () => {
    const root = await createWorkspace([
      { name: "broken", failBuild: true },
      { name: "app", dependencies: { broken: "^1.0.0" } },
    ])
    try {
      const result = await runPrebuild(root, "app")
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain("dependency build failed: broken")
    } finally {
      await removeTempDir(root)
    }
  })
})
