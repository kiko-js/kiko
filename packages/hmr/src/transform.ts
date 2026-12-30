import type { BindingIdentifier, Function, Program, VariableDeclaration } from "oxc-parser"
import { loadParseSync } from "./oxc-loader"

/**
 * 通用 HMR 模块改写（与接入方式无关）。基于 oxc-parser 的 AST span 做文本
 * 拼接（不重排格式）：
 *
 * 1. 顶层 PascalCase 组件声明（函数声明 / const 箭头与函数表达式 / 默认导出）
 *    原名改写为 `__kiko_o$<name>`，并在声明之后插入
 *    `const <name> = __kiko_hmr.ref(moduleId, name, __kiko_o$<name>)`；
 *    后续引用在调用期解析到稳定包装，模块重求值后旧包装通过注册表拿到新实现。
 * 2. 注入 `beginModule` / `endModule`（模块级信号身份作用域）与端点客户端登记
 *    （`acceptHmrModule(moduleId, { url, managed })`）。`moduleId` 是不透明
 *    字符串，由接入层规范化，核心不假设它是文件路径。
 * 3. 仅当 `bundler` 指定时注入 bundler 热替换粘合（如 Bun 的
 *    `import.meta.hot.accept`）；没有 bundler HMR 的接入方式（如 Node）
 *    不注入，由端点按模块 URL 重新导入。
 * 4. 无组件的模块只在源码包含 `createSignal` 时注入模块作用域胶水，
 *    不注入 accept——非组件模块不应成为热更新边界，否则更新停止冒泡。
 */

export interface HmrTransformResult {
  code: string
  /** 注册的组件数量（含默认导出）。 */
  components: number
}

export interface HmrTransformOptions {
  /** HMR 运行时模块（注入 `installHmr`）；默认 `@kikojs/dom/hmr`。 */
  runtimeModule?: string
  /**
   * 端点客户端模块（注入 `acceptHmrModule`）；默认 `@kikojs/hmr/client`。
   * 传 `false` 跳过端点登记：只让 bundler 原生 HMR 驱动替换（如 Vite 插件
   * 关闭独立端点时），不注入 `@kikojs/hmr/client` 依赖。
   */
  clientModule?: string | false
  /**
   * bundler 热替换粘合：
   * - `"bun"`：注入 `import.meta.hot.accept` 自接受粘合；
   * - `"vite"`：同 Bun，注入 `import.meta.hot.accept` 自接受粘合（Vite 的
   *   模块重求值后回调新模块导出）；
   * - `false`（默认）：不注入，端点负责驱动模块更新。
   */
  bundler?: "bun" | "vite" | false
  /**
   * 解析失败回调（语法错误等）。改写无法进行时返回 null，但宿主可借此区分
   * 「模块无需改写」与「解析失败」，决定告警或整页 reload。
   */
  onParseError?(filename: string, messages: string[]): void
}

interface Edit {
  start: number
  end: number
  text: string
}

interface Registration {
  /** 注册表里的组件名；默认导出为 "default"。 */
  name: string
  /** 改写后的原实现绑定名。 */
  local: string
  /** 注册行的对外绑定名；匿名默认导出为 null（直接 export default ref(...)）。 */
  binding: string | null
  exported: boolean
  /** 声明结束位置（注册行插入点）。 */
  end: number
  /** 函数声明（可提升）：注册行插到模块头部，保持先引用后声明的提升语义。 */
  hoist: boolean
}

const PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/
const INTERNAL_PREFIX = "__kiko"

interface AstLike {
  type?: string
  expression?: unknown
}

/** Strip any number of parentheses around an exported expression. */
function unwrapParenthesized(node: unknown): AstLike {
  let current = node as AstLike | null | undefined
  while (current?.type === "ParenthesizedExpression" && current.expression) {
    current = current.expression as AstLike
  }
  return current ?? {}
}

/**
 * Where to insert a synthetic name into an anonymous function declaration,
 * e.g. `export default async function* () {}`. The declaration may start with
 * `async`, and generator declarations carry a `*` before the optional name, so
 * inserting at `start + "function".length` would corrupt the syntax. Locate the
 * `function` keyword in the declaration text and skip whitespace plus an
 * optional `*`.
 */
