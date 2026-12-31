import { Signal } from "signal-polyfill"
import { assertSignalWriteAllowed } from "./write-guard"
import { REACTIVE_NODE_BRAND } from "./reactive-node"

export const REF = Symbol("ref")
/** Escape hatch for reading the raw store root when a data key collides with the store API. */
export const STORE_RAW = Symbol("kiko.store.raw")

export type PathKey = string | number | symbol

export interface Ref<T> {
  readonly [REF]: true
  readonly value: T
}

type UnwrapRef<T> = T extends Ref<infer U> ? U : T

export type Store<T> = StoreNode<T> &
  (T extends Ref<infer U>
    ? { readonly [K in keyof U]: Store<U[K]> }
    : T extends Array<infer U>
      ? { readonly length: Store<number> } & { readonly [K: number]: Store<U> }
      : T extends object
        ? { readonly [K in keyof T]: Store<T[K]> }
        : unknown)

interface StoreNode<T> {
  get(): UnwrapRef<T>
  set(value: UnwrapRef<T> | T): void
  /** Internal signal for this exact path. Undefined when the node is under a ref. */
  readonly signal: Signal.State<UnwrapRef<T>> | undefined
  /** Raw store root escape hatch for data keys that collide with the store API. */
  readonly [STORE_RAW]: unknown
}

interface SignalEntry<T> {
  path: PathKey[]
  signal: Signal.State<T>
}

interface SignalTrieNode {
  entry?: SignalEntry<unknown>
  children: Map<PathKey, SignalTrieNode>
  proxy?: Store<unknown>
  /** 该路径节点已被裁剪（数据结构里不再存在）：持有旧代理的调用方失效。 */
  detached?: boolean
}

interface StoreContext {
  root: unknown
  signals: SignalTrieNode
}

/**
 * 已深冻结的 store 快照集合：get()/apply() 返回同一个冻结对象（保留对象身份，
 * 现有 API 的 `toBe` 语义）。已冻结对象直接跳过递归，避免每次读取重走整棵
 * 子树；对象在首次读取时冻结并登记。
 */
const frozenObjects = new WeakSet<object>()

const ARRAY_INDEX_PATTERN = /^(0|[1-9]\d*)$/

/** 数组索引 key（数字或规范数字字符串）转 index；其他返回 null。 */
function toArrayIndex(key: PathKey): number | null {
  if (typeof key === "number") {
    return Number.isInteger(key) && key >= 0 && key < 4294967295 ? key : null
  }
  if (typeof key === "string" && ARRAY_INDEX_PATTERN.test(key)) {
    const n = Number(key)
    return n < 4294967295 ? n : null
  }
  return null
}

/** 深冻结对象（原地冻结，保留对象身份）；已冻结对象直接跳过。 */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value
  if (isRef(value) || !isPlainObject(value)) return value
  if (frozenObjects.has(value)) return value
  frozenObjects.add(value)
  Object.freeze(value)
  for (const key of Reflect.ownKeys(value)) {
    deepFreeze((value as Record<PropertyKey, unknown>)[key])
  }
  return value
}

export function ref<T>(value: T): Ref<T> {
  return { [REF]: true, value }
}

export function isRef<T>(value: unknown): value is Ref<T> {
  return (
    value !== null && typeof value === "object" && (value as Record<symbol, unknown>)[REF] === true
  )
}

