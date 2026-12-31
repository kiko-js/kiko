import { describe, expect, test } from "bun:test"
import { helpText, parseCli } from "../src/args"
import { UsageError } from "../src/errors"
import { runCli } from "../src/index"

describe("kiko CLI argument parsing", () => {
  test("no arguments and help forms print help", () => {
    expect(parseCli([])).toEqual({ command: "help" })
    expect(parseCli(["--help"])).toEqual({ command: "help" })
    expect(parseCli(["-h"])).toEqual({ command: "help" })
    expect(parseCli(["help"])).toEqual({ command: "help" })
    expect(parseCli(["dev", "--help"])).toEqual({ command: "help", commandName: "dev" })
    expect(parseCli(["help", "check"])).toEqual({ command: "help", commandName: "check" })
    expect(parseCli(["build", "-h"])).toEqual({ command: "help", commandName: "build" })
  })

  test("version forms", () => {
    expect(parseCli(["--version"])).toEqual({ command: "version" })
    expect(parseCli(["-v"])).toEqual({ command: "version" })
    expect(parseCli(["start", "--version"])).toEqual({ command: "version" })
  })

  test("dev defaults and options", () => {
    expect(parseCli(["dev"])).toEqual({
      command: "dev",
      root: ".",
      port: undefined,
      host: undefined,
      out: undefined,
      reload: true,
    })
    const parsed = parseCli([
      "dev",
      "app",
      "--port",
      "4100",
      "--host",
      "0.0.0.0",
      "--out",
      ".kiko/custom",
      "--no-reload",
    ])
    expect(parsed).toEqual({
      command: "dev",
      root: "app",
      port: 4100,
      host: "0.0.0.0",
      out: ".kiko/custom",
      reload: false,
    })
    expect(parseCli(["dev", "-p", "0", "-o", "out"])).toEqual({
      command: "dev",
      root: ".",
      port: 0,
      host: undefined,
      out: "out",
      reload: true,
    })
    expect(parseCli(["dev", "--port=8080"])).toMatchObject({ command: "dev", port: 8080 })
  })

  test("build/start/generate/preview options", () => {
    expect(parseCli(["build"])).toEqual({ command: "build", root: ".", out: undefined })
    expect(parseCli(["build", "site", "--out", "public/client"])).toEqual({
      command: "build",
      root: "site",
      out: "public/client",
    })
    expect(parseCli(["start", "--port", "3000", "--devtools"])).toEqual({
      command: "start",
      root: ".",
      port: 3000,
      host: undefined,
      devtools: true,
    })
    expect(parseCli(["start", "site", "--host", "127.0.0.1"])).toEqual({
      command: "start",
      root: "site",
      port: undefined,
      host: "127.0.0.1",
      devtools: false,
    })
    expect(parseCli(["generate", "--out", "dist/pages"])).toEqual({
      command: "generate",
      root: ".",
      out: "dist/pages",
    })
    expect(parseCli(["preview", "site", "--port", "0", "--dir", "dist/static"])).toEqual({
      command: "preview",
      root: "site",
      port: 0,
      host: undefined,
      dir: "dist/static",
    })
  })

  test("check parses paths and flags, including -- separator", () => {
    expect(parseCli(["check"])).toEqual({
      command: "check",
      root: ".",
      paths: [],
      json: false,
      all: false,
    })
    expect(
      parseCli(["check", "src", "pages/About.tsx", "--root", "site", "--json", "--all"]),
    ).toEqual({
      command: "check",
      root: "site",
      paths: ["src", "pages/About.tsx"],
      json: true,
      all: true,
    })
    const rootEquals = parseCli(["check", "--root=site", "src"])
    expect(rootEquals.command).toBe("check")
    if (rootEquals.command === "check") expect(rootEquals.root).toBe("site")
    const separated = parseCli(["check", "--", "--json", "src"])
    expect(separated.command).toBe("check")
    if (separated.command === "check") expect(separated.paths).toEqual(["--json", "src"])
  })

  test("usage errors are typed and descriptive", () => {
    const cases: Array<[string[], string]> = [
      [["nope"], 'unknown command "nope"'],
      [["dev", "--bogus"], 'unknown option "--bogus"'],
      [["dev", "-z"], 'unknown option "-z"'],
      [["dev", "--port"], 'option "--port" requires a value'],
      [["dev", "--port", "abc"], 'invalid value for "--port"'],
      [["dev", "--port", "70000"], 'invalid value for "--port"'],
      [["dev", "a", "b"], 'unexpected argument "b"'],
      [["build", "--out"], 'option "--out" requires a value'],
      [["--bogus"], 'unknown option "--bogus"'],
    ]
    for (const [argv, message] of cases) {
      let caught: unknown
      try {
        parseCli(argv)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(UsageError)
      expect((caught as Error).message).toContain(message)
    }
  })

  test("help text covers every command and key flags", () => {
    const main = helpText()
    for (const command of ["dev", "build", "start", "generate", "preview", "check"]) {
      expect(main).toContain(command)
    }
    expect(main).toContain("src/app.tsx")
    expect(helpText("dev")).toContain("--port")
    expect(helpText("dev")).toContain("/__kiko/hmr")
    expect(helpText("build")).toContain("manifest.json")
    expect(helpText("start")).toContain("KIKO_DEVTOOLS")
    expect(helpText("generate")).toContain("dist/static")
    expect(helpText("preview")).toContain("--dir")
    expect(helpText("check")).toContain("--json")
  })

  test("runCli prints help/version and returns usage exit codes", async () => {
    const capture = async (argv: string[]) => {
      let stdout = ""
      let stderr = ""
      const code = await runCli(argv, {
        cwd: process.cwd(),
        env: {},
        stdout: text => {
          stdout += text
        },
        stderr: text => {
          stderr += text
        },
      })
      return { code, stdout, stderr }
    }
    const help = await capture(["--help"])
    expect(help.code).toBe(0)
    expect(help.stdout).toContain("Usage:")
    expect(help.stderr).toBe("")

    const version = await capture(["--version"])
    expect(version.code).toBe(0)
    expect(version.stdout).toMatch(/^kiko \d+\.\d+\.\d+\n$/)

    const bad = await capture(["nope"])
    expect(bad.code).toBe(2)
    expect(bad.stderr).toContain('kiko: unknown command "nope"')
    expect(bad.stderr).toContain('Run "kiko --help"')
  })
})
