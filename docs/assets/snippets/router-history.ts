import { effect } from "@kikojs/signal"
import { createPathHistory, createHashHistory, createMemoryHistory } from "@kikojs/router"

// createRouter 内部按 mode 自动选择 adapter；
// 三个工厂也可单独创建；memory 无 DOM 依赖，用于测试 / SSR / 非浏览器环境。
// location 信号是唯一事实源：push/replace/go 与浏览器事件都会同步它。
// HistoryLocation = { path, hash, state }——path 含 query，hash 不含 #。
const pathHistory = createPathHistory()
const hashHistory = createHashHistory()
const memoryHistory = createMemoryHistory("/users?tab=posts#top")

console.log(pathHistory.location.get()) // 当前位置（如 { path: "/search?q=hello", hash: "", state: null }）
console.log(pathHistory.location.get().path) // 路径 + query（不含 base）
console.log(pathHistory.location.get().hash) // hash 片段（不含 #，无片段则为 ""）
console.log(hashHistory.location.get()) // hash 模式：path 即 # 后的路径，hash 恒为 ""
console.log(memoryHistory.location.get()) // { path: "/users?tab=posts", hash: "top", state: null }

const stop = effect(() => {
  console.log("history changed", hashHistory.location.get())
})
stop() // 停止监听
