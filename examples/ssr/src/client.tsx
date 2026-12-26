/** @jsxImportSource @kikojs/dom */
import { hydrate } from "@kikojs/dom"
import { App } from "./App"

// 客户端入口：hydrate 自动恢复页面内嵌的 kiko-state 信号状态（两条路由都
// 由 renderToPage / renderToStreamPage 在页面末尾嵌入状态脚本）。
hydrate(() => <App />, document.getElementById("root")!)
