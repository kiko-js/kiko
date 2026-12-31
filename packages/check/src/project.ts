import { promises as fs } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"
import { isKikoSource } from "./ast"
import { checkSource } from "./rules"
import type { CheckDiagnostic, CheckOptions, CheckResult } from "./types"

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx"])

/** 自动发现时优先扫描的项目目录；都不存在时回退为扫描 root 本身（扁平项目）。 */
const DEFAULT_SCAN_DIRS = ["src", "app", "examples", "pages", "components"]

const IGNORED_DIRS = new Set([
  "node_modules",
  "dist",
  ".kiko",
  ".git",
  ".next",
  "coverage",
  "build",
])

function hasSourceExtension(filePath: string): boolean {
  const dot = filePath.lastIndexOf(".")
  if (dot < 0) return false
  return SOURCE_EXTENSIONS.has(filePath.slice(dot))
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isDirectory()
  } catch {
    return false
  }
}

async function collectDirectory(directory: string, out: string[]): Promise<void> {
  let entries
  try {
    entries = await fs.readdir(directory, { withFileTypes: true })
  } catch (error) {
    throw new Error(`无法读取目录: ${directory}`, { cause: error })
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const full = resolve(directory, entry.name)
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue
      await collectDirectory(full, out)
    } else if (entry.isFile() && hasSourceExtension(entry.name)) {
      out.push(full)
    }
  }
}

function displayPath(root: string, file: string): string {
  const rel = relative(root, file)
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return file
  return rel.split(sep).join("/")
}

function compareDiagnostics(a: CheckDiagnostic, b: CheckDiagnostic): number {
  return (
    a.file.localeCompare(b.file) ||
    a.line - b.line ||
    a.column - b.column ||
    a.code.localeCompare(b.code) ||
    a.message.localeCompare(b.message)
  )
}

/**
 * 检查一个项目目录。
 *
 * - 不传 `opts.files`：自动发现 root 下 `src` / `app` / `examples` / `pages` /
 *   `components`（均不存在时扫描 root 本身）里的 .ts/.tsx/.js/.jsx，忽略
 *   node_modules、dist、.kiko、.git 等目录；默认只检查 kiko 文件（含
 *   `@jsxImportSource @kikojs/dom` pragma 或 import @kikojs/dom / @kikojs/router）。
 * - 传 `opts.files`：只检查显式给出的文件/目录（相对 root 解析，目录递归发现）。
 * - root 或显式路径不存在时抛错（CLI 捕获后以退出码 2 结束）。
 */
export async function checkProject(root: string, opts: CheckOptions = {}): Promise<CheckResult> {
  const absRoot = resolve(root)
  if (!(await isDirectory(absRoot))) {
    throw new Error(`项目根目录不存在或不是目录: ${absRoot}`)
  }

  const discovered: string[] = []
  if (opts.files !== undefined) {
    for (const entry of opts.files) {
      const absEntry = resolve(absRoot, entry)
      let stats
      try {
        stats = await fs.stat(absEntry)
      } catch {
        throw new Error(`检查路径不存在: ${entry}`)
      }
      if (stats.isDirectory()) await collectDirectory(absEntry, discovered)
      else if (stats.isFile() && hasSourceExtension(absEntry)) discovered.push(absEntry)
    }
  } else {
    let foundDefaultDir = false
    for (const name of DEFAULT_SCAN_DIRS) {
      const dir = resolve(absRoot, name)
      if (!(await isDirectory(dir))) continue
      foundDefaultDir = true
      await collectDirectory(dir, discovered)
    }
    if (!foundDefaultDir) await collectDirectory(absRoot, discovered)
  }

  const files = [...new Set(discovered)].sort((a, b) => a.localeCompare(b))
  const all = opts.all === true
  const diagnostics: CheckDiagnostic[] = []
  let checked = 0
  for (const absFile of files) {
    let source: string
    try {
      source = await fs.readFile(absFile, "utf8")
    } catch (error) {
      throw new Error(`读取文件失败: ${absFile}`, { cause: error })
    }
    if (!all && !isKikoSource(source)) continue
    checked += 1
    diagnostics.push(...checkSource(displayPath(absRoot, absFile), source))
  }

  diagnostics.sort(compareDiagnostics)
  let errorCount = 0
  let warningCount = 0
  for (const diagnostic of diagnostics) {
    if (diagnostic.severity === "error") errorCount += 1
    else warningCount += 1
  }
  return { diagnostics, files: checked, errorCount, warningCount }
}