/** Plain objects and arrays are store containers; other objects are treated as opaque terminals. */
function isPlainObject(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false
  if (Array.isArray(value)) return true
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Deep-clone plain object/array containers at `createStore()` time so that
 * `get()`'s `deepFreeze` never freezes the caller's initial-state objects.
 * Refs and opaque terminals (class instances, Date, Map, Set, ...) are
 * preserved by reference; cycles are reconstructed as cycles inside the clone.
 */
function cloneStoreValue(value: unknown, seen: Map<object, unknown>): unknown {
  if (value === null || typeof value !== "object") return value
  if (isRef(value) || !isPlainObject(value)) return value
  const existing = seen.get(value)
  if (existing !== undefined) return existing
  const clone: Record<PropertyKey, unknown> = Array.isArray(value)
    ? ([] as unknown as Record<PropertyKey, unknown>)
    : (Object.create(Object.getPrototypeOf(value)) as Record<PropertyKey, unknown>)
  seen.set(value, clone)
  if (Array.isArray(value)) {
    ;(clone as unknown as unknown[]).length = value.length
  }
  for (const key of Reflect.ownKeys(value)) {
    if (Array.isArray(value) && key === "length") continue
    clone[key] = cloneStoreValue((value as Record<PropertyKey, unknown>)[key], seen)
  }
  return clone
}

function readPath(
  root: unknown,
  path: PathKey[],
): { value: unknown; isRef: boolean; underRef: boolean } {
  let current = root
  let underRef = false
  for (const key of path) {
    if (current === null || current === undefined)
      return { value: undefined, isRef: false, underRef }
    if (isRef(current)) {
      current = current.value
      underRef = true
    } else if (!isPlainObject(current)) {
      // Non-plain objects (Date, Map, class instances) are opaque terminals:
      // reading through them must stay raw and never be signal-tracked.
      underRef = true
    }
    if (current === null || current === undefined) {
      // ref 包裹 null 等：解包后已无容器可下钻，直接返回 undefined，不能
      // 继续索引 null（会抛 TypeError）。
      return { value: undefined, isRef: false, underRef }
    }
    current = (current as Record<PathKey, unknown>)[key]
  }
  if (current !== null && current !== undefined && isRef(current)) {
    return { value: (current as Ref<unknown>).value, isRef: true, underRef }
  }
  return { value: current, isRef: false, underRef }
}

function setValueAtPath(root: unknown, path: PathKey[], value: unknown, i = 0): unknown {
  if (i === path.length) {
    return value
  }
  const key = path[i] as PathKey
  if (Array.isArray(root)) {
    if (key === "length") {
      const nextLength = value
      if (
        typeof nextLength !== "number" ||
        !Number.isInteger(nextLength) ||
        nextLength < 0 ||
        nextLength >= 4294967296
      ) {
        throw new TypeError(`[kiko store] invalid array length ${String(nextLength)}`)
      }
      if (nextLength === root.length) return root
      const next = root.slice()
      next.length = nextLength
      return next
    }
    const idx = toArrayIndex(key)
    if (idx === null) {
      throw new TypeError(
        `[kiko store] cannot set key ${String(key)} on an array; ` +
          `use an array index or "length" (update the whole array for other changes)`,
      )
    }
    const currentValue = root[idx]
    const nextChild = setValueAtPath(currentValue, path, value, i + 1)
    if (Object.is(currentValue, nextChild)) return root
    const next = root.slice()
    next[idx] = nextChild
    return next
  }
  const currentValue =
    root !== null && typeof root === "object" ? (root as Record<PathKey, unknown>)[key] : undefined
  // Index cursor (no per-level path.slice allocation → avoids O(depth²) memory).
  const nextChild = setValueAtPath(currentValue, path, value, i + 1)
  if (Object.is(currentValue, nextChild)) {
    return root
  }
  if (root !== null && typeof root === "object") {
    return { ...root, [key]: nextChild }
  }
  const container: Record<PathKey, unknown> =
    typeof key === "number" ? ([] as unknown as Record<PathKey, unknown>) : {}
  container[key] = nextChild
  return container
}

function getTrieNode(root: SignalTrieNode, path: PathKey[], create: true): SignalTrieNode
function getTrieNode(
  root: SignalTrieNode,
  path: PathKey[],
  create: false,
): SignalTrieNode | undefined
function getTrieNode(
  root: SignalTrieNode,
  path: PathKey[],
  create: boolean,
): SignalTrieNode | undefined {
  let node = root
  for (const key of path) {
    let child = node.children.get(key)
    if (!child) {
      if (!create) return undefined
      child = { children: new Map() }
      node.children.set(key, child)
    }
    node = child
  }
  return node
}

function collectAffected(root: SignalTrieNode, path: PathKey[]): SignalEntry<unknown>[] {
  const affected: SignalEntry<unknown>[] = []
  let node: SignalTrieNode | undefined = root
  for (let i = 0; i <= path.length; i++) {
    if (!node) break
    if (node.entry) affected.push(node.entry)
    if (i < path.length) node = node.children.get(path[i]!)
  }
  if (!node) return affected
  const stack: SignalTrieNode[] = [node]
  while (stack.length > 0) {
    const n = stack.pop()!
    if (n.entry) affected.push(n.entry)
    for (const child of n.children.values()) stack.push(child)
  }
  return affected
}

/** 某节点及其全部后代的所有 signal entry（数组 length/索引联动通知用）。 */
function collectSubtreeEntries(node: SignalTrieNode): SignalEntry<unknown>[] {
  const out: SignalEntry<unknown>[] = []
  const stack: SignalTrieNode[] = [node]
  while (stack.length > 0) {
    const n = stack.pop()!
    if (n.entry) out.push(n.entry)
    for (const child of n.children.values()) stack.push(child)
  }
  return out
}

/** 标记整棵已被裁剪的子树为 detached（旧代理随之失效）。 */
function markDetached(node: SignalTrieNode): void {
  if (node.detached) return
  node.detached = true
  node.entry = undefined
  node.proxy = undefined
  for (const child of node.children.values()) markDetached(child)
}

/**
 * A `Signal.State` whose `.set()` routes back into the store, so writing
 * `store.a.signal.set(5)` (P4) actually mutates the store root and stays in
 * sync with `store.a.set(5)`. The raw set used by `setNodeValue`/pruning goes
 * through the inherited `Signal.State.set` (via `rawSetSignal`) to avoid
 * re-entering `setNodeValue` and looping.
 */
class StoreSignal<T> extends Signal.State<T> {
  private readonly ctx: StoreContext
  private readonly storePath: PathKey[]
  constructor(initial: T, ctx: StoreContext, path: PathKey[]) {
    super(initial)
    this.ctx = ctx
    this.storePath = path
  }
  override set(value: T): void {
    setNodeValue(this.ctx, this.storePath, value)
  }
}

/** Set a signal's value directly, bypassing any `StoreSignal` routing override. */
function rawSetSignal<T>(signal: Signal.State<T>, value: T): void {
  Object.getPrototypeOf(StoreSignal.prototype).set.call(signal, value)
}

/**
 * Drop trie entries under the just-written path whose data no longer exists
 * (e.g. a dropped dynamic key like `store.byId[id]`), so their signals can be
 * reclaimed instead of leaking for the store's lifetime.
 *
 * Walks ONLY the changed subtree, guided by the new value — the rest of the
 * trie and the rest of the store are untouched, so a write costs
 * O(affected trie) instead of O(whole store).
 */
function pruneSubtree(node: SignalTrieNode, value: unknown, seen: WeakSet<object>): void {
  const descend =
    value !== null &&
    typeof value === "object" &&
    !isRef(value) &&
    isPlainObject(value) &&
    !seen.has(value)
  if (!descend) {
    // Primitive / opaque terminal / cycle: nothing below this path is
    // reachable — detach the whole subtree in one step.
    for (const [key, child] of node.children) {
      markDetached(child)
      node.children.delete(key)
    }
    return
  }
  seen.add(value)
  const container = value as Record<PathKey, unknown>
  for (const [childKey, child] of Array.from(node.children.entries())) {
    if (!Object.hasOwn(container, childKey)) {
      // Key vanished from data: entry, proxy and everything below are dead.
      markDetached(child)
      node.children.delete(childKey)
      continue
    }
    pruneSubtree(child, container[childKey], seen)
  }
}

const MUTATING_ARRAY_METHODS = new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
])