function anonymousFunctionNameInsertPoint(source: string, fn: Function): number | null {
  const end = Math.min(fn.end, source.length)
  const slice = source.slice(fn.start, end)
  const match = /\bfunction\b/.exec(slice)
  if (!match) return null
  const keywordEnd = fn.start + match.index + match[0].length
  // Generator declarations require the name after the `*`; ordinary functions
  // keep the historical insertion point right after the keyword.
  let probe = keywordEnd
  while (probe < end && /\s/.test(source.charAt(probe))) probe++
  if (source.charAt(probe) !== "*") return keywordEnd
  probe++
  while (probe < end && /\s/.test(source.charAt(probe))) probe++
  return probe
}

function isComponentName(name: string): boolean {
  return PASCAL_CASE.test(name) && !name.startsWith(INTERNAL_PREFIX)
}

function isComponentInit(init: unknown): boolean {
  const t = (init as { type?: string } | null | undefined)?.type
  return t === "ArrowFunctionExpression" || t === "FunctionExpression"
}

const JSX_RUNTIME_CALLEES = new Set(["jsx", "jsxs", "jsxDEV", "createElement", "h"])

/**
 * AST 扫描：函数体内是否包含 JSX 元素/片段或 JSX 运行时调用（jsx(...)、
 * createElement(...)）。用于避免把仅同名 PascalCase 的辅助函数（如
 * `ParseURL`）误当成组件包装——包装后的组件函数返回惰性占位，普通调用会
 * 在需要字符串/对象的地方失败。
 */
function containsJsx(node: unknown, seen = new WeakSet<object>()): boolean {
  if (node === null || typeof node !== "object") return false
  if (seen.has(node)) return false
  seen.add(node)
  if (Array.isArray(node)) {
    for (const item of node) if (containsJsx(item, seen)) return true
    return false
  }
  const record = node as Record<string, unknown>
  const type = record["type"]
  if (type === "JSXElement" || type === "JSXFragment") return true
  if (type === "CallExpression") {
    const callee = record["callee"] as Record<string, unknown> | undefined
    if (callee?.["type"] === "Identifier" && JSX_RUNTIME_CALLEES.has(String(callee["name"]))) {
      return true
    }
  }
  for (const key of Object.keys(record)) {
    if (key === "parent" || key === "span") continue
    if (containsJsx(record[key], seen)) return true
  }
  return false
}

