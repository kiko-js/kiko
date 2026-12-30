import { Signal } from "signal-polyfill"
import { KIKO_HMR, type KikoHmrRegistry } from "./contract"
import { registerSignalPolyfill } from "./signal-instance"

registerSignalPolyfill(Signal)

/**
 * HMR 运行时（`@kikojs/hmr`）。与打包插件（`@kikojs/hmr/bun` / `@kikojs/hmr/vite`）配合，实现
 * React Fast Refresh 语义的热替换：
 *
 * - 插件把组件声明改写为 `installHmr().ref(moduleId, name, impl)` 的稳定包装，
 *   并注入 `beginModule` / `endModule` 与 `import.meta.hot` 粘合代码；
 * - 包装函数每次被 JSX 消费（realize）时记录一个实例：props、输出节点、
 *   组件体内创建的信号快照；
 * - 模块热更新后，实例用新实现 + 旧 props 重跑，新输出在原位换入，旧子树
 *   清理 watcher 后移除；
 * - 组件内部信号按「创建顺序 + 类型指纹」恢复旧值（与 hooks 顺序启发式
 *   同源的约定）；模块级信号按「模块 + 创建序」直接复用旧信号对象，身份
 *   与值都保留。
 *
 * 注册表通过 `globalThis[Symbol.for("kiko:hmr")]` 暴露为单例——`createSignal`
 * 的 HMR 钩子与插件注入代码不依赖具体某一份 @kikojs/dom 副本。
 * `render()` 的作用域钩子也经注册表（`beginRenderScope` / `endRenderScope`）
 * 暴露，DOM 核心因此无需静态 import `@kikojs/hmr`，生产构建可完整 DCE。
 *
 * 本包不依赖任何渲染器：操作 DOM 的原语由宿主经 `HmrDomAdapters` 注入。
 * `@kikojs/dom/hmr` 是 DOM 宿主的接线层（注入 + 安装）；其他渲染器或
 * 未来的 unplugin 适配器可提供自己的适配器。
 */

/** 宿主渲染器向 HMR 运行时注入的 DOM 原语。 */
export interface HmrDomAdapters {
  /** 组件输出 → 顶层节点列表（消解 lazy、拍平 Fragment）。 */
  resolveNodes(out: unknown): Node[]
  /** 递归清理子树上的 watcher/cleanup。 */
  cleanup(node: Node): void
  /** 作用域样式接纳：把节点挂入父级作用域。 */
  adopt(node: Node, parent: Node): void
  /** 组件重跑抛错时上报（避免热更新把异常吞掉）。 */
  report(err: unknown): void
  /** 延迟物化组件输出（kiko 里是 `KikoLazy`：组件体恰好执行一次）。 */
  defer(run: () => unknown): unknown
  /**
   * 在组件生命周期 owner 中执行 `run`，返回产物与释放函数。宿主不提供时
   * 组件体效果不归属任何 owner（旧行为）；DOM 宿主经 `@kikojs/dom/jsx-runtime`
   * 的 `runWithOwner` 接线。
   */
  runWithOwner?(run: () => unknown): { value: unknown; dispose: () => void }
  /**
   * 把组件 owner 的释放函数绑定到组件输出上（有节点则挂节点，空输出回退
   * 宿主当前 owner）。宿主不提供时由运行时在重跑/卸载时自行释放。
   */
  attachOwner?(out: unknown, dispose: () => void): void
}

let adapters: HmrDomAdapters | null = null

function dom(): HmrDomAdapters {
  if (!adapters) {
    throw new Error(
      "[kiko hmr] DOM adapters not installed — import the host wiring layer (e.g. `@kikojs/dom/hmr`) before using HMR",
    )
  }
  return adapters
}

/** 组件实现：`(props) => unknown`，props 不透明透传。 */
type Component = (props: Record<string, unknown>) => unknown
type Props = Record<string, unknown>

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { then?: unknown } | null)?.then === "function"
}

interface SignalSlot {
  kind: string
  signal: Signal.State<unknown>
}

interface Instance {
  moduleId: string
  name: string
  props: Props
  nodes: Node[]
  /** 本次实例体内创建的信号（按创建序），重跑时按序恢复值。 */
  signals: SignalSlot[]
  /** 组件输出的 owner 释放（热更新重跑/卸载时替换或执行）。 */
  ownerDispose: (() => void) | null
}

interface KeyEntry {
  impl: Component
  /** 本轮模块求值是否重新注册过；未注册说明组件已被删除。 */
  live: boolean
  instances: Instance[]
}

