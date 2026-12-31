import { parseSync } from "oxc-parser"
import {
  createLocator,
  fieldNode,
  fieldNodes,
  fieldString,
  isAstNode,
  isFunctionNode,
  isFunctionValue,
  isTransparentWrapper,
  memberPropertyName,
  unwrapExpression,
  walkAst,
  type AstNode,
  type Locator,
} from "./ast"
import type { CheckDiagnostic, CheckSeverity } from "./types"

const HOOK_NAMES = [
  "useState",
  "useEffect",
  "useMemo",
  "useCallback",
  "useContext",
  "useReducer",
  "useRef",
  "useLayoutEffect",
] as const

const HOOK_SET = new Set<string>(HOOK_NAMES)

const HOOK_HINTS: Record<string, string> = {
  useState:
    "用 createSignal 替代：const count = createSignal(0)，读取用 count.get()，写入用 count.set(v)；嵌套/表单状态可用 createStore。",
  useEffect:
    "用 effect(() => { ... }) 替代（组件内自动归 owner 清理）；挂载后执行用 onMount(fn)；返回清理用 onCleanup(fn)。",
  useMemo: "派生值用 computed(() => ...)，kiko 会按读取到的依赖惰性重算。",
  useCallback:
    "kiko 组件只执行一次，事件处理器不需要记忆化；直接写函数，或把稳定函数提到模块级即可。",
  useContext:
    "kiko 没有 React Context：共享状态放模块级 createSignal/createStore，或通过 props 显式传入。",
  useReducer:
    "用 createSignal 保存状态 + 普通 reducer 函数，或 createStore；也可以直接写 update 方法。",
  useRef: "用模块级变量或组件外 let 保存可变引用；需要响应式时用 createSignal。",
  useLayoutEffect:
    "用 effect(() => ...) 在节点插入后同步建立绑定；挂载后一次性操作用 onMount，清理用 onCleanup。",
}

const GENERIC_HOOK_HINT =
  "kiko 组件只执行一次，没有重渲染：用 createSignal/computed/effect/onMount/onCleanup，共享状态放模块级 signal。"

const ROUTER_SNAPSHOT_HOOKS = new Set(["useParams", "useQuery", "useLocation", "useRoute"])

const CONTROL_FLOW_COMPONENTS = new Set(["Show", "For", "ErrorBoundary", "Suspend", "NoSSR"])

const VALUE_SLOT_COMPONENTS = new Set(["Style", "Fragment"])

const REACTIVE_CALLBACK_NAMES = new Set([
  "computed",
  "derived",
  "effect",
  "watch",
  "watchValue",
  "createMemo",
])

const SNAPSHOT_METHOD_NAMES = new Set([
  "get",
  "then",
  "catch",
  "finally",
  "toJSON",
  "toString",
  "valueOf",
])

interface AnalysisContext {
  reactHookImports: { imported: string; start: number }[]
  reactHookLocals: Map<string, string>
  reactBindings: Set<string>
  routerHookLocals: Map<string, string>
  routerNamespaces: Set<string>
  controlFlowLocals: Map<string, string>
  valueSlotLocals: Map<string, string>
  domNamespaces: Set<string>
  signalNamespaces: Set<string>
  storeFactoryLocals: Set<string>
  reactiveCallbackLocals: Set<string>
  storeVariables: Set<string>
}

function createContext(): AnalysisContext {
  return {
    reactHookImports: [],
    reactHookLocals: new Map(),
    reactBindings: new Set(),
    routerHookLocals: new Map(),
    routerNamespaces: new Set(),
    controlFlowLocals: new Map(),
    valueSlotLocals: new Map(),
    domNamespaces: new Set(),
    signalNamespaces: new Set(),
    storeFactoryLocals: new Set<string>(),
    reactiveCallbackLocals: new Set(),
    storeVariables: new Set(),
  }
}

type Report = (
  code: string,
  severity: CheckSeverity,
  offset: number,
  message: string,
  hint: string,
) => void

function hookHint(hook: string): string {
  return HOOK_HINTS[hook] ?? GENERIC_HOOK_HINT
}

