/** 静态检查诊断的唯一结构；CLI 的 --json 输出与 --json 之外的文本输出共用。 */
export type CheckSeverity = "error" | "warning"

export interface CheckDiagnostic {
  /** 规则代号，如 useReactHook / signalGetInJsx / showForGetter。 */
  code: string
  severity: CheckSeverity
  /** 诊断所在文件；checkProject 输出相对 root 的 posix 路径，checkSource 原样保留入参。 */
  file: string
  /** 1-based 行号。 */
  line: number
  /** 1-based 列号（按 UTF-16 code unit 计，与编辑器/LSP 默认列口径一致）。 */
  column: number
  message: string
  hint: string
}

export interface CheckResult {
  diagnostics: CheckDiagnostic[]
  /** 实际被检查的文件数（kiko 文件过滤后；传 all 时为全部发现到的源文件数）。 */
  files: number
  errorCount: number
  warningCount: number
}

export interface CheckOptions {
  /**
   * 显式指定要检查的文件或目录（相对 root 解析，绝对路径原样）。
   * 传入后不再自动发现；空数组表示不检查任何文件。
   */
  files?: string[]
  /** true 时跳过 kiko 文件过滤，检查发现到的所有 .ts/.tsx/.js/.jsx 文件。 */
  all?: boolean
}