interface ModuleEntry {
  keys: Map<string, KeyEntry>
  fresh: boolean
  pending: boolean
  /**
   * 是否已经完成过一次模块求值（`endModule`）。用于区分「首次加载」与
   * 「模块热重求值」：只有后者才允许在模块体里 render() 时认领旧实例。
   */
  evaluated: boolean
}

interface InstanceScope {
  prev: SignalSlot[] | null
  index: number
  created: SignalSlot[]
}

interface ModuleScope {
  moduleId: string
  index: number
}

const modules = new Map<string, ModuleEntry>()
const moduleSignals = new Map<string, Signal.State<unknown>>()
let instanceScope: InstanceScope | null = null
let moduleScope: ModuleScope | null = null
const scheduled = new Set<string>()

function kindOf(value: unknown): string {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  return typeof value
}

function moduleEntry(moduleId: string): ModuleEntry {
  let m = modules.get(moduleId)
  if (!m) {
    m = { keys: new Map(), fresh: false, pending: false, evaluated: false }
    modules.set(moduleId, m)
  }
  return m
}

/** 组件输出 → 顶层节点列表（消解与拍平由宿主适配器完成）。 */
function recordNodes(out: unknown): Node[] {
  return dom().resolveNodes(out)
}

/**
 * 在组件 owner 中执行一次组件体并记录其输出节点。实现在宿主提供了
 * owner 适配器时把组件体与节点物化放在同一作用域（输出节点上的 watcher
 * 与组件体 effect 同一生命周期）；组件返回 Promise 时 owner 交还调用方。
 */
function invokeInstance(run: () => unknown): {
  out: unknown
  promise: boolean
  nodes: Node[]
  dispose: (() => void) | null
} {
  let out: unknown
  let nodes: Node[] = []
  const invoke = (): unknown => {
    out = run()
    if (isPromiseLike(out)) return out
    nodes = recordNodes(out)
    return out
  }
  const scoped = dom().runWithOwner
  if (!scoped) {
    invoke()
    return { out, promise: false, nodes, dispose: null }
  }
  const { value, dispose } = scoped(invoke)
  const promise = isPromiseLike(value)
  if (promise) {
    // 异步组件：输出在 Promise 决出后才会物化/插入。把 owner 交给解析结果，
    // 解析后其中的组件副作用仍随节点回收（否则这个 owner 无人持有）。
    Promise.resolve(value).then(
      resolved => {
        if (!isPromiseLike(resolved)) dom().attachOwner?.(resolved, dispose)
      },
      () => {
        // 异步组件 reject：解析出的节点永远不会出现，owner 若不释放，
        // 组件体里在 await 前创建的 effect / onCleanup 会永久留在信号图里。
        dispose?.()
      },
    )
  } else {
    dom().attachOwner?.(value, dispose)
  }
  return { out: value, promise, nodes, dispose }
}

function runUnderInstance(inst: Instance, run: () => unknown): unknown {
  const scope: InstanceScope = { prev: inst.signals, index: 0, created: [] }
  const outer = instanceScope
  instanceScope = scope
  try {
    return run()
  } finally {
    instanceScope = outer
    inst.signals = scope.created
  }
}

/** 本轮更新批次内已被父级 remount 认领的实例：跳过独立 remount。 */
const claimed = new Set<Instance>()
let updating = false
/** 正在热重求值（曾经求值过、再次 beginModule）的模块：其中的 render() 可认领旧实例。 */
const hotEvaluating = new Set<string>()
/** performUpdate 批次深度。 */
let updateBatchDepth = 0
let claimWaveTimer: ReturnType<typeof setTimeout> | null = null
/** render() 物化期间声明的容器：认领只作用于同一容器内的旧实例。 */
let renderContainer: Element | null = null
/** performUpdate 驱动的 remount 深度：此上下文中的 realize 允许认领。 */
let remountDepth = 0

/**
 * `updating` 的唯一判定：只在 performUpdate 批次内，或热重求值窗口内为真。
 * 首次加载的 beginModule 不置位——否则 updating 会一直为 true，后续全新
 * render 到同一容器时就会认领旧实例（状态泄漏）。
 */
function syncUpdating(): void {
  updating = updateBatchDepth > 0 || hotEvaluating.size > 0
}

function cancelClaimCleanup(): void {
  if (claimWaveTimer !== null) {
    clearTimeout(claimWaveTimer)
    claimWaveTimer = null
  }
}

/**
 * 没有活跃批次 / 热求值时，claimed 只可能残留于「入口模块热重求值后没有
 * 随后更新通知」的场景（模块体没有 accept 回调）。延迟一个宏任务清掉，
 * 让正常路径下随后排队的 performUpdate 微任务先消费掉它们。
 */