const DETACHED_PROXY_MESSAGE =
  "[kiko store] this store proxy was detached because its path no longer exists"

const IDENTIFIER_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/

/** Render a store path for diagnostics, e.g. `store.user["first name"]`. */
function formatStorePath(path: readonly PathKey[]): string {
  let out = "store"
  for (const key of path) {
    if (typeof key === "symbol") out += `[${String(key)}]`
    else if (typeof key === "string" && IDENTIFIER_PATTERN.test(key)) out += `.${key}`
    else out += `[${JSON.stringify(key)}]`
  }
  return out
}

/** Human-readable runtime kind for diagnostics (Map/Set/Date/ClassName). */
function terminalKind(value: unknown): string {
  if (value instanceof Map) return "Map"
  if (value instanceof Set) return "Set"
  if (value instanceof Date) return "Date"
  if (value !== null && typeof value === "object") {
    const ctor = (value as { constructor?: { name?: unknown } }).constructor
    if (typeof ctor === "function" && typeof ctor.name === "string" && ctor.name !== "") {
      return ctor.name
    }
  }
  return typeof value
}

/**
 * True when the path terminates at an opaque terminal (Map/Set/Date/class
 * instance, ref or anything below a ref). These nodes are not traversable
 * containers: their children are raw property reads, so keyed `.get(key)` /
 * multi-argument `.set(key, value)` calls must be rejected instead of being
 * silently treated as snapshot / whole-value replacement.
 */
