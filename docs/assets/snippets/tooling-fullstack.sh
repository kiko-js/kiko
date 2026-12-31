# 创建全栈项目（ssr 默认 / --template spa）
bun create kiko my-app
cd my-app && bun install

# 开发 / 生产 / SSG / 预览 / 静态检查
bun run dev        # kiko dev：SSR + 客户端 bundle + SSE 整页 reload + devtools
bun run build      # kiko build：dist/client 带 hash 入口 + manifest
bun run start      # kiko start：生产 SSR + 静态资源
bun run generate   # kiko build && kiko generate：dist/static 预渲染
bun run preview    # kiko preview：静态预览
bun run check      # kiko check：@kikojs/check 诊断