function scheduleClaimCleanup(): void {
  if (updateBatchDepth > 0 || hotEvaluating.size > 0) return
  cancelClaimCleanup()
  claimWaveTimer = setTimeout(() => {
    claimWaveTimer = null
    if (updateBatchDepth === 0 && hotEvaluating.size === 0 && scheduled.size === 0) claimed.clear()
  }, 0)
}

/** 一次批次或热求值结束：syncing 后若不再有活跃上下文，安排 claimed 清理。 */
function settleUpdateContext(): void {
  syncUpdating()
  if (updateBatchDepth === 0 && hotEvaluating.size === 0) scheduleClaimCleanup()
}

/**
 * 无法热替换时的兜底：请求整页 reload。浏览器 / DOM 宿主里直接调用
 * `location.reload()`；非浏览器宿主没有 location 时退化为告警。
 */
function requestReload(reason: string): void {
  const location = (globalThis as { location?: { reload?: () => void } }).location
  if (typeof location?.reload === "function") {
    location.reload()
    return
  }
  console.warn(`[kiko hmr] ${reason}; reload required`)
}

/**
 * render() 在物化根节点前调用（见 render.ts）。入口模块重求值会重跑
 * render——实例认领必须只作用于同一容器内的旧实例，否则一次全新的
 * render 会把别的渲染树（或测试里残留的旧容器）中的实例抢走。
 */
export function beginRenderScope(container: Element): void {
  renderContainer = container
}

export function endRenderScope(): void {
  renderContainer = null
}

/**
 * 父级 remount 会用新 JSX 重新 realize 子组件——若创建新实例，子组件内部
 * 信号（useState 等价物）就丢了。更新批次内改为按创建序认领同 key 的现存
 * 实例：沿用其记录（信号快照恢复旧值），用新 props 重跑。与 hooks 顺序
 * 启发式同源的约定：同一组件槽位的创建顺序须稳定。
 *
 * 可认领条件：
 * - 节点仍连接在文档中（初始渲染时同 key 前一个槽位尚未挂载，不能被抢）；
 * - 处于 render 作用域时，必须位于同一容器内（全新 render 不抢其他树）。
 */
function claimInstance(mod: ModuleEntry, name: string): Instance | null {
  for (const inst of mod.keys.get(name)?.instances ?? []) {
    if (claimed.has(inst)) continue
    if (!inst.nodes.some(n => n.isConnected)) continue
    // 认领上下文门槛：render 作用域内（同容器）或 performUpdate 驱动的
    // remount。jsx() 构造期的急切物化两者皆非——那时无法知道新树的去处，
    // 认领只会误伤别的渲染树的实例。
    if (renderContainer === null && remountDepth === 0) continue
    if (renderContainer && !inst.nodes.some(n => renderContainer?.contains(n))) continue
    claimed.add(inst)
    return inst
  }
  return null
}

function realize(
  mod: ModuleEntry,
  moduleId: string,
  name: string,
  impl: Component,
  props: Props,
): unknown {
  // 包装闭包可能来自热更新前那次求值：始终优先取注册表里的当前实现。
  const current = mod.keys.get(name)?.impl ?? impl
  if (updating) {
    const claimedInst = claimInstance(mod, name)
    if (claimedInst) {
      claimedInst.props = props
      const { out, promise, nodes, dispose } = invokeInstance(() =>
        runUnderInstance(claimedInst, () => current(props)),
      )
      if (promise) return out
      claimedInst.ownerDispose?.()
      claimedInst.ownerDispose = dispose
      claimedInst.nodes = nodes
      return out
    }
  }
  const inst: Instance = {
    moduleId,
    name,
    props,
    nodes: [],
    signals: [],
    ownerDispose: null,
  }
  const { out, promise, nodes, dispose } = invokeInstance(() =>
    runUnderInstance(inst, () => current(props)),
  )
  inst.ownerDispose = dispose
  // 异步组件也登记实例（初始无节点）：解析完成后补记节点，否则它既不能被
  // 认领（父级 remount 复用实例），更新批次里也无从找到并原位换入。
  if (promise) {
    Promise.resolve(out).then(
      resolved => {
        if (isPromiseLike(resolved)) return
        inst.nodes = recordNodes(resolved)
      },
      () => {},
    )
    mod.keys.get(name)?.instances.push(inst)
    return out
  }
  inst.nodes = nodes
  mod.keys.get(name)?.instances.push(inst)
  return out
}