function identifierName(value: unknown): string | null {
  if (!isAstNode(value)) return null
  if (value.type !== "Identifier" && value.type !== "JSXIdentifier") return null
  return fieldString(value, "name")
}

function moduleExportName(value: unknown): string | null {
  if (!isAstNode(value)) return null
  if (value.type === "Literal" && typeof value["value"] === "string") return value["value"]
  return fieldString(value, "name")
}

function importSource(node: AstNode): string | null {
  const source = fieldNode(node, "source")
  if (!source || source.type !== "Literal") return null
  return fieldString(source, "value")
}

function isModuleOrSubpath(moduleName: string, packageName: string): boolean {
  return moduleName === packageName || moduleName.startsWith(`${packageName}/`)
}

function collectImports(program: AstNode, ctx: AnalysisContext): void {
  walkAst(program, node => {
    if (node.type !== "ImportDeclaration") return
    if (node["importKind"] === "type") return
    const moduleName = importSource(node)
    if (!moduleName) return
    for (const specifier of fieldNodes(node, "specifiers")) {
      if (specifier["importKind"] === "type") continue
      if (moduleName === "react") {
        if (specifier.type === "ImportSpecifier") {
          const imported = moduleExportName(specifier["imported"])
          const local = identifierName(specifier["local"])
          if (imported && local && HOOK_SET.has(imported)) {
            ctx.reactHookLocals.set(local, imported)
            const importedNode = fieldNode(specifier, "imported")
            ctx.reactHookImports.push({ imported, start: importedNode?.start ?? specifier.start })
          }
        } else if (
          specifier.type === "ImportDefaultSpecifier" ||
          specifier.type === "ImportNamespaceSpecifier"
        ) {
          const local = identifierName(specifier["local"])
          if (local) ctx.reactBindings.add(local)
        }
        continue
      }
      if (isModuleOrSubpath(moduleName, "@kikojs/router")) {
        if (specifier.type === "ImportSpecifier") {
          const imported = moduleExportName(specifier["imported"])
          const local = identifierName(specifier["local"])
          if (imported && local && ROUTER_SNAPSHOT_HOOKS.has(imported)) {
            ctx.routerHookLocals.set(local, imported)
          }
        } else if (specifier.type === "ImportNamespaceSpecifier") {
          const local = identifierName(specifier["local"])
          if (local) ctx.routerNamespaces.add(local)
        }
        continue
      }
      if (isModuleOrSubpath(moduleName, "@kikojs/dom")) {
        if (specifier.type === "ImportSpecifier") {
          const imported = moduleExportName(specifier["imported"])
          const local = identifierName(specifier["local"])
          if (!imported || !local) continue
          if (CONTROL_FLOW_COMPONENTS.has(imported)) ctx.controlFlowLocals.set(local, imported)
          else if (VALUE_SLOT_COMPONENTS.has(imported)) ctx.valueSlotLocals.set(local, imported)
          else if (REACTIVE_CALLBACK_NAMES.has(imported)) ctx.reactiveCallbackLocals.add(local)
        } else if (specifier.type === "ImportNamespaceSpecifier") {
          const local = identifierName(specifier["local"])
          if (local) ctx.domNamespaces.add(local)
        }
        continue
      }
      if (isModuleOrSubpath(moduleName, "@kikojs/signal")) {
        if (specifier.type === "ImportSpecifier") {
          const imported = moduleExportName(specifier["imported"])
          const local = identifierName(specifier["local"])
          if (!imported || !local) continue
          if (imported === "createStore") ctx.storeFactoryLocals.add(local)
          else if (REACTIVE_CALLBACK_NAMES.has(imported)) ctx.reactiveCallbackLocals.add(local)
        } else if (specifier.type === "ImportNamespaceSpecifier") {
          const local = identifierName(specifier["local"])
          if (local) ctx.signalNamespaces.add(local)
        }
      }
    }
  })
}

