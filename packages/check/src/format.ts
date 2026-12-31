import type { CheckResult } from "./types"

/**
 * 人类可读文本：每条诊断输出 `file:line:column severity code message`，
 * 下一行缩进 `hint: ...`；无诊断时返回空字符串。
 */
export function formatDiagnostics(result: CheckResult): string {
  const lines: string[] = []
  for (const diagnostic of result.diagnostics) {
    lines.push(
      `${diagnostic.file}:${diagnostic.line}:${diagnostic.column} ${diagnostic.severity} ${diagnostic.code} ${diagnostic.message}`,
    )
    if (diagnostic.hint) lines.push(`  hint: ${diagnostic.hint}`)
  }
  return lines.join("\n")
}
