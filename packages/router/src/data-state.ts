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
