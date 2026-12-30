import { defineConfig } from "vite"
import { kikoHmr } from "@kikojs/hmr/vite"
import tailwindcss from "@tailwindcss/vite"

export default defineConfig({
  // kikoHmr() 只在 dev server（serve）阶段生效，负责组件级热替换；生产构建不注入 HMR 胶水。
  // tailwindcss() 扫描源码并按需生成 Tailwind v4 工具类 CSS。
  plugins: [kikoHmr(), tailwindcss()],
})
