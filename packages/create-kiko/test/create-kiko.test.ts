import { afterAll, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import {
  DEFAULT_DIR,
  DEFAULT_TEMPLATE,
  ScaffoldError,
  TEMPLATES,
  packageNameFor,
  resolveTemplatesDir,
  runCli,
  scaffoldProject,
} from "../src/index"

const tempDirs: string[] = []

async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(import.meta.dir, ".tmp-create-"))
  tempDirs.push(dir)
  return dir
}

afterAll(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true })
})

interface CliResult {
  code: number
  stdout: string
  stderr: string
}

async function runCreateCli(argv: string[], cwd: string): Promise<CliResult> {
  let stdout = ""
  let stderr = ""
  const code = await runCli(argv, {
    cwd,
    stdout: text => {
      stdout += text
    },
    stderr: text => {
      stderr += text
    },
  })
  return { code, stdout, stderr }
}

const CLI_ENTRY = resolve(import.meta.dir, "..", "..", "cli", "src", "cli.ts")
const PACKAGES_DIR = resolve(import.meta.dir, "..", "..")

async function runKikoCli(args: string[], cwd: string): Promise<CliResult> {
  const proc = Bun.spawn([process.execPath, CLI_ENTRY, ...args], {
    cwd,
    env: { ...process.env },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout as ReadableStream<Uint8Array>).text(),
    new Response(proc.stderr as ReadableStream<Uint8Array>).text(),
    proc.exited,
  ])
  return { code, stdout, stderr }
}

/** Link the workspace packages into a generated project so it can resolve imports. */
async function linkWorkspaceDeps(projectDir: string): Promise<void> {
  const scopeDir = join(projectDir, "node_modules", "@kikojs")
  await mkdir(scopeDir, { recursive: true })
  for (const name of ["app", "cli", "dom", "router", "signal"]) {
    await symlink(join(PACKAGES_DIR, name), join(scopeDir, name), "dir")
  }
}

