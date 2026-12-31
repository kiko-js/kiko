import { describe, expect, it } from "bun:test"
import { resolve } from "node:path"
import { checkProject } from "../src/index"

const FIXTURES = resolve(import.meta.dir, "fixtures")
const PROJECT = resolve(FIXTURES, "project")
const CLEAN = resolve(FIXTURES, "clean")
const WARN = resolve(FIXTURES, "warn")
const FLAT = resolve(FIXTURES, "flat")
const CLI = resolve(import.meta.dir, "../src/cli.ts")

describe("checkProject discovery", () => {
  it("discovers src/app/examples/pages/components and filters non-kiko files", async () => {
    const result = await checkProject(PROJECT)
    expect(result.files).toBe(7)
    expect(result.errorCount).toBe(1)
    expect(result.warningCount).toBe(3)
    expect(result.diagnostics.map(diagnostic => `${diagnostic.file}:${diagnostic.code}`)).toEqual([
      "examples/Bad.tsx:showForGetter",
      "src/App.tsx:keyProp",
      "src/App.tsx:signalGetInJsx",
      "src/nested/Deep.tsx:keyProp",
    ])
    expect(result.diagnostics.every(diagnostic => !diagnostic.file.includes("legacy"))).toBe(true)
    expect(result.diagnostics.every(diagnostic => !diagnostic.file.includes("node_modules"))).toBe(
      true,
    )
    expect(result.diagnostics.every(diagnostic => !diagnostic.file.includes("dist/"))).toBe(true)
    expect(result.diagnostics.every(diagnostic => !diagnostic.file.includes(".kiko"))).toBe(true)
    const bad = result.diagnostics.find(diagnostic => diagnostic.file === "examples/Bad.tsx")
    expect(bad).toMatchObject({ line: 6, column: 11, severity: "error" })
    const key = result.diagnostics.find(
      diagnostic => diagnostic.file === "src/App.tsx" && diagnostic.code === "keyProp",
    )
    expect(key).toMatchObject({ line: 6, column: 15, severity: "warning" })
  })

  it("includes every source file when all is true but still ignores excluded directories", async () => {
    const result = await checkProject(PROJECT, { all: true })
    expect(result.files).toBe(8)
    expect(result.errorCount).toBe(3)
    expect(result.warningCount).toBe(3)
    expect(result.diagnostics.map(diagnostic => `${diagnostic.file}:${diagnostic.code}`)).toEqual([
      "examples/Bad.tsx:showForGetter",
      "src/App.tsx:keyProp",
      "src/App.tsx:signalGetInJsx",
      "src/legacy.tsx:useReactHook",
      "src/legacy.tsx:useReactHook",
      "src/nested/Deep.tsx:keyProp",
    ])
  })

  it("scans a flat project root when none of the conventional directories exist", async () => {
    const result = await checkProject(FLAT)
    expect(result.files).toBe(1)
    expect(result.diagnostics).toEqual([])
    const all = await checkProject(FLAT, { all: true })
    expect(all.files).toBe(2)
    expect(all.diagnostics).toEqual([])
  })

  it("returns zero files for a clean project", async () => {
    const result = await checkProject(CLEAN)
    expect(result.files).toBe(1)
    expect(result.errorCount).toBe(0)
    expect(result.warningCount).toBe(0)
  })
})

describe("checkProject explicit files", () => {
  it("checks only the listed file and labels it relative to root", async () => {
    const result = await checkProject(PROJECT, { files: ["src/App.tsx"] })
    expect(result.files).toBe(1)
    expect(result.errorCount).toBe(0)
    expect(result.warningCount).toBe(2)
    expect(result.diagnostics.every(diagnostic => diagnostic.file === "src/App.tsx")).toBe(true)
  })

  it("recursively expands listed directories and applies the kiko filter", async () => {
    const result = await checkProject(PROJECT, { files: ["src"] })
    expect(result.files).toBe(4)
    expect(result.errorCount).toBe(0)
    expect(result.warningCount).toBe(3)

    const legacyOnly = await checkProject(PROJECT, { files: ["src/legacy.tsx"] })
    expect(legacyOnly.files).toBe(0)
    expect(legacyOnly.diagnostics).toEqual([])

    const legacyAll = await checkProject(PROJECT, { files: ["src/legacy.tsx"], all: true })
    expect(legacyAll.files).toBe(1)
    expect(legacyAll.errorCount).toBe(2)
  })

  it("accepts absolute paths and treats an explicit empty list as no files", async () => {
    const absolute = await checkProject(PROJECT, { files: [resolve(PROJECT, "examples/Bad.tsx")] })
    expect(absolute.files).toBe(1)
    expect(absolute.errorCount).toBe(1)
    expect(absolute.diagnostics[0]?.file).toBe("examples/Bad.tsx")

    const none = await checkProject(PROJECT, { files: [] })
    expect(none).toEqual({ diagnostics: [], files: 0, errorCount: 0, warningCount: 0 })
  })

  it("throws on missing roots or explicit paths", async () => {
    await expect(checkProject(resolve(FIXTURES, "missing"))).rejects.toThrow(
      "项目根目录不存在或不是目录",
    )
    await expect(checkProject(resolve(PROJECT, "src/App.tsx"))).rejects.toThrow(
      "项目根目录不存在或不是目录",
    )
    await expect(checkProject(PROJECT, { files: ["src/missing.tsx"] })).rejects.toThrow(
      "检查路径不存在",
    )
  })
})