function isCreateStoreCall(value: unknown, ctx: AnalysisContext): boolean {
  const call = unwrapExpression(value)
  if (!call || call.type !== "CallExpression") return false
  const callee = unwrapExpression(call["callee"])
  if (!callee) return false
  if (callee.type === "Identifier") {
    const name = fieldString(callee, "name")
    return name !== null && (name === "createStore" || ctx.storeFactoryLocals.has(name))
  }
  if (callee.type === "MemberExpression") {
    if (memberPropertyName(callee) !== "createStore") return false
    const object = unwrapExpression(callee["object"])
    if (object?.type !== "Identifier") return false
    const name = fieldString(object, "name")
    return name !== null && (ctx.signalNamespaces.has(name) || name === "signal" || name === "kiko")
  }
  return false
}

function collectStoreVariables(program: AstNode, ctx: AnalysisContext): void {
  walkAst(program, node => {
    if (node.type === "VariableDeclarator") {
      const id = unwrapExpression(node["id"])
      if (id?.type === "Identifier" && isCreateStoreCall(node["init"], ctx)) {
        const name = fieldString(id, "name")
        if (name) ctx.storeVariables.add(name)
      }
      return
    }
    if (node.type === "AssignmentExpression") {
      const left = unwrapExpression(node["left"])
      if (left?.type === "Identifier" && isCreateStoreCall(node["right"], ctx)) {
        const name = fieldString(left, "name")
        if (name) ctx.storeVariables.add(name)
      }
    }
  })
}

function jsxMemberRoot(node: AstNode): { rootName: string; path: string[]; text: string } | null {
  if (node.type === "JSXIdentifier") {
    const name = fieldString(node, "name")
    return name === null ? null : { rootName: name, path: [name], text: name }
  }
  if (node.type !== "JSXMemberExpression") return null
  const object = fieldNode(node, "object")
  const property = fieldNode(node, "property")
  if (!object || !property) return null
  const propertyName = fieldString(property, "name")
  if (!propertyName) return null
  const root = jsxMemberRoot(object)
  if (!root) return null
  const path = [...root.path, propertyName]
  return { rootName: root.rootName, path, text: path.join(".") }
}

interface ResolvedJsxTag {
  canonical: string | null
  text: string
  nameNode: AstNode | null
}

function resolveJsxTagName(nameNode: unknown, ctx: AnalysisContext): ResolvedJsxTag {
  if (!isAstNode(nameNode)) return { canonical: null, text: "", nameNode: null }
  if (nameNode.type === "JSXIdentifier") {
    const name = fieldString(nameNode, "name") ?? ""
    if (CONTROL_FLOW_COMPONENTS.has(name)) return { canonical: name, text: name, nameNode }
    const controlFlow = ctx.controlFlowLocals.get(name)
    if (controlFlow) return { canonical: controlFlow, text: name, nameNode }
    const valueSlot = ctx.valueSlotLocals.get(name)
    if (valueSlot) return { canonical: valueSlot, text: name, nameNode }
    return { canonical: null, text: name, nameNode }
  }
  if (nameNode.type === "JSXMemberExpression") {
    const root = jsxMemberRoot(nameNode)
    if (!root) return { canonical: null, text: "", nameNode }
    if (ctx.domNamespaces.has(root.rootName)) {
      const last = root.path[root.path.length - 1]
      if (last && CONTROL_FLOW_COMPONENTS.has(last)) {
        return { canonical: last, text: root.text, nameNode }
      }
      if (last && VALUE_SLOT_COMPONENTS.has(last)) {
        return { canonical: last, text: root.text, nameNode }
      }
    }
    return { canonical: null, text: root.text, nameNode }
  }
  return { canonical: null, text: "", nameNode }
}

function isOrdinaryJsxElement(nameNode: unknown, canonical: string | null): boolean {
  if (canonical === "Style" || canonical === "Fragment") return true
  if (canonical !== null) return false
  if (!isAstNode(nameNode)) return false
  if (nameNode.type === "JSXNamespacedName") return true
  if (nameNode.type === "JSXIdentifier") {
    const name = fieldString(nameNode, "name") ?? ""
    // 小写开头才是原生元素（含自定义元素 my-widget）；大写开头是组件。
    return /^[a-z]/.test(name)
  }
  return false
}

