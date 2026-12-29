import { Signal } from "signal-polyfill"
import { effect } from "./effect"
import { onCleanup } from "./scope"
import { untrack } from "./scheduler"

/**
 * 异步数据的信号封装：把一次（或依赖驱动的多次）异步拉取映射为
 * `data` / `loading` / `error` 三个信号。
 *
 * `source` 为 getter：其中读取的信号依赖变化时自动重新拉取，并发安全
 * （旧请求的迟到结果不会覆盖新请求）。`initial` 在首次加载完成前作为
 * `data` 的初值。`source` 抛错会进入 `error` 态并结束 loading。
 *
 * 在 effect 或组件内创建时随作用域/组件 owner 自动 dispose（`onCleanup`）；
 * 其它顶层位置需手动调用 `dispose()`。`autoDispose: false` 可显式关闭这条
 * 自动释放（此时即使位于 effect / 组件内也必须手动 `dispose()`）。
 * 服务端渲染批次内 effect 不执行（见 `effect()`），因此默认不会在 SSR 渲染
 * 期间发起拉取；需要服务端数据时请在渲染外显式 `load()` 或使用手动模式。
 */
export interface ResourceOptions<T> {
  /** 首次加载完成前 `data` 的值 */
  initial?: T
  /** 依赖源 getter：其信号依赖变化时自动重新拉取 */
  source?: () => unknown
  /**
   * 手动模式：只关闭「自动监听 source 的 effect / 自动拉取」，改由调用方通过
   * `load()` / `refetch()` 显式驱动拉取。**不**影响归属释放：默认仍随所在
   * effect scope / 组件 owner 自动 `dispose()`（见 `autoDispose`）；在顶层
   * 创建时没有 owner，`onCleanup` 为 no-op，需要调用方自行 `dispose()`。
   * 路由 loader 需要在提交导航前等待结果、且不希望中间态提前暴露时使用。
   */
  manual?: boolean
  /**
   * 是否随所在 effect scope / 组件 owner 自动 `dispose()`（通过 `onCleanup`），
   * 默认 `true`；`manual: true` 时同样生效。`false` 时不登记清理，调用方必须
   * 自行 `dispose()`。在 effect / 组件之外创建时 `onCleanup` 是 no-op，此选项
   * 无实际影响。
   */
  autoDispose?: boolean
}

/** 传给 fetcher 的请求上下文：`signal` 在中止/新请求/refetch/dispose 时触发。 */
export interface ResourceFetchContext {
  readonly signal: AbortSignal
}

export interface Resource<T> {
  /** 当前数据（加载中为 initial / undefined） */
  data: Signal.State<T | undefined>
  /** 是否有请求在途 */
  loading: Signal.State<boolean>
  /** 最近一次错误；无错误为 null */
  error: Signal.State<unknown>
  /**
   * 执行一次拉取并返回本次结果承诺（错误仍经 `error` 信号暴露，不 reject）。
   * 显式传入 `source` 时使用该值，否则读取 `options.source`（若提供）。
   */
  load(source?: unknown): Promise<T | undefined>
  /** 手动重新拉取（使用当前 source 值） */
  refetch(): void
  /** 停止监听与在途请求 */
  dispose(): void
  /**
   * 当前（最近一次）拉取的完成承诺：resolve 为本次拉取的数据（错误经
   * `error` 信号暴露，不 reject）。用于需要在提交前等待数据的场景
   * （路由 loader 的阻塞语义），或搭配 `refetch()` 显式等待重拉。
   */
  readonly ready: Promise<T | undefined>
}

export function createResource<T>(
  fetcher: (source: unknown, context: ResourceFetchContext) => Promise<T>,
  options: ResourceOptions<T> = {},
): Resource<T> {
  const data = new Signal.State<T | undefined>(options.initial)
  const loading = new Signal.State<boolean>(!options.manual)
  const error = new Signal.State<unknown>(null)

  let seq = 0
  let disposed = false
  let controller: AbortController | null = null
  let currentRun: Promise<T | undefined> = Promise.resolve(undefined)
  async function run(sourceOverride?: unknown, hasSource = false): Promise<T | undefined> {
    if (disposed) return undefined
    const mySeq = ++seq
    // 新请求开始前中止上一笔在途请求（fetcher 可用 context.signal 取消）。
    controller?.abort()
    const ac = new AbortController()
    controller = ac
    loading.set(true)
    error.set(null)
    // source 在 run 内求值（而非调用点）：抛错时落入 error 态并复位
    // loading，而不是变成未处理的同步异常 / unhandled rejection。
    let source: unknown
    try {
      source = hasSource ? sourceOverride : options.source?.()
    } catch (err) {
      if (disposed || mySeq !== seq) return undefined
      error.set(err)
      loading.set(false)
      return undefined
    }
    try {
      // fetcher 在 untrack 内调用：它内部同步读取的信号不应成为本 effect 的
      // 依赖（否则 fetcher 里的任意读取都会触发整笔重新拉取）。source
      // getter 的读取发生在 untrack 之外，依赖仍然保留。
      const value = await untrack(() => fetcher(source, { signal: ac.signal }))
      if (disposed || mySeq !== seq) return undefined
      data.set(value)
      return value
    } catch (err) {
      if (disposed || mySeq !== seq) return undefined
      if (ac.signal.aborted) return undefined
      error.set(err)
      return undefined
    } finally {
      if (!disposed && mySeq === seq) loading.set(false)
    }
  }

  /** 启动一次拉取并同步登记为当前 `ready`（effect / load / refetch 共用）。 */
  function startRun(sourceOverride?: unknown, hasSource = false): Promise<T | undefined> {
    const promise = run(sourceOverride, hasSource)
    currentRun = promise
    return promise
  }

  /** 显式执行一次拉取：传入 source 时使用该值，否则走 options.source。 */
  function load(...args: [source?: unknown]): Promise<T | undefined> {
    return startRun(args[0], args.length > 0)
  }

  function refetch(): void {
    void startRun()
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    controller?.abort()
    controller = null
    // 在途请求的结果会被丢弃（disposed 守卫），但 loading 必须复位——
    // 否则界面永远停留在"加载中"。
    loading.set(false)
    stop()
  }

  // 手动模式不建自动 effect：由调用方显式 load()/refetch()。自动模式保持
  // 既有的 source 驱动语义。
  const stop = options.manual
    ? () => {}
    : effect(() => {
        void startRun()
      })
  if (options.autoDispose !== false) {
    // Inside an effect: dispose when the effect re-runs/disposes. Inside a
    // component (no effect scope): dispose with the component owner. Outside
    // both, onCleanup is a no-op. Applies to manual mode too: `manual` only
    // turns off auto-fetch/subscription, not ownership cleanup.
    onCleanup(dispose)
  }

  return {
    data,
    loading,
    error,
    load,
    refetch,
    dispose,
    get ready() {
      return currentRun
    },
  }
}