function terminalAtPath(
  context: StoreContext,
  path: PathKey[],
): { terminal: boolean; value: unknown } {
  const { value, isRef: atRef, underRef } = readPath(context.root, path)
  const opaque =
    value !== null && typeof value === "object" && !isPlainObject(value) && !isRef(value)
  return { terminal: atRef || underRef || opaque, value }
}

function keyedGetError(path: PathKey[], value: unknown): TypeError {
  const pathText = formatStorePath(path)
  const kind = terminalKind(value)
  const methodExample =
    value instanceof Map
      ? `${pathText}.get().get(key)`
      : value instanceof Set
        ? `${pathText}.get().has(value)`
        : `${pathText}.get()`
  return new TypeError(
    `[kiko store] ${pathText}.get(key) is not supported: ${pathText} is an opaque ${kind} terminal, not a ` +
      `store container. Call ${pathText}.get() first to take a snapshot, then use the collection's own ` +
      `methods (e.g. ${methodExample}), or replace the whole value with ` +
      `${pathText}.set(new ${kind}(...)).`,
  )
}

function keyedSetError(path: PathKey[], value: unknown): TypeError {
  const pathText = formatStorePath(path)
  const kind = terminalKind(value)
  const example =
    value instanceof Map
      ? `const next = new Map(${pathText}.get()); next.set(key, value); ${pathText}.set(next).`
      : value instanceof Set
        ? `const next = new Set(${pathText}.get()); next.add(value); ${pathText}.set(next).`
        : `const next = derive(${pathText}.get()); ${pathText}.set(next).`
  return new TypeError(
    `[kiko store] ${pathText}.set(key, value) is not supported on an opaque ${kind} terminal; ` +
      `${pathText}.set(next) replaces the whole value. Snapshot first and set the updated value: ${example}`,
  )
}

function getArgsError(path: PathKey[]): TypeError {
  const pathText = formatStorePath(path)
  return new TypeError(
    `[kiko store] ${pathText}.get() takes no arguments; it returns the whole snapshot. ` +
      `Read a child with ${pathText}.<field>.get(), or take the snapshot first and access it ` +
      `(e.g. ${pathText}.get()[0]).`,
  )
}

function setArityError(path: PathKey[]): TypeError {
  const pathText = formatStorePath(path)
  return new TypeError(
    `[kiko store] ${pathText}.set(value) takes exactly one argument (whole-value replacement); ` +
      `to update a nested field use ${pathText}.<field>.set(value).`,
  )
}