/**
 * 原位换入新输出。先把仍挂在旧父节点上的旧节点整体摘下（不清理——被复用的
 * 节点稍后会随新树重新插回），再按序插入新节点，最后只对被淘汰的旧节点做
 * watcher/cleanup 清理。被复用节点（props.children）经由 realizeMemo 天然
 * 身份不变，摘下再插回即可保持状态。
 */
function remountInstance(mod: ModuleEntry, inst: Instance): void {
  const entry = mod.keys.get(inst.name)
  if (!entry) return
  let invoked: ReturnType<typeof invokeInstance>
  remountDepth++
  try {
    invoked = invokeInstance(() => runUnderInstance(inst, () => entry.impl(inst.props)))
  } catch (err) {
    dom().report(err)
    return
  } finally {
    remountDepth--
  }
  if (invoked.promise) {
    // 异步组件：等新实现解析出节点后再原位换入；解析失败则保留旧 UI 并
    // 上报（新 owner 释放，避免泄漏）。旧节点在新内容到达前保持可见。
    const old = inst.nodes
    const last = old[old.length - 1] as Node | undefined
    const parent = last ? last.parentNode : undefined
    Promise.resolve(invoked.out).then(
      resolved => {
        if (isPromiseLike(resolved)) {
          invoked.dispose?.()
          return
        }
        const next = recordNodes(resolved)
        if (!parent) {
          for (const n of next) dom().cleanup(n)
          invoked.dispose?.()
          return
        }
        const endRef = last?.nextSibling ?? null
        for (const n of old) {
          if (n.parentNode === parent) parent.removeChild(n)
        }
        for (const n of next) {
          dom().adopt(n, parent)
          parent.insertBefore(n, endRef)
        }
        const nextSet = new Set(next)
        for (const n of old) {
          if (nextSet.has(n)) continue
          n.parentNode?.removeChild(n)
          dom().cleanup(n)
        }
        const oldOwner = inst.ownerDispose
        inst.ownerDispose = invoked.dispose
        oldOwner?.()
        inst.nodes = next
      },
      err => {
        dom().report(err)
        invoked.dispose?.()
      },
    )
    return
  }
  const next = invoked.nodes
  const old = inst.nodes
  const last = old[old.length - 1] as Node | undefined
  const parent = last ? last.parentNode : undefined
  if (!parent) {
    // 旧节点已整体脱离文档（如被保留的隐藏分支）：无法原位换入，丢弃本次
    // 渲染，保留旧节点身份（重挂载后显示旧 UI 的已知局限）。
    for (const n of next) dom().cleanup(n)
    invoked.dispose?.()
    return
  }
  const nextSet = new Set(next)
  const endRef = last?.nextSibling ?? null
  for (const n of old) {
    if (n.parentNode === parent) parent.removeChild(n)
  }
  for (const n of next) {
    dom().adopt(n, parent)
    parent.insertBefore(n, endRef)
  }
  for (const n of old) {
    if (nextSet.has(n)) continue
    n.parentNode?.removeChild(n)
    dom().cleanup(n)
  }
  const oldOwner = inst.ownerDispose
  inst.ownerDispose = invoked.dispose
  oldOwner?.()
  inst.nodes = next
}

function unmountInstance(inst: Instance): void {
  inst.ownerDispose?.()
  inst.ownerDispose = null
  for (const n of inst.nodes) {
    n.parentNode?.removeChild(n)
    dom().cleanup(n)
  }
  inst.nodes = []
}

function performUpdate(moduleId: string): void {
  scheduled.delete(moduleId)
  cancelClaimCleanup()
  updateBatchDepth++
  syncUpdating()
  try {
    const mod = modules.get(moduleId)
    if (!mod) {
      // 更新通知指向一个从未注册过的模块：热替换无法完成，兜底整页 reload。
      requestReload(`unknown module update: ${moduleId}`)
      return
    }
    for (const [name, entry] of mod.keys) {
      if (!entry.live) {
        // 组件在本次模块求值中消失：卸载其实例并删除注册项
        for (const inst of entry.instances) unmountInstance(inst)
        mod.keys.delete(name)
        continue
      }
      for (const inst of [...entry.instances]) {
        // 已被父级 remount 认领的实例：记录已指向新树，无需独立换入
        if (claimed.has(inst)) continue
        remountInstance(mod, inst)
      }
    }
  } finally {
    updateBatchDepth--
    // 批次（所有排队模块）结束才清空认领集
    if (updateBatchDepth === 0 && scheduled.size === 0) {
      syncUpdating()
      // 还有热求值窗口时保留 claimed（同一波次），否则立即清空。
      if (hotEvaluating.size === 0) claimed.clear()
    } else {
      syncUpdating()
    }
  }
}