export function transformForHmr(
  filename: string,
  source: string,
  moduleId: string,
  options: HmrTransformOptions = {},
): HmrTransformResult | null {
  const runtimeModule = options.runtimeModule ?? "@kikojs/dom/hmr"
  const clientModule =
    options.clientModule === undefined ? "@kikojs/hmr/client" : options.clientModule
  const bundler = options.bundler ?? false

  // 依赖缺失必须显式报错（给出安装提示），不能被下面「语法错误返回 null」
  // 的 catch 吞掉——那会让宿主误以为只是模块无需改写。
  const parseSync = loadParseSync()

  let program: Program
  try {
    const parsed = parseSync(filename, source)
    if (parsed.errors.length > 0) {
      options.onParseError?.(
        filename,
        parsed.errors.map(e => {
          const message = (e as { message?: unknown } | null)?.message
          return typeof message === "string" ? message : String(e)
        }),
      )
      return null
    }
    program = parsed.program as Program
  } catch (error) {
    options.onParseError?.(filename, [error instanceof Error ? error.message : String(error)])
    return null
  }

  const edits: Edit[] = []
  const registrations: Registration[] = []

  /**
   * 命名组件：重命名原实现 + 撤除原 export 前缀（export 移到注册行）。
   * `hoist`（函数声明）时注册行放模块头部：函数声明本身被提升，先引用后声明
   * 的代码（`const el = App; function App(){}`）必须仍能解析到 App 绑定，
   * 而 `const App = ref(...)` 插在声明后会造成 TDZ ReferenceError。
   */
  const pushNamed = (
    name: string,
    id: BindingIdentifier,
    declStart: number,
    end: number,
    exported: boolean,
    exportStart: number | null,
    hoist = false,
  ): void => {
    const local = `${INTERNAL_PREFIX}_o$${name}`
    edits.push({ start: id.start, end: id.end, text: local })
    if (exportStart !== null) {
      edits.push({ start: exportStart, end: declStart, text: "" })
    }
    registrations.push({ name, local, binding: name, exported, end, hoist })
  }

  const collectVariable = (
    decl: VariableDeclaration,
    end: number,
    exported: boolean,
    exportStart: number | null,
  ): void => {
    if (decl.declarations.length !== 1) return
    const declarator = decl.declarations[0]
    if (!declarator) return
    const id = declarator.id
    if (id.type !== "Identifier") return
    if (!isComponentName(id.name) || !isComponentInit(declarator.init)) return
    if (!containsJsx(declarator.init)) return
    pushNamed(id.name, id, decl.start, end, exported, exportStart)
  }

  for (const st of program.body) {
    if (st.type === "FunctionDeclaration") {
      if (st.id && isComponentName(st.id.name) && containsJsx(st)) {
        pushNamed(st.id.name, st.id, st.start, st.end, false, null, true)
      }
      continue
    }
    if (st.type === "ExportNamedDeclaration" && st.declaration) {
      const d = st.declaration
      if (d.type === "FunctionDeclaration") {
        if (d.id && isComponentName(d.id.name) && containsJsx(d)) {
          pushNamed(d.id.name, d.id, d.start, st.end, true, st.start, true)
        }
      } else if (d.type === "VariableDeclaration") {
        collectVariable(d, st.end, true, st.start)
      }
      continue
    }
    if (st.type === "ExportDefaultDeclaration") {
      const d = st.declaration
      if (d.type === "FunctionDeclaration" || d.type === "FunctionExpression") {
        const fn = d as Function
        if (!containsJsx(fn)) continue
        if (fn.id && isComponentName(fn.id.name)) {
          // export default function App() {} — 保留本地名 + default 注册
          const local = `${INTERNAL_PREFIX}_o$${fn.id.name}`
          edits.push({ start: fn.id.start, end: fn.id.end, text: local })
          edits.push({ start: st.start, end: d.start, text: "" })
          registrations.push({
            name: "default",
            local,
            binding: fn.id.name,
            exported: false,
            end: st.end,
            hoist: d.type === "FunctionDeclaration",
          })
        } else if (!fn.id) {
          // 匿名 `export default [async] function[*] () {}`：合成局部名后改写为具名
          // 声明再注册。名字必须插在 `function` 关键字（以及 generator 的 `*`）之后，
          // 不能假设 `d.start` 指向 `function`：`async` 前置关键字会让它指向 `async`，
          // generator 则要求名字在 `*` 之后，否则生成非法语法（`async fu Xnction`、
          // `function X* ()`）。
          const local = `${INTERNAL_PREFIX}_o$default`
          const nameInsertAt = anonymousFunctionNameInsertPoint(source, fn)
          if (nameInsertAt === null) continue
          edits.push({ start: nameInsertAt, end: nameInsertAt, text: ` ${local}` })
          if (d.type === "FunctionDeclaration") {
            edits.push({ start: st.start, end: d.start, text: "" })
          } else {
            edits.push({ start: st.start, end: d.start, text: `const ${local} = ` })
          }
          registrations.push({
            name: "default",
            local,
            binding: null,
            exported: false,
            end: st.end,
            hoist: false,
          })
        }
      } else {
        // 表达式默认导出：`export default () => <x/>`、`export default (() => <x/>)`、
        // `export default (function () { return <x/> })` 等。括号包裹的
        // ParenthesizedExpression 过去被静默跳过（组件未包装，热更新失效）。
        const inner = unwrapParenthesized(d)
        if (inner.type !== "ArrowFunctionExpression" && inner.type !== "FunctionExpression") {
          continue
        }
        if (!containsJsx(inner)) continue
        // export default <expr> → const __kiko_o$default = <expr>
        const local = `${INTERNAL_PREFIX}_o$default`
        edits.push({ start: st.start, end: d.start, text: `const ${local} = ` })
        registrations.push({
          name: "default",
          local,
          binding: null,
          exported: false,
          end: st.end,
          hoist: false,
        })
      }
      continue
    }
    if (st.type === "VariableDeclaration") {
      collectVariable(st, st.end, false, null)
    }
  }

  const quote = (s: string): string => JSON.stringify(s)
  const header: string[] = []
  const footer: string[] = []
  const needsScope = registrations.length > 0 || source.includes("createSignal")

  if (needsScope) {
    header.push(
      `import { installHmr as __kiko_installHmr } from ${quote(runtimeModule)};`,
      ...(clientModule === false
        ? []
        : [`import { acceptHmrModule as __kiko_acceptHmrModule } from ${quote(clientModule)};`]),
      `const __kiko_hmr = __kiko_installHmr();`,
      `__kiko_hmr.beginModule(${quote(moduleId)});`,
      ``,
    )
    footer.push(
      `__kiko_hmr.endModule(${quote(moduleId)});`,
      ...(clientModule === false
        ? []
        : [
            // 登记到独立端点客户端：`managed` 为真时 bundler 的 import.meta.hot
            // 负责替换模块，端点仅通知；否则端点会按 import.meta.url 重新导入。
            `__kiko_acceptHmrModule(${quote(moduleId)}, { url: import.meta.url, managed: typeof import.meta.hot !== "undefined" });`,
          ]),
    )
  }
  if (registrations.length > 0) {
    // 函数声明的包装绑定必须提前到模块头部（函数声明提升语义）。`const`
    // 声明本身不提升，插在声明之后即可（`__kiko_hmr` 已在 header 中定义）。
    const hoisted: string[] = []
    for (const r of registrations) {
      const ref = `__kiko_hmr.ref(${quote(moduleId)}, ${quote(r.name)}, ${r.local})`
      if (r.hoist && r.binding !== null) {
        hoisted.push(
          `${r.exported ? "export " : ""}const ${r.binding} = ${ref};`,
          ...(r.name === "default" ? [`export default ${r.binding};`] : []),
        )
        continue
      }
      if (r.hoist && r.binding === null) {
        hoisted.push(`const __kiko_default = ${ref};`, `export default __kiko_default;`)
        continue
      }
      // 注册行插在声明之后（而非文件尾）：同模块更靠后的顶层使用（如
      // render(<App />)）在求值时必须能解析到包装绑定，否则 TDZ 崩溃。
      if (r.binding === null) {
        edits.push({ start: r.end, end: r.end, text: `\nexport default ${ref};\n` })
      } else {
        const line = `${r.exported ? "export " : ""}const ${r.binding} = ${ref};`
        edits.push({ start: r.end, end: r.end, text: `\n${line}` })
        if (r.name === "default")
          edits.push({ start: r.end, end: r.end, text: `\nexport default ${r.binding};` })
      }
    }
    if (hoisted.length > 0) {
      // header 末尾（beginModule 之后）插入 hoisted 绑定：模块求值时按序执行，
      // 先引用后声明的代码在模块体执行前已经能解析到 var 绑定（提升）。
      header.push(...hoisted, ``)
    }
    if (bundler === "bun" || bundler === "vite") {
      // 只用 accept：模块自身变更或依赖冒泡到本模块时，Bun 都会重求值并回调。
      // 刻意不注册 `import.meta.hot.on("bun:afterUpdate", ...)`——Bun 的 `on()`
      // 内部会 `this.dispose(...)`，在 1.4.x 上会触发其 HMR 运行时
      // `onDispose is not iterable` 崩溃并整页重载（丢失状态）。
      footer.push(
        `if (import.meta.hot) {`,
        `  import.meta.hot.accept((m) => { __kiko_hmr.moduleUpdated(${quote(moduleId)}, m) })`,
        `}`,
      )
    }
  }
  if (registrations.length === 0 && header.length === 0) return null

  // 从后往前应用，避免位置漂移
  edits.sort((a, b) => b.start - a.start)
  let code = source
  for (const e of edits) {
    code = code.slice(0, e.start) + e.text + code.slice(e.end)
  }
  return {
    code: header.join("\n") + "\n" + code + "\n" + footer.join("\n") + "\n",
    components: registrations.length,
  }
}