function jsxAttributeName(attribute: AstNode): string | null {
  const name = fieldNode(attribute, "name")
  if (!name || name.type !== "JSXIdentifier") return null
  return fieldString(name, "name")
}

function jsxContainerExpression(container: AstNode): AstNode | null {
  return unwrapExpression(container["expression"])
}

function isJsxElementOrFragment(node: AstNode | null): boolean {
  return node !== null && (node.type === "JSXElement" || node.type === "JSXFragment")
}

function isBooleanLiteral(value: unknown): boolean {
  const expression = unwrapExpression(value)
  return expression?.type === "Literal" && typeof expression["value"] === "boolean"
}

function resolvesToControlFlow(element: AstNode, ctx: AnalysisContext): boolean {
  const opening = fieldNode(element, "openingElement")
  if (!opening) return false
  const resolved = resolveJsxTagName(opening["name"], ctx)
  return resolved.canonical !== null && CONTROL_FLOW_COMPONENTS.has(resolved.canonical)
}

function isChildContainer(element: AstNode, container: AstNode): boolean {
  const children = element["children"]
  return Array.isArray(children) && children.includes(container)
}

/**
 * 条件表达式是否位于控制流组件（Show/For/ErrorBoundary/Suspend/NoSSR）的
 * children 渲染 thunk 内。thunk 会被控制流引擎按需重跑，不适用「只求值一次」的误报。
 */
function isInsideControlFlowThunk(ancestors: readonly AstNode[], ctx: AnalysisContext): boolean {
  for (let index = ancestors.length - 1; index >= 0; index--) {
    const ancestor = ancestors[index]
    if (!ancestor || !isFunctionValue(ancestor)) continue
    let current: AstNode = ancestor
    let parentIndex = index - 1
    while (parentIndex >= 0) {
      const candidate = ancestors[parentIndex]
      if (!candidate) break
      if (!isTransparentWrapper(candidate) || unwrapExpression(candidate) !== current) break
      current = candidate
      parentIndex--
    }
    const holder = parentIndex >= 0 ? ancestors[parentIndex] : null
    if (!holder || holder.type !== "JSXExpressionContainer") continue
    if (unwrapExpression(holder["expression"]) !== current) continue
    const containerParent = parentIndex - 1 >= 0 ? ancestors[parentIndex - 1] : null
    if (!containerParent) continue
    if (containerParent.type === "JSXElement") {
      if (!isChildContainer(containerParent, holder)) continue
      if (resolvesToControlFlow(containerParent, ctx)) return true
    } else if (containerParent.type === "JSXAttribute") {
      if (jsxAttributeName(containerParent) !== "children") continue
      const opening = parentIndex - 2 >= 0 ? ancestors[parentIndex - 2] : null
      if (!opening || opening.type !== "JSXOpeningElement") continue
      const element = parentIndex - 3 >= 0 ? ancestors[parentIndex - 3] : null
      if (!element || element.type !== "JSXElement") continue
      if (resolvesToControlFlow(element, ctx)) return true
    }
  }
  return false
}

function isReactiveCallbackCallee(callee: AstNode | null, ctx: AnalysisContext): boolean {
  if (!callee) return false
  if (callee.type === "Identifier") {
    const name = fieldString(callee, "name")
    return (
      name !== null && (REACTIVE_CALLBACK_NAMES.has(name) || ctx.reactiveCallbackLocals.has(name))
    )
  }
  if (callee.type === "MemberExpression") {
    const property = memberPropertyName(callee)
    if (!property || !REACTIVE_CALLBACK_NAMES.has(property)) return false
    const object = unwrapExpression(callee["object"])
    if (object?.type !== "Identifier") return false
    const name = fieldString(object, "name")
    return (
      name !== null &&
      (ctx.signalNamespaces.has(name) ||
        ctx.domNamespaces.has(name) ||
        name === "signal" ||
        name === "kiko")
    )
  }
  return false
}

