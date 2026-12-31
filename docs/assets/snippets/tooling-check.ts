import { checkProject, formatDiagnostics, runCli } from "@kikojs/check"
import type { CheckResult } from "@kikojs/check"

export async function checkKikoProject(root: string): Promise<{ result: CheckResult; text: string }> {
  const result = await checkProject(root, { all: false })
  return { result, text: formatDiagnostics(result) }
}

/** 与 `kiko-check src --json` 等价；返回值即进程退出码（0 干净 / 1 有 error / 2 用法错误）。 */
export async function runCheckCli(cwd: string): Promise<number> {
  return await runCli(["src", "--json"], { cwd })
}
