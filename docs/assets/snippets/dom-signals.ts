import { createSignal, isSignal, createWatcher } from "@kikojs/dom"

// @kikojs/dom 自包含的最小 signal 封装（基于 signal-polyfill 重新实现）；
// createSignal 与 @kikojs/signal 行为一致：同样参与 SSR 信号捕获/恢复与 HMR 复用
const count = createSignal(0)
console.log(isSignal(count)) // true

// isSignal 也识别 store 节点、For 访问器与路由快照等响应式节点
// console.log(isSignal(store.name)) // true（@kikojs/signal 的 createStore 节点）

const watcher = createWatcher(() => console.log("changed"))
watcher.watch(count)
count.set(1) // "changed"

watcher.unwatch(count)
