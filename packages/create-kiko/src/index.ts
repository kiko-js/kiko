import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const TEMPLATES = ["ssr", "spa"] as const
export type TemplateName = (typeof TEMPLATES)[number]
export const DEFAULT_TEMPLATE: TemplateName = "ssr"
export const DEFAULT_DIR = "kiko-app"

export type ScaffoldErrorCode =
  | "INVALID_TEMPLATE"
  | "TEMPLATE_MISSING"
  | "TARGET_NOT_EMPTY"
  | "NOT_A_DIRECTORY"
  | "WRITE_FAILED"

export class ScaffoldError extends Error {
  readonly code: ScaffoldErrorCode
  constructor(code: ScaffoldErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = "ScaffoldError"
    this.code = code
  }
}

export function isTemplateName(value: string): value is TemplateName {
  return (TEMPLATES as readonly string[]).includes(value)
}

/**
 * Absolute path of the bundled templates directory. Works from both the source
 * tree (src/ -> ../templates) and the built package (dist/ -> ../templates).
 */
export function resolveTemplatesDir(): string {
  return fileURLToPath(new URL("../templates", import.meta.url))
}

export interface ScaffoldOptions {
  /** Target directory, relative to `cwd` (or absolute). */
  dir: string
  /** Template name: "ssr" (fullstack, default) or "spa" (client-state only). */
  template?: string
  /** Overwrite template files when the target directory already has content. */
  force?: boolean
  /** Directory used to resolve a relative `dir` (default process.cwd()). */
  cwd?: string
}

export interface ScaffoldResult {
  /** Absolute target directory. */
  dir: string
  /** Target directory as given/relative to cwd (for printing). */
  relativeDir: string
  template: TemplateName
  /** Relative paths written inside the target directory. */
  files: string[]
}

interface TemplateEntry {
  /** Path relative to the template directory (POSIX separators). */
  relative: string
  /** Path to write inside the target directory (maps _gitignore -> .gitignore). */
  target: string
}

function mapTemplateName(relativePath: string): string {
  if (relativePath === "_gitignore") return ".gitignore"
  if (relativePath.endsWith("/_gitignore")) {
    return relativePath.slice(0, -"_gitignore".length) + ".gitignore"
  }
  return relativePath
}

async function listTemplateFiles(root: string, prefix = ""): Promise<TemplateEntry[]> {
  const entries = await readdir(join(root, prefix), { withFileTypes: true })
  const files: TemplateEntry[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === ".gitkeep" || entry.name === ".DS_Store") continue
    const relativePath = prefix === "" ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) {
      files.push(...(await listTemplateFiles(root, relativePath)))
    } else if (entry.isFile()) {
      files.push({ relative: relativePath, target: mapTemplateName(relativePath) })
    }
  }
  return files
}

/** Derive a safe npm package name from the scaffold directory basename. */
export function packageNameFor(dir: string): string {
  const name = basename(dir)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+/, "")
    .replace(/[-._]+$/, "")
  return name === "" ? DEFAULT_DIR : name
}

/**
 * Copy a template into `options.dir`. Refuses to write into a non-empty
 * directory unless `force` is set; with `force` only template files are
 * overwritten, unrelated files are left alone.
 */
