import { isAbsolute, resolve } from "node:path"
import type { Plugin, ResolvedConfig } from "vite"
import { createNodeHmr, toNodeListener, type NodeHmr } from "../node/index"
import { type HmrHub, type HmrHubOptions } from "../server"
import { transformForHmr, type HmrTransformOptions, type HmrTransformResult } from "../transform"
import { DEFAULT_HMR_INCLUDE, isHmrTransformTarget, toModuleId } from "../watcher"

/**
 * `@kikojs/hmr/vite` — kiko 的 Vite 接入入口（开发期插件 + 独立 `/hmr` 端点）。
 *
 * 通用代码（协议 / Hub / 客户端 / 改写 / watcher）在 `@kikojs/hmr`，本入口只做
 * Vite 原语接线：
 *
 * - `transform`（`enforce: "pre"`，在 Vite 内置 TSX 转译之前）：把项目根内的
 *   顶层组件改写为注册表包装，注入 `import.meta.hot.accept` 自接受粘合；
 * - `configureServer`：把 `createNodeHmr` 的端点挂到 Vite 中间件（默认 `/hmr`），
 *   插件注入的客户端默认连它；组件替换由 Vite 自带 HMR 驱动（`managed`），
 *   端点只负责通知，关闭端点（`path: false`）时自动跳过端点客户端登记。
 * - 插件只在 `serve` 阶段生效（`apply: "serve"`），生产构建不注入 HMR 胶水。
 *
 * ```ts
 * import { defineConfig } from "vite"
 * import { kikoHmr } from "@kikojs/hmr/vite"
 *
 * export default defineConfig({ plugins: [kikoHmr()] })
 * ```
 */

export interface KikoViteHmrOptions extends Pick<
  HmrHubOptions,
  "heartbeatMs" | "onMessage" | "allowedOrigins"
> {
  /** 需要 HMR 改写的文件（默认 `.ts/.tsx/.jsx`）。 */
  include?: RegExp
  /**
   * 改写根目录；默认取 Vite 解析后的 `config.root`。只有根内的文件才会被
   * 注入 HMR 胶水（monorepo 里根外的框架源码不改写，避免循环依赖）；模块 id
   * 也相对它规范化。
   */
  root?: string
  /** HMR 运行时模块（默认 `@kikojs/dom/hmr`）。 */
  runtimeModule?: string
  /**
   * 端点客户端模块（默认 `@kikojs/hmr/client`）；传 `false` 跳过端点登记。
   * `path: false` 且未显式指定时自动为 `false`。
   */
  clientModule?: string | false
  /**
   * 独立 HMR 端点路径（默认 `/hmr`）；传 `false` 不挂端点。
   *
   * 组件替换由 Vite 自带 HMR 完成；端点是插件注入的 kiko 客户端默认连接目标
   * （也用于宿主自行 `publish` / `reload`）。自定义路径时客户端默认仍连
   * `/hmr`，可在入口脚本前设 `globalThis.__KIKO_HMR__ = { url: path }`。
   */
  path?: string | false
  /** 复用已有 Hub；不传则新建。 */
  hub?: HmrHub
}

export type ViteHmrOptions = KikoViteHmrOptions

// 与 `@kikojs/hmr/bun` 对齐：接入入口同时导出通用改写 / 模块 id 工具。
export {
  transformForHmr,
  isHmrTransformTarget,
  toModuleId,
  type HmrTransformOptions,
  type HmrTransformResult,
}

export type KikoVitePlugin = Plugin & {
  /** `configureServer` 挂载后的端点适配器；`path: false` 时不存在。 */
  api: { hmr?: NodeHmr }
}

/** Strip Vite query/hash suffixes (`?t=...`, `?import`, `#...`) from a module id. */
function cleanModuleId(id: string): string {
  const query = id.indexOf("?")
  const hash = id.indexOf("#")
  let end = id.length
  if (query !== -1) end = Math.min(end, query)
  if (hash !== -1) end = Math.min(end, hash)
  return id.slice(0, end)
}

/**
 * Vite 插件：扫描项目源码改写组件，并在 dev server 上挂独立 `/hmr` 端点。
 * 与 Bun 插件共用 `isHmrTransformTarget` / `toModuleId` 规则，保证根外框架
 * 源码不被改写。
 */
export function kikoHmr(options: KikoViteHmrOptions = {}): KikoVitePlugin {
  const include = options.include ?? DEFAULT_HMR_INCLUDE
  const endpoint = options.path === undefined ? "/hmr" : options.path
  const clientModule =
    options.clientModule !== undefined
      ? options.clientModule
      : endpoint === false
        ? false
        : "@kikojs/hmr/client"
  const api: { hmr?: NodeHmr } = {}

  let root = resolve(options.root ?? process.cwd())
  let command: "serve" | "build" = "serve"

  return {
    name: "kiko-hmr",
    apply: "serve",
    // 必须在 Vite 内置 TSX 转译之前改写源码（与 Bun 的 onLoad 位置一致）。
    enforce: "pre",
    api,
    configResolved(config: ResolvedConfig) {
      root = resolve(options.root ?? config.root)
      command = config.command
    },
    transform(code, id) {
      if (command !== "serve") return null
      const file = cleanModuleId(id)
      if (!isAbsolute(file)) return null
      if (!isHmrTransformTarget(root, file)) return null
      if (!include.test(file)) return null
      const moduleId = toModuleId(root, file)
      const result = transformForHmr(file, code, moduleId, {
        runtimeModule: options.runtimeModule,
        clientModule,
        bundler: "vite",
        onParseError: (filename, messages) => {
          // 解析失败时改写器返回 null：不能当作「无需改写」静默通过。
          console.warn(
            `[kiko hmr] could not parse ${filename}, serving it unchanged: ${messages.join("; ")}`,
          )
        },
      })
      if (!result) return null
      return { code: result.code, map: null }
    },
    configureServer(server) {
      if (endpoint === false) return
      const hmr = createNodeHmr({
        path: endpoint.startsWith("/") ? endpoint : `/${endpoint}`,
        hub: options.hub,
        cwd: root,
        heartbeatMs: options.heartbeatMs,
        onMessage: options.onMessage,
        allowedOrigins: options.allowedOrigins,
      })
      api.hmr = hmr
      server.middlewares.use((request, response, next) => {
        const listener = toNodeListener(hmr, { fallback: () => next() })
        listener(request, response)
      })
      server.httpServer?.once("close", () => {
        hmr.close()
        if (api.hmr === hmr) api.hmr = undefined
      })
    },
  }
}

export default kikoHmr
