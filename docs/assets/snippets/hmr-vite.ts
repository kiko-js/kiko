import { defineConfig } from "vite"
import { kikoHmr } from "@kikojs/hmr/vite"

// Vite 开发服务器：kikoHmr() 在 TSX 转译前改写组件并注入 import.meta.hot
// 自接受粘合，组件重求值后交给 kiko 注册表原位热替换、保留信号状态。
// 同时自动在 /hmr 挂独立端点（插件注入的客户端默认连它）；不需要时传
// kikoHmr({ path: false })，改写器会自动跳过端点客户端登记。
export default defineConfig({
  plugins: [kikoHmr()],
})
