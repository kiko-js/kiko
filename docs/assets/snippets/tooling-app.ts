import { createRequestHandler, prerender } from "@kikojs/app"
import type { KikoAppOptions, KikoRequestHandler, KikoPrerenderPage } from "@kikojs/app"

/** 把 app 模块（routes/render/document/getStaticPaths）交给请求处理器。 */
export function makeHandler(app: KikoAppOptions): KikoRequestHandler {
  return createRequestHandler({
    ...app,
    clientEntry: "/assets/client-ABC.js",
    security: {
      nonce: () => crypto.randomUUID().replace(/-/g, ""),
      csp: nonce => `default-src 'self'; script-src 'nonce-${nonce}'`,
    },
    cacheControl: "public, max-age=60",
    onError: (error, ctx) => console.error("[ssr]", ctx.path, ctx.phase, error),
  })
}

/** SSG：静态路由 ∪ getStaticPaths()，用同一 handler 产出可水合页面。 */
export async function renderStatic(app: KikoAppOptions): Promise<KikoPrerenderPage[]> {
  return await prerender(
    { ...app, clientEntry: "/assets/client-ABC.js" },
    undefined,
    { outDir: "dist/static", origin: "https://example.com" },
  )
}
