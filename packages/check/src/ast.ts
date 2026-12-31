/**
 * oxc-parser 的 AST 辅助工具：轻量节点视图、带祖先栈的遍历、表达式去括号、
 * 源位置换算。这里刻意不依赖 oxc 的联合类型（AST 由运行时结构收窄），
 * 让规则代码在 strict TS 下保持可读，也不把 oxc 类型泄漏到公开 API。
 */

export interface AstNode {
  type: string
  start: number
  end: number
  [key: string]: unknown
}

const SKIP_KEYS = new Set(["type", "start", "end", "span", "loc", "range", "parent"])

export function isAstNode(value: unknown): value is AstNode {
  if (typeof value !== "object" || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record["type"] === "string" && typeof record["start"] === "number"
}

export function fieldString(node: AstNode | null, key: string): string | null {
  if (!node) return null
  const value = node[key]
  return typeof value === "string" ? value : null
}

export function fieldNode(node: AstNode | null, key: string): AstNode | null {
  if (!node) return null
  const value = node[key]
  return isAstNode(value) ? value : null
}

export function fieldNodes(node: AstNode | null, key: string): AstNode[] {
  if (!node) return []
  const value = node[key]
  if (!Array.isArray(value)) return []
  return value.filter(isAstNode)
}

export type AstVisitor = (node: AstNode, ancestors: readonly AstNode[]) => void

/**
 * 深度优先遍历整个 AST，ancestors 是 root..parent 的栈（readonly，勿在回调里保留）。
 * 不跟随 `parent` 等非 AST 字段；只进入带 string type 且 start 为数字的对象节点。
 */
export function walkAst(root: AstNode, visit: AstVisitor): void {
  const stack: AstNode[] = []
  const step = (node: AstNode): void => {
    visit(node, stack)
    stack.push(node)
    for (const key of Object.keys(node)) {
      if (SKIP_KEYS.has(key)) continue
      const value = node[key]
      if (Array.isArray(value)) {
        for (const item of value) if (isAstNode(item)) step(item)
      } else if (isAstNode(value)) {
        step(value)
      }
    }
    stack.pop()
  }
  step(root)
}

const TRANSPARENT_WRAPPERS = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
  "ChainExpression",
])

export function isTransparentWrapper(node: AstNode): boolean {
  return TRANSPARENT_WRAPPERS.has(node.type)
}

/** 剥掉括号 / TS 断言 / 非空断言 / 可选链包装，返回内部表达式。 */
export function unwrapExpression(value: unknown): AstNode | null {
  let current = isAstNode(value) ? value : null
  while (current && TRANSPARENT_WRAPPERS.has(current.type)) {
    const inner = current["expression"]
    if (!isAstNode(inner)) return null
    current = inner
  }
  return current
}

const FUNCTION_NODE_TYPES = new Set([
  "ArrowFunctionExpression",
  "FunctionExpression",
  "FunctionDeclaration",
  "TSDeclareFunction",
  "TSEmptyBodyFunctionExpression",
])

export function isFunctionNode(node: AstNode): boolean {
  return FUNCTION_NODE_TYPES.has(node.type)
}

/** 可作为渲染 thunk / getter 的函数值表达式（箭头或函数表达式）。 */
export function isFunctionValue(node: AstNode | null): boolean {
  return (
    node !== null && (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression")
  )
}

/** 取 MemberExpression 的静态属性名；计算属性只认字符串字面量。 */
export function memberPropertyName(node: AstNode): string | null {
  if (node.type !== "MemberExpression") return null
  if (node["computed"] === true) {
    const property = unwrapExpression(node["property"])
    if (property?.type === "Literal" && typeof property["value"] === "string") {
      return property["value"]
    }
    return null
  }
  const property = node["property"]
  if (!isAstNode(property)) return null
  if (property.type === "PrivateIdentifier") return null
  return fieldString(property, "name")
}

export type Locator = (offset: number) => { line: number; column: number }

/** 预扫描行首偏移，把 oxc 的 UTF-16 偏移换算成 1-based 行列。 */
export function createLocator(source: string): Locator {
  const lineStarts: number[] = [0]
  for (let index = 0; index < source.length; index++) {
    const code = source.charCodeAt(index)
    if (code === 10) {
      lineStarts.push(index + 1)
    } else if (code === 13) {
      if (source.charCodeAt(index + 1) === 10) index++
      lineStarts.push(index + 1)
    }
  }
  return (offset: number) => {
    const clamped = Math.max(0, Math.min(offset, source.length))
    let low = 0
    let high = lineStarts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if ((lineStarts[middle] ?? 0) <= clamped) low = middle
      else high = middle - 1
    }
    return { line: low + 1, column: clamped - (lineStarts[low] ?? 0) + 1 }
  }
}

const KIKO_PRAGMA_RE = /@jsxImportSource\s+@kikojs\/dom\b/
const KIKO_MODULE_RE =
  /(?:from\s*|import\s*\(?\s*|require\s*\(\s*)["']@kikojs\/(?:dom|router)(?:\/[^"']*)?["']/

/**
 * 判断文件是否属于 kiko 项目文件：含 `@jsxImportSource @kikojs/dom` pragma，
 * 或 import/require/export from `@kikojs/dom` / `@kikojs/router`（含子路径）。
 */
export function isKikoSource(source: string): boolean {
  return KIKO_PRAGMA_RE.test(source) || KIKO_MODULE_RE.test(source)
}