/** 直接路由快照字段读取在 computed/effect/watch 回调里是被追踪的，不算快照误用。 */
function isReactiveCallbackContext(
  node: AstNode,
  ancestors: readonly AstNode[],
  ctx: AnalysisContext,
): boolean {
  let functionIndex = ancestors.length - 1
  while (functionIndex >= 0) {
    const candidate = ancestors[functionIndex]
    if (candidate && isFunctionNode(candidate)) break
    functionIndex--
  }
  if (functionIndex < 0) return false
  let current: AstNode = ancestors[functionIndex] ?? node
  let parentIndex = functionIndex - 1
  while (parentIndex >= 0) {
    const candidate = ancestors[parentIndex]
    if (!candidate) break
    if (!isTransparentWrapper(candidate) || unwrapExpression(candidate) !== current) break
    current = candidate
    parentIndex--
  }
  const parent = parentIndex >= 0 ? ancestors[parentIndex] : null
  if (!parent || parent.type !== "CallExpression") return false
  const isCallback = fieldNodes(parent, "arguments").some(
    argument => argument === current || unwrapExpression(argument) === current,
  )
  if (!isCallback) return false
  return isReactiveCallbackCallee(unwrapExpression(parent["callee"]), ctx)
}

function checkReactHookCall(node: AstNode, ctx: AnalysisContext, report: Report): void {
  const callee = unwrapExpression(node["callee"])
  if (!callee) return
  let hookName: string | null = null
  if (callee.type === "Identifier") {
    const local = fieldString(callee, "name")
    if (local) {
      if (HOOK_SET.has(local)) hookName = local
      else hookName = ctx.reactHookLocals.get(local) ?? null
    }
  } else if (callee.type === "MemberExpression") {
    const property = memberPropertyName(callee)
    if (property && HOOK_SET.has(property)) {
      const object = unwrapExpression(callee["object"])
      if (object?.type === "Identifier") {
        const objectName = fieldString(object, "name")
        if (objectName && (ctx.reactBindings.has(objectName) || objectName === "React")) {
          hookName = property
        }
      }
    }
  }
  if (!hookName) return
  report(
    "useReactHook",
    "error",
    callee.start,
    `调用了 React Hook ${hookName}；kiko 组件只执行一次，没有重渲染，React Hooks 的重执行语义在这里不成立。`,
    hookHint(hookName),
  )
}

function checkSignalGetInJsx(node: AstNode, ancestors: readonly AstNode[], report: Report): void {
  const callee = unwrapExpression(node["callee"])
  if (!callee || callee.type !== "MemberExpression") return
  if (memberPropertyName(callee) !== "get") return
  if (fieldNodes(node, "arguments").length !== 0) return
  let inJsxExpression = false
  for (let index = ancestors.length - 1; index >= 0; index--) {
    const ancestor = ancestors[index]
    if (!ancestor) continue
    if (isFunctionNode(ancestor)) break
    if (ancestor.type === "JSXExpressionContainer") {
      inJsxExpression = true
      break
    }
  }
  if (!inJsxExpression) return
  report(
    "signalGetInJsx",
    "warning",
    node.start,
    "JSX 表达式中直接调用 .get() 只会得到一次性快照，不会随信号更新。",
    "直接把 signal / computed 作为子节点或属性值传入（kiko 会建立响应式绑定），或把派生逻辑放进 computed()/Show/For；不要在 JSX 表达式里 .get()。",
  )
}

