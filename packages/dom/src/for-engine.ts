/**
 * For 的条目模型与重排引擎——flow.ts(客户端)与 hydrate.ts(水合更新)共用。
 *
 * 同一份条目模型(keyed:per-key state/accessor/idx;默认:条目身份 Map)与
 * 同一份最小移动重排,保证客户端渲染和水合后的更新走完全一致的协调路径,
 * 消除两处手写逻辑的漂移。水合的「初次采纳」(逐游标消费现有节点)是
 * hydrate 特有的,保留在 hydrate.ts,不在此模块。
 */
import { Signal } from "signal-polyfill"
import { runWithOwner } from "./owner"
import {
  applyScopeRoots,
  cleanupWatchers,
  syncSnapshots,
  toNodes,
  trackSnapshot,
  untrackSnapshot,
} from "./jsx-runtime"
import { defaultForKey } from "./shared"

/** keyed 条目:children 通过 accessor 读取,state 是 per-key 的真值源 */
export interface ForKeyEntry<T> {
  nodes: Node[]
  state: Signal.State<T>
  accessor: Signal.Computed<T>
  idx: Signal.State<number>
  /** 条目 children 求值建立的 owner 释放（条目移除时执行）。 */
  dispose?: () => void
}

export interface ForCoreOptions<T> {
  /** 分支锚点:重排以 marker 为插入基准 */
  marker: Node
  /** children 渲染函数(keyed 传 accessor、默认传值,签名在此保持宽松) */
  children: (item: T | (() => T), index: () => number) => unknown
  /**
   * 节点物化钩子:客户端 toNodes;水合传 hydrateValue(逐游标消费现有节点)。
   * adopt* 方法走它,更新方法始终走 toNodes(存活节点复用,只物化新条目)。
   */
  render?: (value: unknown) => Node[]
}

export interface ForCore<T> {
  /** 当前挂在 marker 之后的节点(宿主 cleanup 时逐个拆除) */
  current: Node[]
  /** keyed 条目表(key → entry) */
  entries: Map<unknown, ForKeyEntry<T>>
  /** 默认身份条目表(key → 节点数组;水合采纳阶段直接写入) */
  plain: Map<unknown, Node[]>
  /** keyed 更新:存活 key 更新 state/idx 并复用节点,dropped 拆除 */
  keyed(list: readonly T[], getKey: (item: T, index: number) => unknown): void
  /** 默认身份 keying:key = 条目本身(SameValueZero),重复条目回退整表重建 */
  identity(list: readonly T[]): void
  /** 整表重建:children 全量重跑,节点全换 */
  full(list: readonly T[]): void
  /** 水合初次采纳(keyed):逐项建条目 + 物化钩子消费现有节点,不做重排 */
  adoptKeyed(list: readonly T[], getKey: (item: T, index: number) => unknown): void
  /** 水合初次采纳(默认身份):游标必须逐项消费,重复身份只登记首个条目 */
  adoptIdentity(list: readonly T[]): void
  /** 拆除全部节点并清空条目状态(宿主 cleanup) */
  dispose(): void
}

/** keyed 条目工厂:keyed() 新建与水合采纳共用同一构造(条目模型单一来源) */
function createKeyedEntry<T>(item: T, index: number): ForKeyEntry<T> {
  const state = new Signal.State<T>(item)
  const accessor = new Signal.Computed<T>(() => state.get())
  return { nodes: [], state, accessor, idx: new Signal.State(index) }
}

/**
 * 最小移动重排(SolidJS-style):先拆除 dropped 节点,移除不再存活的节点,
 * 存活节点按 `next` 顺序以单次后向插入锚定到 marker。
 */
/** reconcileForList 的存活检查集合(模块级复用,见函数内注释) */
const keepSet = new Set<Node>()