function createProxyNode<T>(context: StoreContext, path: PathKey[]): Store<T> {
  const trieNode = getTrieNode(context.signals, path, true)
  if (trieNode.proxy) return trieNode.proxy as Store<T>
  // Get-or-create the StoreSignal for THIS path directly off the (already
  // walked) trie node, instead of re-walking the trie via getSignal on every
  // access — get()/set()/signal/call previously did a second trie walk per
  // call; this keeps hot reads/writes to a single walk in the proxy get trap.
  function entrySignal<S>(): Signal.State<S> {
    if (!trieNode.entry) {
      const { value } = readPath(context.root, path)
      trieNode.entry = {
        path: path.slice(),
        signal: new StoreSignal(value, context, path.slice()) as Signal.State<unknown>,
      }
    }
    return trieNode.entry.signal as Signal.State<S>
  }
  /**
   * 读取当前值（订阅路径）：underRef 按引用透传不订阅；当前节点自身是 ref
   * 时订阅但返回原始引用；其余返回深冻结快照（保留对象身份）。
   */
  function readSnapshot(): unknown {
    const { value, underRef, isRef: atRef } = readPath(context.root, path)
    if (underRef) return value
    const current = entrySignal().get()
    if (!atRef && current !== null && typeof current === "object") deepFreeze(current)
    return current
  }
  // 箭头函数作为 callable target：没有非可配置的 `prototype`，因此 `ownKeys`
  // 可以安全地只返回数据键，`Object.keys(store)` 不会触发 Proxy invariant 错误。
  const node = new Proxy((() => {}) as unknown as StoreNode<T>, {
    get(_target, prop) {
      // Reactive-node brand: store nodes are accepted as signals/reactive
      // sources (JSX children/props, Show `when`, For `each`, watch helpers).
      if (prop === REACTIVE_NODE_BRAND) return true
      if (trieNode.detached) {
        if (prop === "get") return () => undefined
        if (prop === "set") {
          return (): void => {
            throw new TypeError(DETACHED_PROXY_MESSAGE)
          }
        }
        return undefined
      }
      if (prop === STORE_RAW) {
        return context.root
      }
      if (prop === "get") {
        return (...args: unknown[]): T => {
          if (args.length > 0) {
            const { terminal, value } = terminalAtPath(context, path)
            if (terminal) throw keyedGetError(path, value)
            throw getArgsError(path)
          }
          return readSnapshot() as T
        }
      }
      if (prop === "set") {
        return (...args: unknown[]): void => {
          if (args.length > 1) {
            const { terminal, value } = terminalAtPath(context, path)
            if (terminal) throw keyedSetError(path, value)
            throw setArityError(path)
          }
          const { underRef } = readPath(context.root, path)
          if (underRef) return
          setNodeValue(context, path, args[0])
        }
      }
      if (prop === "signal") {
        const { underRef } = readPath(context.root, path)
        if (underRef) return undefined
        return entrySignal<T>()
      }
      if (prop === "toJSON") {
        return () => readSnapshot()
      }
      if (prop === Symbol.iterator) {
        const value = readPath(context.root, path).value
        if (Array.isArray(value)) {
          return () => (readSnapshot() as unknown[])[Symbol.iterator]()
        }
        return undefined
      }
      if (prop === Symbol.toPrimitive) {
        // Honor the coercion hint: "number"/"default" yield a Number for
        // numeric values (so `store.a + 1 === 51`), "string" yields a String.
        return (hint: string): string | number => {
          const value = readPath(context.root, path).value
          if (hint === "string") return String(value)
          const num = Number(value)
          return Number.isNaN(num) ? String(value) : num
        }
      }
      if (prop === "toString" || prop === "valueOf") {
        return () => String(readPath(context.root, path).value)
      }
      // P3: method-style access. A native function on the underlying PLAIN
      // container value — e.g. `store.items.map(fn)` — is bound to a live read of
      // the container so it operates on the CURRENT value instead of silently
      // yielding a detached proxy node. Only when the container is a plain
      // object/array: opaque terminals (Date, class instances) and nested store
      // nodes must keep their proxy-node behavior (so `.set`/`.get` still work).
      if (typeof prop === "string") {
        const container = readPath(context.root, path).value
        if (isPlainObject(container)) {
          const childVal = readPath(context.root, [...path, prop]).value
          if (
            typeof childVal === "function" &&
            (childVal as unknown as Record<symbol, unknown>)[STORE_RAW] === undefined
          ) {
            if (Array.isArray(container) && MUTATING_ARRAY_METHODS.has(prop)) {
              // 数组原生 mutator 与不可变 store 模型冲突：无论此前是否读过
              // 快照，都统一明确拒绝（不能让行为取决于 get() 是否被调用过）。
              return (): never => {
                throw new TypeError(
                  `[kiko store] mutating array method "${prop}()" is not supported; ` +
                    `update the array via store.items.set([...]) instead`,
                )
              }
            }
            return (...args: unknown[]): unknown => {
              const live = readSnapshot() as Record<string, unknown>
              return (live[prop] as (...a: unknown[]) => unknown)(...args)
            }
          }
        }
      }
      // 拒绝内建探测：迭代器 / toStringTag 以及 thenable 协议。代理目标是
      // 可调用函数，未拦截时 `store.then` 返回可调用代理节点 → `await store`
      // 走 thenable 协议永不 resolve（挂起），`isPromiseLike(store)` 也误判为
      // true。用户数据仍可能以 symbol 为 key，必须走代理路径。
      if (
        prop === Symbol.asyncIterator ||
        prop === Symbol.toStringTag ||
        prop === "then" ||
        prop === "catch" ||
        prop === "finally"
      ) {
        return undefined
      }
      return createProxyNode(context, [...path, prop])
    },
    set(_target, prop) {
      const pathText = formatStorePath([...path, prop])
      throw new TypeError(
        `[kiko store] cannot assign directly to ${pathText}; ` +
          `use ${pathText}.set(value) or ${pathText}.signal.set(value) instead`,
      )
    },
    deleteProperty(_target, prop) {
      const targetText = formatStorePath([...path, prop])
      const parentText = formatStorePath(path)
      throw new TypeError(
        `[kiko store] delete ${targetText} is not supported; the store is immutable. ` +
          `Replace the parent value without that key instead: ${parentText}.set({ ...${parentText}.get() }) ` +
          `(for arrays use ${parentText}.set(${parentText}.get().filter(...))); for Map/Set take ` +
          `${parentText}.get() and pass the updated value to ${parentText}.set(new Map(...)) / set(new Set(...)).`,
      )
    },
    apply() {
      const { underRef } = readPath(context.root, path)
      if (underRef) return readPath(context.root, path).value
      return readSnapshot()
    },
    ownKeys() {
      const { value } = readPath(context.root, path)
      if (value === null || value === undefined || typeof value !== "object") return []
      return Reflect.ownKeys(value)
    },
    getOwnPropertyDescriptor(_target, prop) {
      const { value } = readPath(context.root, path)
      if (value === null || value === undefined || typeof value !== "object") return undefined
      const desc = Reflect.getOwnPropertyDescriptor(value, prop)
      if (!desc) return undefined
      desc.configurable = true
      // 嵌套对象/数组属性返回代理节点，避免把内部 raw 对象泄漏给调用方。
      if (
        "value" in desc &&
        desc.value !== null &&
        typeof desc.value === "object" &&
        isPlainObject(desc.value)
      ) {
        desc.value = createProxyNode(context, [...path, prop])
      }
      return desc
    },
    has(_target, prop) {
      if (prop === REACTIVE_NODE_BRAND) return true
      const { value } = readPath(context.root, path)
      if (value === null || value === undefined || typeof value !== "object") return false
      return prop in value
    },
  })
  trieNode.proxy = node as Store<unknown>
  return node as Store<T>
}

