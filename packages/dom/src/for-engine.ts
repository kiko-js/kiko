/**
 * For 的条目模型与重排引擎——flow.ts(客户端)与 hydrate.ts(水合更新)共用。
 *
 * 同一份条目模型(keyed:per-key state/accessor/idx;默认:身份条目)与同一份
 * 最小移动重排,保证客户端渲染和水合后的更新走完全一致的协调路径,消除
 * 两处手写逻辑的漂移。水合的「初次采纳」(逐游标消费现有节点)是 hydrate
 * 特有的,保留在 hydrate.ts,不在此模块。
 *
 * children 收到的 `item` / `index` 都是带 brand 的 `ReactiveAccessor`
 * (`createReactiveAccessor`):
 * - keyed:item 包装 per-key 的 computed,index 包装 per-key 的 State;
 * - 默认(身份):item 是原始值,index 是 per-entry 的 State(重排时更新)。
 * 既支持旧的调用写法 `item()` / `index()`,也能直接绑定 `{item}` / `{index}`
 * (isSignal 识别 brand,watchSignals 归一化为 .signal)。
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
import { assertUniqueForKeys, createReactiveAccessor } from "./reactive"
import type { ReactiveAccessor } from "./reactive"
import { defaultForKey } from "./shared"

/** keyed 条目:children 通过 accessor 读取,state 是 per-key 的真值源 */
export interface ForKeyEntry<T> {
  nodes: Node[]
  state: Signal.State<T>
  accessor: Signal.Computed<T>
  /** item 响应式 accessor:可调用(`item()`)、`.get()` 或直接绑定 `{item}`。 */
  item: ReactiveAccessor<T>
  idx: Signal.State<number>
  /** index 响应式 accessor:重排时通过 idx State 更新。 */
  index: ReactiveAccessor<number>
  /** 条目 children 求值建立的 owner 释放（条目移除时执行）。 */
  dispose?: () => void
}

/**
 * 默认(身份)条目:item 以值形态传给 children,index 仍是响应式 accessor,
 * 重排更新 idx 而不重建节点。
 */
export interface ForIdentityEntry {
  nodes: Node[]
  idx: Signal.State<number>
  indexAccessor: ReactiveAccessor<number>
  dispose?: () => void
}

export interface ForCoreOptions<T> {
  /** 分支锚点:重排以 marker 为插入基准 */
  marker: Node
  /**
   * children 渲染函数:keyed 传 `ReactiveAccessor<T>` item,默认(身份)传值
   * item;两者都传 `ReactiveAccessor<number>` index(签名在此保持宽松)。
   */
  children: (item: T | ReactiveAccessor<T>, index: ReactiveAccessor<number>) => unknown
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
  /** 默认身份条目表(key → entry) */
  identityEntries: Map<unknown, ForIdentityEntry>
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
  const idx = new Signal.State(index)
  return {
    nodes: [],
    state,
    accessor,
    item: createReactiveAccessor(() => accessor.get(), accessor),
    idx,
    index: createReactiveAccessor(() => idx.get(), idx),
  }
}

/**
 * 默认(身份)条目工厂:index 由 per-entry State 支撑,重排时只 set(新下标),
 * 因此 index 绑定无需重建 children 即可更新。renderNode 让水合采纳与客户端
 * 更新复用同一构造。
 */