function reconcileForList(
  parent: Node | null,
  marker: Node,
  currentNodes: Node[],
  next: Node[],
  droppedNodes: Node[][],
): Node[] {
  // 稳态热路径:复用模块级 Set 避免 per-update 分配(千级列表每次更新
  // 一个 Set 是主要 GC churn 之一)。构建到消费之间无用户代码运行,
  // 用完即清,无重入风险。
  for (const nodes of droppedNodes) {
    for (const n of nodes) cleanupWatchers(n)
    untrackSnapshot(nodes)
  }
  // 外层展平快照持有本表全部节点:先补丁(去 dropped、入新节点、更新顺序),
  // 外层后续换出的 removeChild 才不会踩到脱离节点、也不会漏掉新条目
  syncSnapshots(currentNodes, next, marker)
  if (!parent) {
    untrackSnapshot(currentNodes)
    trackSnapshot(next)
    return next
  }
  keepSet.clear()
  for (const n of next) keepSet.add(n)
  for (const n of currentNodes) {
    if (!keepSet.has(n)) parent.removeChild(n)
  }
  keepSet.clear()
  let ref: Node = marker
  for (let i = next.length - 1; i >= 0; i--) {
    const node = next[i] as Node
    if (node.nextSibling !== ref) parent.insertBefore(node, ref)
    applyScopeRoots(node, parent)
    ref = node
  }
  untrackSnapshot(currentNodes)
  trackSnapshot(next)
  return next
}