describe("create-kiko scaffolding", () => {
  test("templates are bundled and discoverable", async () => {
    const templatesRoot = resolveTemplatesDir()
    expect(existsSync(templatesRoot)).toBe(true)
    expect(TEMPLATES).toEqual(["ssr", "spa"])
    expect(DEFAULT_TEMPLATE).toBe("ssr")
    expect(DEFAULT_DIR).toBe("kiko-app")
    for (const template of TEMPLATES) {
      expect(existsSync(join(templatesRoot, template, "src", "app.tsx"))).toBe(true)
      expect(existsSync(join(templatesRoot, template, "src", "client.tsx"))).toBe(true)
      expect(existsSync(join(templatesRoot, template, "package.json"))).toBe(true)
    }
  })

  test("scaffolds the default ssr template with loader/action/render/document", async () => {
    const cwd = await tempRoot()
    const result = await scaffoldProject({ dir: "my-notes", cwd })
    expect(result.template).toBe("ssr")
    expect(result.relativeDir).toBe("my-notes")
    expect(result.files).toContain(".gitignore")
    expect(result.files).toContain("package.json")
    expect(result.files).toContain("tsconfig.json")
    expect(result.files).toContain("src/app.tsx")
    expect(result.files).toContain("src/client.tsx")
    expect(result.files).toContain("src/style.css")
    expect(result.files).toContain("src/style.d.ts")
    expect(result.files).toContain("README.md")
    expect(result.files).not.toContain("_gitignore")

    const root = join(cwd, "my-notes")
    const entries = (await readdir(root)).sort()
    expect(entries).toContain(".gitignore")
    expect(entries).not.toContain("_gitignore")
    expect(entries).toContain("src")

    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
      name: string
      private: boolean
      type: string
      scripts: Record<string, string>
      dependencies: Record<string, string>
    }
    expect(pkg.name).toBe("my-notes")
    expect(pkg.private).toBe(true)
    expect(pkg.type).toBe("module")
    for (const script of ["dev", "build", "start", "generate"]) {
      expect(typeof pkg.scripts[script]).toBe("string")
    }
    for (const dep of [
      "@kikojs/app",
      "@kikojs/cli",
      "@kikojs/dom",
      "@kikojs/router",
      "@kikojs/signal",
    ]) {
      expect(pkg.dependencies[dep]).toBeString()
      expect(pkg.dependencies[dep]).not.toContain("workspace:")
    }

    const tsconfig = JSON.parse(await readFile(join(root, "tsconfig.json"), "utf8")) as {
      compilerOptions: Record<string, unknown>
    }
    expect(tsconfig.compilerOptions.jsx).toBe("react-jsx")
    expect(tsconfig.compilerOptions.jsxImportSource).toBe("@kikojs/dom")
    expect(tsconfig.compilerOptions.strict).toBe(true)

    const app = await readFile(join(root, "src", "app.tsx"), "utf8")
    expect(app).toContain("export const routes")
    expect(app).toContain("loader:")
    expect(app).toContain("action:")
    expect(app).toContain("export function render(")
    expect(app).toContain("export function document(")
    expect(app).toContain("useLoaderData")
    expect(app).toContain("useActionData")
    expect(app).toContain("useSubmit")
    expect(app).toContain("redirect(")
    expect(app).toContain("notFound(")
    expect(app).toContain("export const title")

    const client = await readFile(join(root, "src", "client.tsx"), "utf8")
    expect(client).toContain("hydrate(")
    expect(client).toContain("createRouter(")
    expect(client).toContain('import { render, routes } from "./app"')
    expect(client).toContain("onMismatch")

    const gitignore = await readFile(join(root, ".gitignore"), "utf8")
    for (const line of ["node_modules", "dist", ".kiko"]) expect(gitignore).toContain(line)

    const readme = await readFile(join(root, "README.md"), "utf8")
    expect(readme).toContain("bun run dev")
    expect(readme).toContain("src/app.tsx")
    expect(readme).toContain("loader")
  })

  test("scaffolds the spa template without loaders/actions", async () => {
    const cwd = await tempRoot()
    const result = await scaffoldProject({ dir: "spa-app", template: "spa", cwd })
    expect(result.template).toBe("spa")
    const app = await readFile(join(cwd, "spa-app", "src", "app.tsx"), "utf8")
    expect(app).toContain("createSignal")
    expect(app).toContain("export const routes")
    expect(app).toContain("export function render(")
    expect(app).toContain("export function document(")
    expect(app).not.toContain("loader:")
    expect(app).not.toContain("action:")
    const pkg = JSON.parse(await readFile(join(cwd, "spa-app", "package.json"), "utf8")) as {
      name: string
    }
    expect(pkg.name).toBe("spa-app")
  })

  test("refuses non-empty directories unless --force, then preserves unrelated files", async () => {
    const cwd = await tempRoot()
    const target = join(cwd, "existing")
    await mkdir(target, { recursive: true })
    await writeFile(join(target, "keep.txt"), "keep me")
    await writeFile(join(target, "README.md"), "old readme")

    let caught: unknown
    try {
      await scaffoldProject({ dir: "existing", cwd })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ScaffoldError)
    expect((caught as ScaffoldError).code).toBe("TARGET_NOT_EMPTY")
    expect(await readFile(join(target, "keep.txt"), "utf8")).toBe("keep me")
    expect(await readFile(join(target, "README.md"), "utf8")).toBe("old readme")
    expect(existsSync(join(target, "src", "app.tsx"))).toBe(false)

    const cli = await runCreateCli(["existing"], cwd)
    expect(cli.code).toBe(1)
    expect(cli.stderr).toContain("not empty")
    expect(cli.stderr).toContain("--force")
    expect(existsSync(join(target, "src", "app.tsx"))).toBe(false)

    const forced = await runCreateCli(["existing", "--force"], cwd)
    expect(forced.code).toBe(0)
    expect(await readFile(join(target, "keep.txt"), "utf8")).toBe("keep me")
    expect(await readFile(join(target, "README.md"), "utf8")).toContain("create-kiko")
    expect(existsSync(join(target, "src", "app.tsx"))).toBe(true)
  })

  test("errors clearly for invalid targets and templates", async () => {
    const cwd = await tempRoot()
    const fileTarget = join(cwd, "a-file")
    await writeFile(fileTarget, "not a directory")
    await expect(scaffoldProject({ dir: "a-file", cwd })).rejects.toMatchObject({
      code: "NOT_A_DIRECTORY",
    })

    const invalid = await runCreateCli(["x", "--template", "react"], cwd)
    expect(invalid.code).toBe(2)
    expect(invalid.stderr).toContain('unknown template "react"')
    expect(invalid.stderr).toContain("ssr, spa")

    const unknownOption = await runCreateCli(["--bogus"], cwd)
    expect(unknownOption.code).toBe(2)
    expect(unknownOption.stderr).toContain('unknown option "--bogus"')

    const missingValue = await runCreateCli(["--template"], cwd)
    expect(missingValue.code).toBe(2)
    expect(missingValue.stderr).toContain("requires a value")
  })

  test("CLI defaults: creates kiko-app, prints next steps, --help/--version work", async () => {
    const cwd = await tempRoot()
    const created = await runCreateCli([], cwd)
    expect(created.code).toBe(0)
    expect(existsSync(join(cwd, "kiko-app", "package.json"))).toBe(true)
    expect(created.stdout).toContain("Created kiko app in kiko-app (template: ssr)")
    expect(created.stdout).toContain("cd kiko-app")
    expect(created.stdout).toContain("bun install")
    expect(created.stdout).toContain("bun run dev")

    const inPlace = await runCreateCli([".", "--template", "spa"], cwd)
    expect(inPlace.code).toBe(1)
    expect(inPlace.stderr).toContain("not empty")

    const help = await runCreateCli(["--help"], cwd)
    expect(help.code).toBe(0)
    expect(help.stdout).toContain("Usage: create-kiko [dir]")
    expect(help.stdout).toContain("--template")
    expect(help.stdout).toContain("--force")

    const version = await runCreateCli(["--version"], cwd)
    expect(version.code).toBe(0)
    expect(version.stdout).toMatch(/^create-kiko \d+\.\d+\.\d+\n$/)

    const pkgName = packageNameFor("/tmp/My App!")
    expect(pkgName).toBe("my-app")
  })

  test("a generated ssr project builds, generates and checks with kiko CLI", async () => {
    const cwd = await tempRoot()
    const scaffold = await runCreateCli(["app"], cwd)
    expect(scaffold.code).toBe(0)
    const projectDir = join(cwd, "app")
    await linkWorkspaceDeps(projectDir)

    const build = await runKikoCli(["build", projectDir], projectDir)
    expect(build.code).toBe(0)
    const manifest = JSON.parse(
      await readFile(join(projectDir, "dist", "client", "manifest.json"), "utf8"),
    ) as { entry: string }
    expect(manifest.entry).toMatch(/^client-[a-z0-9]+\.js$/)
    expect(existsSync(join(projectDir, "dist", "client", manifest.entry))).toBe(true)

    const generate = await runKikoCli(["generate", projectDir], projectDir)
    expect(generate.code).toBe(0)
    expect(generate.stdout).toContain("kiko generate wrote 2 pages")
    const indexHtml = await readFile(join(projectDir, "dist", "static", "index.html"), "utf8")
    expect(indexHtml).toContain("kiko notes")
    expect(indexHtml).toContain("color-scheme: light") // style.css inlined via text import
    expect(indexHtml).toContain(`/${manifest.entry}`)
    expect(indexHtml).toContain("<title>Home · kiko notes</title>")
    const notesHtml = await readFile(
      join(projectDir, "dist", "static", "notes", "index.html"),
      "utf8",
    )
    expect(notesHtml).toContain("Signals, not a virtual DOM")
    expect(notesHtml).toContain("3 notes")

    const check = await runKikoCli(["check", projectDir], projectDir)
    expect(check.code).toBe(0)
    expect(check.stderr).toBe("")
  }, 60_000)
})