function checkParamsSnapshot(
  node: AstNode,
  ancestors: readonly AstNode[],
  ctx: AnalysisContext,
  report: Report,
): void {
  const callee = unwrapExpression(node["callee"])
  if (!callee) return
  let hookName: string | null = null
  if (callee.type === "Identifier") {
    const local = fieldString(callee, "name")
    if (local) {
      if (ROUTER_SNAPSHOT_HOOKS.has(local)) hookName = local
      else hookName = ctx.routerHookLocals.get(local) ?? null
    }
  } else if (callee.type === "MemberExpression") {
    const property = memberPropertyName(callee)
    if (property && ROUTER_SNAPSHOT_HOOKS.has(property)) {
      const object = unwrapExpression(callee["object"])
      if (object?.type === "Identifier") {
        const objectName = fieldString(object, "name")
        if (objectName && ctx.routerNamespaces.has(objectName)) hookName = property
      }
    }
  }
  if (!hookName) return
  let current: AstNode = node
  let parentIndex = ancestors.length - 1
  while (parentIndex >= 0) {
    const candidate = ancestors[parentIndex]
    if (!candidate || !isTransparentWrapper(candidate) || unwrapExpression(candidate) !== node)
      break
    current = candidate
    parentIndex--
  }
  const parent = parentIndex >= 0 ? ancestors[parentIndex] : null
  if (!parent || parent.type !== "MemberExpression") return
  if (parent["object"] !== current) return
  const field = memberPropertyName(parent)
  if (!field || SNAPSHOT_METHOD_NAMES.has(field)) return
  if (isReactiveCallbackContext(node, ancestors, ctx)) return
  report(
    "paramsSnapshot",
    "warning",
    node.start,
    `${hookName}().${field} 是时点快照；组件只执行一次，不会随导航更新。`,
    `用 computed(() => ${hookName}().${field}) 建立响应式派生，或把整个快照作为响应式源/子节点传入；在 computed / effect 内访问字段同样会被追踪。`,
  )
}

function checkSignalSetUpdater(node: AstNode, report: Report): void {
  const callee = unwrapExpression(node["callee"])
  if (!callee || callee.type !== "MemberExpression") return
  if (memberPropertyName(callee) !== "set") return
  const args = fieldNodes(node, "arguments")
  if (args.length !== 1) return
  const argument = args[0]
  if (!argument || !isFunctionValue(unwrapExpression(argument))) return
  report(
    "signalSetUpdater",
    "warning",
    node.start,
    "Signal.State.set() 不支持函数式更新：传入的函数会被当作值本身，而不会以旧值调用。",
    "先用当前值计算新值：sig.set(sig.get() + 1)，或派生值用 computed(() => sig.get() + 1)；若确实要存储函数值可忽略此告警。（此前文档曾误写为支持函数式更新。）",
  )
}

function reportFunctionChildren(start: number, report: Report): void {
  report(
    "functionChildren",
    "error",
    start,
    "普通元素 / Fragment 的 children 槽位不接受函数；只有 Show/For/ErrorBoundary/Suspend/NoSSR 接受渲染 thunk。",
    "直接写 JSX 或传值；需要延迟/条件渲染用 <Show>，列表用 <For>，错误隔离用 <ErrorBoundary>，或给自定义组件传显式 prop。",
  )
}

function checkFunctionChildrenValue(value: unknown, report: Report): void {
  const expression = unwrapExpression(value)
  if (isFunctionValue(expression) && expression) reportFunctionChildren(expression.start, report)
}