export function createForCore<T>(opts: ForCoreOptions<T>): ForCore<T> {
  const { marker, children } = opts
  const renderNode = opts.render ?? toNodes
  /** 默认身份条目的 owner 释放（key → dispose）。 */
  let plainOwners = new Map<unknown, () => void>()
  /** 重复身份条目未进 plain 表（仅首项登记）的 owner，宿主清理时兜底。 */
  let extraOwners: Array<() => void> = []
  const disposeOwners = (owners: Iterable<() => void>): void => {
    for (const dispose of owners) dispose()
  }
  const core: ForCore<T> = {
    current: [],
    entries: new Map(),
    plain: new Map(),

    keyed(list, getKey) {
      const parent = marker.parentNode
      const next: Node[] = []
      const nextEntries = new Map<unknown, ForKeyEntry<T>>()
      const childFn = children as (item: () => T, index: () => number) => unknown
      for (let i = 0; i < list.length; i++) {
        const item = list[i] as T
        const key = getKey(item, i)
        const existing = core.entries.get(key)
        if (existing) {
          existing.state.set(item)
          existing.idx.set(i)
          core.entries.delete(key)
          nextEntries.set(key, existing)
          for (const n of existing.nodes) next.push(n)
        } else {
          const entry = createKeyedEntry(item, i)
          // 函数 children 在微任务（signal 更新）里执行，此时没有活跃的
          // 组件 owner；条目自建 owner 兜住“返回 null 的子组件”，
          // 条目移除（dropped）时释放，不能立即销毁也不应泄漏。
          const { value: nodes, dispose } = runWithOwner(() =>
            toNodes(
              childFn(
                () => entry.accessor.get(),
                () => entry.idx.get(),
              ),
            ),
          )
          entry.nodes = nodes
          entry.dispose = dispose
          // 条目节点数组独立登记:条目内嵌套控制流换出时,dropped 清理与
          // 外层快照补丁都要拿到最新的节点集合
          trackSnapshot(entry.nodes)
          nextEntries.set(key, entry)
          for (const n of entry.nodes) next.push(n)
        }
      }
      const dropped: Node[][] = []
      const droppedOwners: Array<() => void> = []
      for (const entry of core.entries.values()) dropped.push(entry.nodes)
      for (const entry of core.entries.values()) {
        if (entry.dispose) droppedOwners.push(entry.dispose)
      }
      // 模式切换（identity → keyed）：旧 plain 条目的 watcher 也一并清理，
      // 不能只释放 owner——否则旧节点换出后绑定仍留在信号图上。
      for (const nodes of core.plain.values()) dropped.push(nodes)
      // 模式切换（identity → keyed）：旧 plain 条目的 owner 也一并释放
      droppedOwners.push(...plainOwners.values(), ...extraOwners)
      core.current = reconcileForList(parent, marker, core.current, next, dropped)
      core.entries = nextEntries
      core.plain = new Map()
      plainOwners = new Map()
      extraOwners = []
      disposeOwners(droppedOwners)
    },

    identity(list) {
      // 先扫键再物化:重复身份直接回退全量重建。若边物化边检测,
      // break 前已 toNodes 的节点(已注册 watcher)会既不进缓存也不进
      // dropped,成为孤儿泄漏。
      const seen = new Set<unknown>()
      for (let i = 0; i < list.length; i++) {
        const key = defaultForKey(list[i] as T)
        if (seen.has(key)) {
          core.full(list)
          return
        }
        seen.add(key)
      }
      const parent = marker.parentNode
      const next: Node[] = []
      const nextPlain = new Map<unknown, Node[]>()
      const nextPlainOwners = new Map<unknown, () => void>()
      const childFn = children as (item: T, index: () => number) => unknown
      for (let i = 0; i < list.length; i++) {
        const item = list[i] as T
        const key = defaultForKey(item)
        const existing = core.plain.get(key)
        if (existing) {
          nextPlain.set(key, existing)
          const owner = plainOwners.get(key)
          if (owner) nextPlainOwners.set(key, owner)
          for (const n of existing) next.push(n)
        } else {
          const { value: nodes, dispose } = runWithOwner(() => toNodes(childFn(item, () => i)))
          trackSnapshot(nodes)
          nextPlain.set(key, nodes)
          nextPlainOwners.set(key, dispose)
          for (const n of nodes) next.push(n)
        }
      }
      const dropped: Node[][] = []
      const droppedOwners: Array<() => void> = []
      for (const [key, nodes] of core.plain) {
        if (!nextPlain.has(key)) {
          dropped.push(nodes)
          const owner = plainOwners.get(key)
          if (owner) droppedOwners.push(owner)
        }
      }
      // 模式切换（keyed → identity）：旧 keyed 条目的 owner 一并释放
      for (const entry of core.entries.values()) {
        dropped.push(entry.nodes)
        if (entry.dispose) droppedOwners.push(entry.dispose)
      }
      droppedOwners.push(...extraOwners)
      core.current = reconcileForList(parent, marker, core.current, next, dropped)
      core.plain = nextPlain
      core.entries = new Map()
      plainOwners = nextPlainOwners
      extraOwners = []
      disposeOwners(droppedOwners)
    },

    full(list) {
      const next: Node[] = []
      const nextOwners: Array<() => void> = []
      const childFn = children as (item: T, index: () => number) => unknown
      for (let i = 0; i < list.length; i++) {
        const { value: nodes, dispose } = runWithOwner(() =>
          toNodes(childFn(list[i] as T, () => i)),
        )
        nextOwners.push(dispose)
        for (const n of nodes) next.push(n)
      }
      const droppedOwners: Array<() => void> = [...plainOwners.values(), ...extraOwners]
      for (const entry of core.entries.values()) {
        if (entry.dispose) droppedOwners.push(entry.dispose)
      }
      core.current = reconcileForList(marker.parentNode, marker, core.current, next, [core.current])
      core.entries = new Map()
      core.plain = new Map()
      plainOwners = new Map()
      extraOwners = nextOwners
      disposeOwners(droppedOwners)
    },

    adoptKeyed(list, getKey) {
      const childFn = children as (item: () => T, index: () => number) => unknown
      const out: Node[] = []
      for (let i = 0; i < list.length; i++) {
        const item = list[i] as T
        const entry = createKeyedEntry(item, i)
        const { value: nodes, dispose } = runWithOwner(() =>
          renderNode(
            childFn(
              () => entry.accessor.get(),
              () => entry.idx.get(),
            ),
          ),
        )
        entry.nodes = nodes
        entry.dispose = dispose
        core.entries.set(getKey(item, i), entry)
        for (const n of entry.nodes) out.push(n)
      }
      core.current = out
    },

    adoptIdentity(list) {
      const childFn = children as (item: T, index: () => number) => unknown
      const out: Node[] = []
      for (let i = 0; i < list.length; i++) {
        const item = list[i] as T
        const { value: nodes, dispose } = runWithOwner(() => renderNode(childFn(item, () => i)))
        // 重复身份只登记首个条目(游标必须逐项消费,无法回退整表重建);
        // 后续更新遇重复身份会回退全量重建
        if (!core.plain.has(defaultForKey(item))) {
          core.plain.set(defaultForKey(item), nodes)
          plainOwners.set(defaultForKey(item), dispose)
        } else {
          extraOwners.push(dispose)
        }
        for (const n of nodes) out.push(n)
      }
      core.current = out
    },

    dispose() {
      for (const n of core.current) cleanupWatchers(n)
      for (const entry of core.entries.values()) {
        if (entry.dispose) entry.dispose()
      }
      disposeOwners(plainOwners.values())
      disposeOwners(extraOwners)
      core.current = []
      core.entries = new Map()
      core.plain = new Map()
      plainOwners = new Map()
      extraOwners = []
    },
  }
  return core
}
