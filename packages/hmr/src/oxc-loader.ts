import { createRequire } from "node:module"

/**
 * `oxc-parser` 懒加载器（`@kikojs/hmr/transform` 与打包插件 `@kikojs/hmr/bun` /
 * `@kikojs/hmr/vite` 的
 * 构建期能力）。
 *
 * `oxc-parser` 是 optional peer dependency：只有真正做模块改写的宿主才需要
 * 安装它，纯运行时（根入口、客户端、SSR）与普通 SPA 用户不受平台解析器
 * 拖累。改写器是同步 API，所以用 `createRequire` 在首次调用时同步加载并
 * 缓存——不能用 `await import`。`createRequire(import.meta.url)` 同时兼容
 * Bun 与 Node ESM，解析基准是当前模块（发布后为 dist 下的 chunk），因此
 * 会从消费方项目的 node_modules 解析 `oxc-parser`。
 *
 * 这里刻意不 import `oxc-parser` 的类型（即使是 `import type`）：`oxc-parser`
 * 是 optional peer，未安装它的消费者若读到引用了该包的 `.d.ts` 会解析失败。
 * 解析结果只需 `errors` / `program` 两个字段，由 `transform.ts` 收窄。
 */

/** 只暴露改写器用到的同步解析函数面（`oxc-parser` 的 `parseSync`）。 */
export type ParseSync = (
  filename: string,
  sourceText: string,
) => { errors: readonly unknown[]; program: unknown }

/** 模块加载函数：默认 `require`，测试可注入以模拟依赖缺失。 */
export type ModuleLoader = (specifier: string) => unknown

const requireFromHere = createRequire(import.meta.url)

const MISSING_DEPENDENCY_MESSAGE =
  "[kiko hmr] transformForHmr() requires the optional peer dependency `oxc-parser`, " +
  "which could not be loaded (it is not installed, or its platform binding failed to load). " +
  "Install it in the project that runs the HMR integration: `bun add -d oxc-parser` " +
  "(or `npm install -D oxc-parser`)."

/**
 * 创建一个带缓存的解析器加载器。首次调用才真正加载 `oxc-parser`；加载失败
 * 时抛出带安装提示的错误（而不是返回 null，避免宿主误以为模块无需改写）。
 */
export function createParseSyncLoader(load: ModuleLoader): () => ParseSync {
  let cached: ParseSync | null = null
  return () => {
    if (cached) return cached
    let loaded: unknown
    try {
      loaded = load("oxc-parser")
    } catch (error) {
      throw new Error(MISSING_DEPENDENCY_MESSAGE, { cause: error })
    }
    const parseSync = (loaded as { parseSync?: unknown } | null)?.parseSync
    if (typeof parseSync !== "function") {
      throw new Error(
        "[kiko hmr] `oxc-parser` was loaded but does not expose parseSync(). " +
          "Install a compatible version: `bun add -d oxc-parser`.",
      )
    }
    cached = parseSync as ParseSync
    return cached
  }
}

/** 默认加载器：按当前模块位置同步解析 `oxc-parser`。 */
export const loadParseSync: () => ParseSync = createParseSyncLoader(specifier =>
  requireFromHere(specifier),
)