interface CliResult {
  stdout: string
  stderr: string
  exitCode: number
}

async function runCliProcess(args: string[], cwd: string): Promise<CliResult> {
  const proc = Bun.spawn([process.execPath, CLI, ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { stdout, stderr, exitCode }
}

interface JsonResult {
  diagnostics: {
    code: string
    severity: string
    file: string
    line: number
    column: number
    message: string
    hint: string
  }[]
  files: number
  errorCount: number
  warningCount: number
}

describe("kiko-check CLI", () => {
  it("prints stable CheckResult JSON and exits 1 when errors exist", async () => {
    const result = await runCliProcess(["--json"], PROJECT)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toBe("")
    const json = JSON.parse(result.stdout) as JsonResult
    expect(Object.keys(json)).toEqual(["diagnostics", "files", "errorCount", "warningCount"])
    expect(json.files).toBe(7)
    expect(json.errorCount).toBe(1)
    expect(json.warningCount).toBe(3)
    expect(json.diagnostics.map(diagnostic => diagnostic.code)).toEqual([
      "showForGetter",
      "keyProp",
      "signalGetInJsx",
      "keyProp",
    ])
    expect(Object.keys(json.diagnostics[0] as object)).toEqual([
      "code",
      "severity",
      "file",
      "line",
      "column",
      "message",
      "hint",
    ])
  })

  it("prints human-readable diagnostics with hints and exits 1 on errors", async () => {
    const result = await runCliProcess([], PROJECT)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toBe("")
    expect(result.stdout).toContain("examples/Bad.tsx:6:11 error showForGetter")
    expect(result.stdout).toContain("  hint: ")
    expect(result.stdout).not.toContain("node_modules")
  })

  it("exits 0 with no output for a clean project", async () => {
    const result = await runCliProcess([], CLEAN)
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe("")
    expect(result.stderr).toBe("")
  })

  it("exits 0 for warnings only and reports them in text and JSON", async () => {
    const text = await runCliProcess([], WARN)
    expect(text.exitCode).toBe(0)
    expect(text.stderr).toBe("")
    expect(text.stdout).toContain("src/Key.tsx:4:14 warning keyProp")
    expect(text.stdout).toContain("  hint: ")

    const jsonRun = await runCliProcess(["--json"], WARN)
    expect(jsonRun.exitCode).toBe(0)
    const json = JSON.parse(jsonRun.stdout) as JsonResult
    expect(json.files).toBe(1)
    expect(json.errorCount).toBe(0)
    expect(json.warningCount).toBe(1)
  })

  it("supports positional paths relative to --root, --root=dir and absolute roots", async () => {
    const relativeRoot = await runCliProcess(
      ["--root", "project", "--json", "src/App.tsx"],
      FIXTURES,
    )
    expect(relativeRoot.exitCode).toBe(0)
    const relativeJson = JSON.parse(relativeRoot.stdout) as JsonResult
    expect(relativeJson.files).toBe(1)
    expect(relativeJson.warningCount).toBe(2)
    expect(relativeJson.errorCount).toBe(0)
    expect(relativeJson.diagnostics[0]?.file).toBe("src/App.tsx")

    const equalsRoot = await runCliProcess([`--root=${CLEAN}`], PROJECT)
    expect(equalsRoot.exitCode).toBe(0)
    expect(equalsRoot.stdout).toBe("")
  })

  it("passes --all through to checkProject", async () => {
    const result = await runCliProcess(["--all", "--json"], PROJECT)
    expect(result.exitCode).toBe(1)
    const json = JSON.parse(result.stdout) as JsonResult
    expect(json.files).toBe(8)
    expect(json.errorCount).toBe(3)
  })

  it("exits 2 for bad arguments, missing roots and missing paths", async () => {
    const missingRoot = await runCliProcess(["--root", resolve(FIXTURES, "missing")], PROJECT)
    expect(missingRoot.exitCode).toBe(2)
    expect(missingRoot.stdout).toBe("")
    expect(missingRoot.stderr).toContain("kiko-check:")

    const missingPath = await runCliProcess(["src/missing.tsx"], PROJECT)
    expect(missingPath.exitCode).toBe(2)
    expect(missingPath.stderr).toContain("检查路径不存在")

    const missingValue = await runCliProcess(["--root"], PROJECT)
    expect(missingValue.exitCode).toBe(2)
    expect(missingValue.stderr).toContain("--root")

    const unknown = await runCliProcess(["--bogus"], PROJECT)
    expect(unknown.exitCode).toBe(2)
    expect(unknown.stderr).toContain("未知选项")
  })

  it("prints usage for --help and exits 0", async () => {
    const result = await runCliProcess(["--help"], PROJECT)
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("用法: kiko-check")
    expect(result.stderr).toBe("")
  })
})
