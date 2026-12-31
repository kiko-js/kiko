import type { Signal } from "signal-polyfill"
import type { Router } from "./types"

// 内部状态登记（不进入公开 Router 接口）：
// Outlet 在初始 loader / 函数 head 尚未落定时暂缓渲染路由组件，保证组件
// 首次执行时数据已经就绪（组件函数只执行一次）。
const dataWaitSignals = new WeakMap<Router, Signal.State<boolean>>()

export function setRouterDataWait(router: Router, signal: Signal.State<boolean>): void {
  dataWaitSignals.set(router, signal)
}

export function getRouterDataWait(router: Router): Signal.State<boolean> | null {
  return dataWaitSignals.get(router) ?? null
}

// 路由错误组件的 reset 回调（清除本层及更深错误并重跑 loader）：由 router
// 注册，Outlet 通过 getRouteErrorProps 暴露给 errorComponent，逻辑集中在 router。
const errorResetters = new WeakMap<Router, (index: number) => Promise<void>>()

export function setRouterErrorReset(router: Router, reset: (index: number) => Promise<void>): void {
  errorResetters.set(router, reset)
}

export function getRouterErrorReset(router: Router): ((index: number) => Promise<void>) | null {
  return errorResetters.get(router) ?? null
}