function createIdentityEntry<T>(
  item: T,
  index: number,
  childFn: (item: T, index: ReactiveAccessor<number>) => unknown,
  renderNode: (value: unknown) => Node[],
): ForIdentityEntry {
  const idx = new Signal.State(index)
  const indexAccessor = createReactiveAccessor(() => idx.get(), idx)
  const { value: nodes, dispose } = runWithOwner(() => renderNode(childFn(item, indexAccessor)))
  return { nodes, idx, indexAccessor, dispose }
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
  /**
   * 重复身份条目(只在水合采纳 / full 中可能产生)不进 identityEntries 表,
   * 但仍持有节点与 owner,由这里兜底释放。
   */
  let extraIdentityEntries: ForIdentityEntry[] = []
  const disposeOwners = (owners: Iterable<() => void>): void => {
    for (const dispose of owners) dispose()
  }
  const core: ForCore<T> = {
    current: [],
    entries: new Map(),
    identityEntries: new Map(),

    keyed(list, getKey) {
      // keyed 的重复 key 是正确性错误(下一次更新会折叠条目):所有渲染器
      // (客户端更新、水合采纳、SSR)统一在入口用同一 helper 拒绝。
      assertUniqueForKeys(list, getKey)
      const parent = marker.parentNode
      const next: Node[] = []
      const nextEntries = new Map<unknown, ForKeyEntry<T>>()
      const childFn = children as (
        item: ReactiveAccessor<T>,
        index: ReactiveAccessor<number>,
      ) => unknown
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
            toNodes(childFn(entry.item, entry.index)),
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
      for (const entry of core.entries.values()) {
        dropped.push(entry.nodes)
        if (entry.dispose) droppedOwners.push(entry.dispose)
      }
      // 模式切换（identity → keyed）：旧身份条目的节点与 owner 也一并清理，
      // 不能只释放 owner——否则旧节点换出后绑定仍留在信号图上。
      for (const entry of core.identityEntries.values()) {
        dropped.push(entry.nodes)
        if (entry.dispose) droppedOwners.push(entry.dispose)
      }
      for (const entry of extraIdentityEntries) {
        dropped.push(entry.nodes)
        if (entry.dispose) droppedOwners.push(entry.dispose)
      }
      core.current = reconcileForList(parent, marker, core.current, next, dropped)
      core.entries = nextEntries
      core.identityEntries = new Map()
      extraIdentityEntries = []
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
      const nextIdentity = new Map<unknown, ForIdentityEntry>()
      const childFn = children as (item: T, index: ReactiveAccessor<number>) => unknown
      for (let i = 0; i < list.length; i++) {
        const item = list[i] as T
        const key = defaultForKey(item)
        const existing = core.identityEntries.get(key)
        if (existing) {
          // 身份不变但下标可能变化：更新 idx State 即可驱动 index 绑定，
          // children 不重跑、节点复用。
          existing.idx.set(i)
          nextIdentity.set(key, existing)
          for (const n of existing.nodes) next.push(n)
        } else {
          const entry = createIdentityEntry(item, i, childFn, toNodes)
          trackSnapshot(entry.nodes)
          nextIdentity.set(key, entry)
          for (const n of entry.nodes) next.push(n)
        }
      }
      const dropped: Node[][] = []
      const droppedOwners: Array<() => void> = []
      for (const [key, entry] of core.identityEntries) {
        if (!nextIdentity.has(key)) {
          dropped.push(entry.nodes)
          if (entry.dispose) droppedOwners.push(entry.dispose)
        }
      }
      for (const entry of extraIdentityEntries) {
        dropped.push(entry.nodes)
        if (entry.dispose) droppedOwners.push(entry.dispose)
      }
      // 模式切换（keyed → identity）：旧 keyed 条目的节点与 owner 一并释放
      for (const entry of core.entries.values()) {
        dropped.push(entry.nodes)
        if (entry.dispose) droppedOwners.push(entry.dispose)
      }
      core.current = reconcileForList(parent, marker, core.current, next, dropped)
      core.identityEntries = nextIdentity
      extraIdentityEntries = []
      core.entries = new Map()
      disposeOwners(droppedOwners)
    },

    full(list) {
      const next: Node[] = []
      const nextIdentity = new Map<unknown, ForIdentityEntry>()
      const nextExtra: ForIdentityEntry[] = []
      const childFn = children as (item: T, index: ReactiveAccessor<number>) => unknown
      for (let i = 0; i < list.length; i++) {
        const item = list[i] as T
        const entry = createIdentityEntry(item, i, childFn, toNodes)
        trackSnapshot(entry.nodes)
        const key = defaultForKey(item)
        // 重复身份在 full 里允许存在(整表重建);只把首个登记进表,其余进
        // extra 列表,供下一次 identity()/full()/dispose() 清理。
        if (!nextIdentity.has(key)) nextIdentity.set(key, entry)
        else nextExtra.push(entry)
        for (const n of entry.nodes) next.push(n)
      }
      // 旧条目节点全部拆除:core.current 覆盖当前挂载节点;旧条目数组一并
      // 清理/注销,避免 full 后残留过期快照。
      const dropped: Node[][] = [core.current]
      const droppedOwners: Array<() => void> = []
      for (const entry of core.entries.values()) {
        dropped.push(entry.nodes)
        if (entry.dispose) droppedOwners.push(entry.dispose)
      }
      for (const entry of core.identityEntries.values()) {
        dropped.push(entry.nodes)
        if (entry.dispose) droppedOwners.push(entry.dispose)
      }
      for (const entry of extraIdentityEntries) {
        dropped.push(entry.nodes)
        if (entry.dispose) droppedOwners.push(entry.dispose)
      }
      core.current = reconcileForList(marker.parentNode, marker, core.current, next, dropped)
      core.entries = new Map()
      core.identityEntries = nextIdentity
      extraIdentityEntries = nextExtra
      disposeOwners(droppedOwners)
    },

    adoptKeyed(list, getKey) {
      assertUniqueForKeys(list, getKey)
      const childFn = children as (
        item: ReactiveAccessor<T>,
        index: ReactiveAccessor<number>,
      ) => unknown
      const out: Node[] = []
      for (let i = 0; i < list.length; i++) {
        const item = list[i] as T
        const entry = createKeyedEntry(item, i)
        const { value: nodes, dispose } = runWithOwner(() =>
          renderNode(childFn(entry.item, entry.index)),
        )
        entry.nodes = nodes
        entry.dispose = dispose
        core.entries.set(getKey(item, i), entry)
        for (const n of entry.nodes) out.push(n)
      }
      core.current = out
    },

    adoptIdentity(list) {
      const childFn = children as (item: T, index: ReactiveAccessor<number>) => unknown
      const out: Node[] = []
      for (let i = 0; i < list.length; i++) {
        const item = list[i] as T
        const entry = createIdentityEntry(item, i, childFn, renderNode)
        // 重复身份只登记首个条目(游标必须逐项消费,无法回退整表重建);
        // 后续更新遇重复身份会回退全量重建
        const key = defaultForKey(item)
        if (!core.identityEntries.has(key)) core.identityEntries.set(key, entry)
        else extraIdentityEntries.push(entry)
        for (const n of entry.nodes) out.push(n)
      }
      core.current = out
    },

    dispose() {
      for (const n of core.current) cleanupWatchers(n)
      for (const entry of core.entries.values()) {
        if (entry.dispose) entry.dispose()
      }
      for (const entry of core.identityEntries.values()) {
        if (entry.dispose) entry.dispose()
      }
      for (const entry of extraIdentityEntries) {
        if (entry.dispose) entry.dispose()
      }
      core.current = []
      core.entries = new Map()
      core.identityEntries = new Map()
      extraIdentityEntries = []
    },
  }
  return core
}