/** 微任务批处理：同一次更新的多次通知（如多个模块同批）合并去重。 */
function scheduleUpdate(moduleId: string): void {
  if (scheduled.has(moduleId)) return
  scheduled.add(moduleId)
  queueMicrotask(() => performUpdate(moduleId))
}

const registry: KikoHmrRegistry = {
  beginRenderScope(container) {
    // dom 核心在 dev 路径经全局注册表调用这里（生产构建被 DCE）；实现与
    // 具名导出共用同一份模块级 renderContainer。
    beginRenderScope(container)
  },

  endRenderScope() {
    endRenderScope()
  },

  beginModule(moduleId) {
    // 只有「曾经求值过的模块再次求值」才是热重求值：入口模块求值中的
    // render() 重渲染必须能认领现存实例，否则入口热更新会丢失全部组件
    // 状态。首次加载不能开启认领窗口，否则后续全新 render 会抢走旧实例
    // （updating 一旦置位却只在 performUpdate 里复位，就会永久泄漏）。
    const mod = moduleEntry(moduleId)
    const reEvaluate = mod.evaluated
    if (reEvaluate) {
      hotEvaluating.add(moduleId)
      syncUpdating()
    }
    mod.fresh = false
    for (const entry of mod.keys.values()) entry.live = false
    moduleScope = { moduleId, index: 0 }
    // 模块体是同步求值的：显式 endModule 之外，微任务兜底清除作用域，
    // 防止求值中途抛错后作用域 / 认领窗口泄漏到后续的信号创建与渲染。
    queueMicrotask(() => {
      if (moduleScope?.moduleId === moduleId) {
        moduleScope = null
        if (hotEvaluating.delete(moduleId)) settleUpdateContext()
      }
    })
  },

  endModule(moduleId) {
    if (moduleScope?.moduleId === moduleId) moduleScope = null
    const mod = modules.get(moduleId)
    if (!mod) return
    mod.fresh = true
    mod.evaluated = true
    // 首次加载时 hotEvaluating 里没有该模块，这里是 no-op；热重求值则
    // 结束认领窗口，但 claimed 要留到随后到达的模块更新批次消费。
    if (hotEvaluating.delete(moduleId)) settleUpdateContext()
    if (mod.pending) {
      mod.pending = false
      scheduleUpdate(moduleId)
    }
  },

  ref(moduleId, name, impl) {
    const mod = moduleEntry(moduleId)
    const entry: KeyEntry = { impl: impl as Component, live: true, instances: [] }
    // 重复注册（同名组件在同一模块出现两次等异常情况）时保留旧实例
    const existing = mod.keys.get(name)
    if (existing) entry.instances = existing.instances
    mod.keys.set(name, entry)
    return (props: Props) =>
      dom().defer(() => realize(mod, moduleId, name, mod.keys.get(name)?.impl ?? entry.impl, props))
  },

  moduleUpdated(moduleId) {
    const mod = modules.get(moduleId)
    if (!mod) {
      // 未注册模块（如纯工具模块）：无法原位热替换，整页 reload 兜底。
      requestReload(`unknown module update: ${moduleId}`)
      return
    }
    if (mod.fresh) {
      scheduleUpdate(moduleId)
    } else {
      // 更新事件先于模块重求值到达（理论上不应发生）：挂起，待 endModule 补触发
      mod.pending = true
    }
  },

  takeSignal(initial) {
    if (instanceScope) {
      const idx = instanceScope.index++
      const prev = instanceScope.prev?.[idx]
      const kind = kindOf(initial)
      const sig =
        prev && prev.kind === kind ? new Signal.State(prev.signal.get()) : new Signal.State(initial)
      instanceScope.created.push({ kind, signal: sig })
      return sig
    }
    if (moduleScope) {
      const key = `${moduleScope.moduleId}#${moduleScope.index++}`
      let sig = moduleSignals.get(key)
      if (!sig) {
        sig = new Signal.State(initial)
        moduleSignals.set(key, sig)
      }
      return sig
    }
    return null
  },
}

/**
 * 安装（幂等）并返回全局唯一的 HMR 注册表。首次传入宿主适配器完成接线；
 * 后续调用可省略（适配器已就位）。宿主接线层（如 `@kikojs/dom/hmr`）负责传入。
 */
export function installHmr(host?: HmrDomAdapters): KikoHmrRegistry {
  if (host) adapters = host
  const g = globalThis as Record<symbol, unknown>
  const existing = g[KIKO_HMR] as KikoHmrRegistry | undefined
  if (existing) return existing
  g[KIKO_HMR] = registry
  return registry
}
