import { AsyncLocalStorage } from "node:async_hooks"

/**
 * 请求级错误收集作用域。
 *
 * router / dom 的错误上报会调用宿主 `globalThis.reportError`。Bun 的原生
 * `reportError` 会把错误当作未捕获异常处理（进程退出码 1，可能直接终止
 * 服务进程）；而 app 需要把 loader / 守卫 / head 错误变成 500 响应或
 * devtools 记录。这里把 `globalThis.reportError` 换成请求作用域调度器：
 * 请求内（AsyncLocalStorage 有值）收集到当前请求的 errors，请求外原样委托
 * 给安装前的宿主实现（保留宿主/测试的既有行为）。
 */
export interface RequestErrorScope {
  /** 当前请求内通过 globalThis.reportError 上报的错误（按发生顺序）。 */
  errors: unknown[]
}

const als = new AsyncLocalStorage<RequestErrorScope>()

type ReportErrorFn = (error: unknown) => void

let previousReportError: ReportErrorFn | undefined

function dispatchReportError(error: unknown): void {
  const scope = als.getStore()
  if (scope) {
    scope.errors.push(error)
    return
  }
  if (previousReportError) {
    try {
      previousReportError(error)
      return
    } catch {
      // 宿主上报失败时退回 console.error
    }
  }
  console.error(error)
}

/**
 * 安装请求级错误调度器（幂等；可重复调用）。每次安装都会保留当前的
 * `globalThis.reportError` 作为请求外兜底，因此测试/宿主在创建 handler 之前
 * 安装的 hooks 仍然生效。
 */
export function installReportErrorHook(): void {
  if (typeof globalThis === "undefined") return
  const g = globalThis as { reportError?: unknown }
  const current = g.reportError
  if (current === dispatchReportError) return
  previousReportError = typeof current === "function" ? (current as ReportErrorFn) : undefined
  try {
    g.reportError = dispatchReportError
  } catch {
    // 宿主不允许覆盖时退回原生上报；loader 错误仍由请求处理器包装捕获为 500。
  }
}

/** 在请求错误作用域内执行 fn（同步或异步；ALS 沿 await 链传播）。 */
export function runInErrorScope<T>(scope: RequestErrorScope, fn: () => T): T {
  return als.run(scope, fn)
}