function checkJsxElement(node: AstNode, ctx: AnalysisContext, report: Report): void {
  const opening = fieldNode(node, "openingElement")
  if (!opening) return
  const nameNode = opening["name"]
  const resolved = resolveJsxTagName(nameNode, ctx)
  const canonical = resolved.canonical
  const attributes = fieldNodes(opening, "attributes")

  if (canonical === "Show" || canonical === "For") {
    const propName = canonical === "Show" ? "when" : "each"
    for (const attribute of attributes) {
      if (attribute.type !== "JSXAttribute") continue
      if (jsxAttributeName(attribute) !== propName) continue
      const value = fieldNode(attribute, "value")
      if (!value || value.type !== "JSXExpressionContainer") continue
      const expression = jsxContainerExpression(value)
      if (!isFunctionValue(expression)) continue
      report(
        "showForGetter",
        "error",
        attribute.start,
        `${canonical} 的 ${propName} 不接受 getter 函数（运行时会抛 TypeError）。`,
        `传值或响应式源本身：<${canonical} ${propName}={signal}>（signal / computed / store 节点 / 路由快照均可）；需要派生时先 computed(() => ...) 再传入。`,
      )
    }
  }

  for (const attribute of attributes) {
    if (attribute.type !== "JSXAttribute") continue
    if (jsxAttributeName(attribute) === "key") {
      report(
        "keyProp",
        "warning",
        attribute.start,
        "kiko 不做虚拟 DOM reconciliation，key 属性会被忽略，不影响列表复用。",
        "列表复用/重排用 <For each={items} getKey={(item) => item.id}>；不要写 key 属性。",
      )
    }
  }

  const ordinary =
    canonical === "Style" || canonical === "Fragment" || isOrdinaryJsxElement(nameNode, canonical)
  if (!ordinary) return

  for (const attribute of attributes) {
    if (attribute.type !== "JSXAttribute") continue
    if (jsxAttributeName(attribute) !== "children") continue
    const value = fieldNode(attribute, "value")
    if (!value || value.type !== "JSXExpressionContainer") continue
    checkFunctionChildrenValue(value["expression"], report)
  }
  for (const child of fieldNodes(node, "children")) {
    if (child.type !== "JSXExpressionContainer") continue
    checkFunctionChildrenValue(child["expression"], report)
  }
}

function checkJsxFragment(node: AstNode, report: Report): void {
  for (const child of fieldNodes(node, "children")) {
    if (child.type !== "JSXExpressionContainer") continue
    checkFunctionChildrenValue(child["expression"], report)
  }
}

function scanConditionalExpression(root: AstNode, report: Report): void {
  const visit = (value: unknown): void => {
    const expression = unwrapExpression(value)
    if (!expression) return
    if (isFunctionNode(expression) || isJsxElementOrFragment(expression)) return
    if (expression.type === "LogicalExpression") {
      const operator = fieldString(expression, "operator")
      const right = unwrapExpression(expression["right"])
      if (
        operator === "&&" &&
        isJsxElementOrFragment(right) &&
        !isBooleanLiteral(expression["left"])
      ) {
        reportConditional(expression.start, report)
      }
      visit(expression["left"])
      visit(expression["right"])
      return
    }
    if (expression.type === "ConditionalExpression") {
      const consequent = unwrapExpression(expression["consequent"])
      const alternate = unwrapExpression(expression["alternate"])
      if (
        (isJsxElementOrFragment(consequent) || isJsxElementOrFragment(alternate)) &&
        !isBooleanLiteral(expression["test"])
      ) {
        reportConditional(expression.start, report)
      }
      visit(expression["test"])
      visit(expression["consequent"])
      visit(expression["alternate"])
      return
    }
    for (const key of Object.keys(expression)) {
      if (
        key === "type" ||
        key === "start" ||
        key === "end" ||
        key === "span" ||
        key === "loc" ||
        key === "parent"
      )
        continue
      const child = expression[key]
      if (Array.isArray(child)) {
        for (const item of child) visit(item)
      } else if (isAstNode(child)) {
        visit(child)
      }
    }
  }
  visit(root)
}

function reportConditional(start: number, report: Report): void {
  report(
    "jsxConditional",
    "warning",
    start,
    "JSX 中的条件表达式（&&/三元）只在组件首次执行时求值一次，不会随信号变化重渲染。",
    "条件渲染用 <Show when={条件}>…</Show>（可配 fallback），列表用 <For each={items}>；需要从信号派生时用 computed() 或函数 children。",
  )
}

function checkJsxConditional(
  container: AstNode,
  ancestors: readonly AstNode[],
  ctx: AnalysisContext,
  report: Report,
): void {
  const expression = jsxContainerExpression(container)
  if (!expression || expression.type === "JSXEmptyExpression") return
  if (isInsideControlFlowThunk(ancestors, ctx)) return
  scanConditionalExpression(expression, report)
}

function memberRootIdentifier(node: AstNode): string | null {
  let current: AstNode | null = node
  while (current && current.type === "MemberExpression") {
    current = unwrapExpression(current["object"])
  }
  if (current?.type === "Identifier") return fieldString(current, "name")
  return null
}

