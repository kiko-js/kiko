import { resolve } from "node:path"
import { formatDiagnostics } from "./format"
import { checkProject } from "./project"

export interface CliIo {
  /** 标准输出回调；默认写 process.stdout。 */
  stdout?: (text: string) => void
  /** 标准错误回调；默认写 process.stderr。 */
  stderr?: (text: string) => void
  /** 解析相对 --root / 默认 root 时使用的当前目录；默认 process.cwd()。 */
  cwd?: string
}

const USAGE = [
  "用法: kiko-check [paths...] [--root <dir>] [--json] [--all]",
  "",
  "  paths          要检查的文件或目录（相对 --root 解析）；留空时检查默认发现结果",
  "  --root <dir>   项目根目录（默认当前目录）",
  "  --json         输出 CheckResult JSON（机器可读）",
  "  --all          不按 kiko 文件过滤，检查所有 .ts/.tsx/.js/.jsx",
  "  -h, --help     显示本帮助",
  "",
  "退出码: 0=无 error（可含 warning）；1=存在 error；2=参数或路径错误",
].join("\n")

interface ParsedArgs {
  paths: string[]
  root: string | null
  json: boolean
  all: boolean
  help: boolean
  error: string | null
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const result: ParsedArgs = {
    paths: [],
    root: null,
    json: false,
    all: false,
    help: false,
    error: null,
  }
  let positionalOnly = false
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    if (argument === undefined) continue
    if (positionalOnly) {
      result.paths.push(argument)
      continue
    }
    if (argument === "--") {
      positionalOnly = true
      continue
    }
    if (argument === "--json") {
      result.json = true
      continue
    }
    if (argument === "--all") {
      result.all = true
      continue
    }
    if (argument === "--help" || argument === "-h") {
      result.help = true
      continue
    }
    if (argument === "--root") {
      const next = argv[index + 1]
      if (next === undefined || next.startsWith("-")) {
        result.error = "--root 需要一个目录参数"
        return result
      }
      result.root = next
      index += 1
      continue
    }
    if (argument.startsWith("--root=")) {
      const value = argument.slice("--root=".length)
      if (value === "") {
        result.error = "--root 需要一个目录参数"
        return result
      }
      result.root = value
      continue
    }
    if (argument.startsWith("-") && argument !== "-") {
      result.error = `未知选项: ${argument}`
      return result
    }
    result.paths.push(argument)
  }
  return result
}

/**
 * kiko-check CLI 的可复用入口：解析参数、检查项目、输出结果，返回退出码
 * （不调用 process.exit）。`argv` 不含运行时与脚本名。
 */
export async function runCli(argv: readonly string[], io: CliIo = {}): Promise<number> {
  const writeStdout = io.stdout ?? ((text: string) => process.stdout.write(text))
  const writeStderr = io.stderr ?? ((text: string) => process.stderr.write(text))
  const cwd = io.cwd ?? process.cwd()
  const parsed = parseArgs(argv)
  if (parsed.error !== null) {
    writeStderr(`kiko-check: ${parsed.error}\n${USAGE}\n`)
    return 2
  }
  if (parsed.help) {
    writeStdout(`${USAGE}\n`)
    return 0
  }
  const root = resolve(cwd, parsed.root ?? ".")
  try {
    const result = await checkProject(root, {
      files: parsed.paths.length > 0 ? parsed.paths : undefined,
      all: parsed.all,
    })
    if (parsed.json) {
      writeStdout(`${JSON.stringify(result, null, 2)}\n`)
    } else {
      const text = formatDiagnostics(result)
      if (text !== "") writeStdout(`${text}\n`)
    }
    return result.errorCount > 0 ? 1 : 0
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    writeStderr(`kiko-check: ${message}\n`)
    return 2
  }
}
