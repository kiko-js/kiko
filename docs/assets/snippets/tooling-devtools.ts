import { createDevtools, createMcpHandler, createOverlayScript } from "@kikojs/devtools"

const devtools = createDevtools({ routes: [], version: "0.1.0" })
const mcp = createMcpHandler(devtools, { path: "/__kiko/mcp" })

/** 仅开发/测试：只接管 /__kiko 与 /__kiko/*，其余返回 null 交还应用。 */
export async function handleDevtools(request: Request): Promise<Response | null> {
  const inspected = await devtools.handle(request)
  if (inspected) return inspected
  return await mcp(request)
}

/** 内联进 dev HTML：`<script>${createOverlayScript()}</script>`；输出不含 </script。 */
export const overlayScript: string = createOverlayScript({ endpoint: "/__kiko" })

/** app / 客户端把错误与失配送进 devtools（开发期）。 */
export function reportExample(error: unknown, mismatch: unknown): void {
  devtools.recordError(error, { phase: "loader" })
  devtools.recordMismatch(mismatch)
  devtools.setState("ssr", { path: "/", status: 200 })
}