function checkStoreDirectAssign(node: AstNode, ctx: AnalysisContext, report: Report): void {
  let target: AstNode | null = null
  if (node.type === "AssignmentExpression") target = unwrapExpression(node["left"])
  else if (node.type === "UpdateExpression") target = unwrapExpression(node["argument"])
  if (!target || target.type !== "MemberExpression") return
  const root = memberRootIdentifier(target)
  if (!root || !ctx.storeVariables.has(root)) return
  report(
    "storeDirectAssign",
    "warning",
    node.start,
    `不能直接给 store 变量 ${root} 的属性赋值：store 代理的 set trap 会抛 TypeError。`,
    `用 store.x.set(value) 或 store.x.signal.set(value) 写入；替换嵌套对象用 store.user.set({ ... })；数组整体替换用 store.arr.set([...])。`,
  )
}

export function sortDiagnostics(diagnostics: CheckDiagnostic[]): CheckDiagnostic[] {
  return diagnostics.sort(
    (a, b) =>
      a.line - b.line ||
      a.column - b.column ||
      a.code.localeCompare(b.code) ||
      a.message.localeCompare(b.message),
  )
}

function parseErrorDiagnostics(
  errors: readonly { message?: unknown; labels?: readonly { start?: unknown }[] }[],
  locator: Locator,
  file: string,
): CheckDiagnostic[] {
  const diagnostics: CheckDiagnostic[] = []
  for (const error of errors) {
    const message = typeof error.message === "string" ? error.message : String(error)
    const label = error.labels?.[0]
    const start = typeof label?.start === "number" ? label.start : 0
    const { line, column } = locator(start)
    diagnostics.push({
      code: "parseError",
      severity: "error",
      file,
      line,
      column,
      message: `语法错误，无法解析文件：${message}`,
      hint: "修复语法错误后重新运行 kiko-check。",
    })
  }
  return diagnostics
}

/**
 * 同步检查单份源码。file 只用于诊断标注与解析器判断语法模式（按扩展名区分
 * ts/tsx/js/jsx），不要求文件真实存在。返回按行列与 code 排序的诊断。
 */
export function checkSource(file: string, source: string): CheckDiagnostic[] {
  const locator = createLocator(source)
  let parsed: ReturnType<typeof parseSync>
  try {
    parsed = parseSync(file, source)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return parseErrorDiagnostics([{ message, labels: [] }], locator, file)
  }
  if (parsed.errors.length > 0) {
    return sortDiagnostics(parseErrorDiagnostics(parsed.errors, locator, file))
  }
  const programValue: unknown = parsed.program
  if (!isAstNode(programValue)) return []
  const program = programValue

  const ctx = createContext()
  collectImports(program, ctx)
  const diagnostics: CheckDiagnostic[] = []
  const report: Report = (code, severity, offset, message, hint) => {
    const { line, column } = locator(offset)
    diagnostics.push({ code, severity, file, line, column, message, hint })
  }

  for (const hookImport of ctx.reactHookImports) {
    report(
      "useReactHook",
      "error",
      hookImport.start,
      `从 "react" 导入了 React Hook ${hookImport.imported}；kiko 不使用 React Hooks。`,
      hookHint(hookImport.imported),
    )
  }

  collectStoreVariables(program, ctx)

  walkAst(program, (node, ancestors) => {
    switch (node.type) {
      case "CallExpression":
        checkReactHookCall(node, ctx, report)
        checkSignalGetInJsx(node, ancestors, report)
        checkParamsSnapshot(node, ancestors, ctx, report)
        checkSignalSetUpdater(node, report)
        break
      case "JSXElement":
        checkJsxElement(node, ctx, report)
        break
      case "JSXFragment":
        checkJsxFragment(node, report)
        break
      case "JSXExpressionContainer":
        checkJsxConditional(node, ancestors, ctx, report)
        break
      case "AssignmentExpression":
      case "UpdateExpression":
        checkStoreDirectAssign(node, ctx, report)
        break
      default:
        break
    }
  })

  return sortDiagnostics(diagnostics)
}