export async function scaffoldProject(options: ScaffoldOptions): Promise<ScaffoldResult> {
  const cwd = options.cwd ?? process.cwd()
  const templateInput = options.template ?? DEFAULT_TEMPLATE
  if (!isTemplateName(templateInput)) {
    throw new ScaffoldError(
      "INVALID_TEMPLATE",
      `unknown template "${templateInput}" (available: ${TEMPLATES.join(", ")})`,
    )
  }
  const targetDir = resolve(cwd, options.dir)
  const templatesRoot = resolveTemplatesDir()
  const templateDir = join(templatesRoot, templateInput)
  let templateStat
  try {
    templateStat = await stat(templateDir)
  } catch {
    throw new ScaffoldError(
      "TEMPLATE_MISSING",
      `template directory not found: ${templateDir} (reinstall create-kiko or run its build)`,
    )
  }
  if (!templateStat.isDirectory()) {
    throw new ScaffoldError("TEMPLATE_MISSING", `template path is not a directory: ${templateDir}`)
  }

  const existing = await stat(targetDir).catch(() => null)
  if (existing) {
    if (!existing.isDirectory()) {
      throw new ScaffoldError(
        "NOT_A_DIRECTORY",
        `target exists and is not a directory: ${targetDir}`,
      )
    }
    const entries = await readdir(targetDir)
    if (entries.length > 0 && !options.force) {
      throw new ScaffoldError(
        "TARGET_NOT_EMPTY",
        `target directory is not empty: ${targetDir}\nUse --force to overwrite template files, or choose a new/empty directory.`,
      )
    }
  }
  await mkdir(targetDir, { recursive: true })

  const entries = await listTemplateFiles(templateDir)
  const written: string[] = []
  try {
    for (const entry of entries) {
      const sourceFile = join(templateDir, entry.relative)
      const targetFile = join(targetDir, entry.target)
      const data = await readFile(sourceFile)
      await mkdir(dirname(targetFile), { recursive: true })
      await writeFile(targetFile, data)
      written.push(entry.target)
    }
    // Set the generated package.json name from the target directory.
    if (written.includes("package.json")) {
      const pkgPath = join(targetDir, "package.json")
      const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as Record<string, unknown>
      pkg.name = packageNameFor(targetDir)
      await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n")
    }
  } catch (error) {
    throw new ScaffoldError(
      "WRITE_FAILED",
      `failed to write template files: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }

  const relativeDir = relative(cwd, targetDir) || "."
  return { dir: targetDir, relativeDir, template: templateInput, files: written }
}

export interface CreateKikoIo {
  cwd?: string
  stdout?: (text: string) => void
  stderr?: (text: string) => void
}

const USAGE = `Usage: create-kiko [dir] [options]

Scaffold a new kiko app. Defaults to directory "kiko-app" and the fullstack
"ssr" template (routes + loader + action + hydration + document).

Options:
  -t, --template <name>  template: ssr (default) | spa
  -f, --force            write into a non-empty directory (overwrites template files only)
  -h, --help             show this help
  -v, --version          print the create-kiko version`

async function readVersion(): Promise<string> {
  try {
    const pkg = (await Bun.file(new URL("../package.json", import.meta.url)).json()) as {
      version?: unknown
    }
    return typeof pkg.version === "string" ? pkg.version : "0.0.0"
  } catch {
    return "0.0.0"
  }
}

function quoteForShell(value: string): string {
  return /\s/.test(value) ? JSON.stringify(value) : value
}

/**
 * Run the create-kiko CLI programmatically. Returns the exit code (0 success,
 * 1 scaffold error, 2 usage error); never calls process.exit.
 */
export async function runCli(argv: readonly string[], io: CreateKikoIo = {}): Promise<number> {
  const cwd = io.cwd ?? process.cwd()
  const stdout = io.stdout ?? ((text: string) => process.stdout.write(text))
  const stderr = io.stderr ?? ((text: string) => process.stderr.write(text))
  const args = [...argv]

  let dir: string | undefined
  let template: string = DEFAULT_TEMPLATE
  let force = false

  const fail = (message: string, code = 2): number => {
    stderr(`create-kiko: ${message}\n`)
    return code
  }

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === "-h" || arg === "--help") {
      stdout(USAGE + "\n")
      return 0
    }
    if (arg === "-v" || arg === "--version") {
      stdout(`create-kiko ${await readVersion()}\n`)
      return 0
    }
    if (arg === "-f" || arg === "--force") {
      force = true
      continue
    }
    if (arg === "-t" || arg === "--template") {
      const next = args[i + 1]
      if (next === undefined || next.startsWith("-"))
        return fail(`option "${arg}" requires a value`)
      template = next
      i++
      continue
    }
    if (arg.startsWith("--template=")) {
      template = arg.slice("--template=".length)
      if (template === "") return fail('option "--template" requires a value')
      continue
    }
    if (arg === "--") {
      for (const rest of args.slice(i + 1)) {
        if (dir !== undefined) return fail(`unexpected argument "${rest}"`)
        dir = rest
      }
      break
    }
    if (arg.startsWith("-") && arg !== "-") {
      return fail(`unknown option "${arg}"\nRun "create-kiko --help" for usage.`)
    }
    if (dir !== undefined)
      return fail(`unexpected argument "${arg}"\nRun "create-kiko --help" for usage.`)
    dir = arg
  }

  if (!isTemplateName(template)) {
    return fail(`unknown template "${template}" (available: ${TEMPLATES.join(", ")})`)
  }
  const targetDir = dir ?? DEFAULT_DIR
  let result: ScaffoldResult
  try {
    result = await scaffoldProject({ dir: targetDir, template, force, cwd })
  } catch (error) {
    if (error instanceof ScaffoldError) {
      stderr(`create-kiko: ${error.message}\n`)
      return error.code === "TARGET_NOT_EMPTY" || error.code === "NOT_A_DIRECTORY" ? 1 : 2
    }
    stderr(
      `create-kiko: unexpected error: ${error instanceof Error ? error.message : String(error)}\n`,
    )
    return 1
  }

  const displayDir = result.relativeDir
  const lines = [
    `Created kiko app in ${displayDir} (template: ${result.template})`,
    "",
    "Next steps:",
  ]
  if (displayDir !== ".") lines.push(`  cd ${quoteForShell(displayDir)}`)
  lines.push("  bun install", "  bun run dev")
  stdout(lines.join("\n") + "\n")
  return 0
}