function setNodeValue(context: StoreContext, path: PathKey[], value: unknown): void {
  const { underRef } = readPath(context.root, path)
  if (underRef) return
  // 写许可检查在提交 root 之前：computed 内的 store 写入必须冷热一致地
  // 抛错且不留下“root 已改、子信号未同步”的半提交状态。
  assertSignalWriteAllowed()
  const parentPath = path.length > 0 ? path.slice(0, -1) : []
  const oldParent = path.length > 0 ? readPath(context.root, parentPath).value : undefined
  const oldArrayLength = Array.isArray(oldParent) ? oldParent.length : null
  const nextRoot = setValueAtPath(context.root, path, value)
  if (Object.is(context.root, nextRoot)) return
  context.root = nextRoot
  const affected = collectAffected(context.signals, path)
  // 数组索引越界写入 / length 截断扩展会改变 length 信号与受影响索引信号：
  // collectAffected 不含兄弟节点，这里补上父数组节点整棵子树的 entry。
  if (oldArrayLength !== null) {
    const newParent = readPath(context.root, parentPath).value
    if (Array.isArray(newParent) && newParent.length !== oldArrayLength) {
      const parentNode = getTrieNode(context.signals, parentPath, false)
      if (parentNode) affected.push(...collectSubtreeEntries(parentNode))
    }
  }
  const seen = new Set<Signal.State<unknown>>()
  for (const entry of affected) {
    if (seen.has(entry.signal as Signal.State<unknown>)) continue
    seen.add(entry.signal as Signal.State<unknown>)
    // raw set (not StoreSignal.set) so this does not re-enter setNodeValue
    rawSetSignal(entry.signal as Signal.State<unknown>, readPath(context.root, entry.path).value)
  }
  // S5: drop trie entries whose path is no longer reachable from the new
  // value (e.g. a dropped dynamic key like `store.byId[id]`) so their signals
  // can be reclaimed instead of leaking for the store's lifetime.
  const node = getTrieNode(context.signals, path, false)
  if (node) pruneSubtree(node, value, new WeakSet())
  // 数组 length 收缩后，超出新长度的索引条目也不可达：按新的父数组值再裁剪
  // 一次，让旧索引代理失效、不再泄漏信号。
  if (oldArrayLength !== null) {
    const newParent = readPath(context.root, parentPath).value
    if (
      Array.isArray(newParent) &&
      newParent.length !== oldArrayLength &&
      newParent.length < oldArrayLength
    ) {
      const parentNode = getTrieNode(context.signals, parentPath, false)
      if (parentNode) pruneSubtree(parentNode, newParent, new WeakSet())
    }
  }
}

export function createStore<T>(initialState: T): Store<T> {
  const context: StoreContext = {
    root: cloneStoreValue(initialState, new Map()),
    signals: { children: new Map() },
  }
  return createProxyNode<T>(context, [])
}
