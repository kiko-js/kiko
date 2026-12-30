import { statSync, watch as watchFs, type FSWatcher } from "node:fs"
import { isAbsolute, relative, resolve } from "node:path"

/**
 * 通用文件监听 / 模块 id 规范化（与接入方式无关）。
 *
 * 接入层（`@kikojs/hmr/bun`、`@kikojs/hmr/vite`、`@kikojs/hmr/node`）用同一套规则把磁盘变化
 * 映射成不透明模块 id，保证插件改写、watcher 发布、客户端重新导入三者
 * 针对同一个 id。核心 Hub 不关心 id 是不是路径。
 */

/** 默认参与 HMR 的文件。 */
export const DEFAULT_HMR_INCLUDE = /\.(tsx|jsx|ts)$/

/**
 * 文件是否应参与 HMR 改写：必须在 `root` 内（项目源码），且不在
 * `node_modules` 里（第三方依赖按原样交给默认加载器）。
 *
 * 接入层（Bun / Vite 插件）必须共用这条规则：monorepo 里 workspace 包经
 * tsconfig `paths` 解析到 `packages` 下的 `src`，位于项目根之外；若被改写，
 * 注入的 `@kikojs/dom/hmr` 会与框架内部模块（jsx-runtime ↔ dom/hmr）形成
 * 循环依赖，客户端直接崩溃。框架自身代码永不参与 HMR。
 */
export function isHmrTransformTarget(root: string, file: string): boolean {
  if (file.includes("node_modules")) return false
  const rel = relative(root, file)
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)
}

/** 文件绝对路径 → 相对 `cwd` 的模块 id（正斜杠，跨平台一致）。 */
export function toModuleId(cwd: string, file: string): string {
  return relative(cwd, file).replaceAll("\\", "/")
}

/** `watch` 选项 → 监听根目录列表（`false` → 不监听）。 */
export function resolveWatchRoots(watch: boolean | string | string[], cwd: string): string[] {
  if (watch === true) return [cwd]
  if (watch === false) return []
  return Array.isArray(watch) ? watch : [watch]
}

export interface PathWatcherOptions {
  /** 监听根目录（文件或目录；目录递归监听）。 */
  roots: string[]
  /** 模块 id 规范化基准。 */
  cwd: string
  /** 参与 HMR 的文件；默认 `DEFAULT_HMR_INCLUDE`。 */
  include?: RegExp
  /** 变化合并窗口（毫秒）；默认 30。 */
  debounceMs?: number
  /** 一批变化收敛后回调（模块 id 列表）。 */
  onChange(modules: string[]): void
  /** watcher 错误回调。 */
  onError?(error: unknown): void
}

/**
 * 递归监听多个根目录，去抖后按批回调变化的模块 id。返回停止函数。
 * 用 `fs.watch({ recursive: true })`（Bun / 现代 Node 均支持）。
 */
export function createPathWatcher(options: PathWatcherOptions): () => void {
  const include = options.include ?? DEFAULT_HMR_INCLUDE
  const debounceMs = options.debounceMs ?? 30
  const watchers: FSWatcher[] = []
  const pending = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | null = null

  const flush = (): void => {
    timer = null
    const modules = [...pending]
    pending.clear()
    if (modules.length > 0) options.onChange(modules)
  }

  const enqueue = (file: string): void => {
    if (file.includes("node_modules")) return
    // 声明文件与测试文件不是 HMR 目标：`.d.ts` 没有运行时代码，测试文件
    // 改了也不需要热替换业务模块。
    if (file.endsWith(".d.ts") || /\.(test|spec)\.[cm]?[jt]sx?$/.test(file)) return
    if (!include.test(file)) return
    pending.add(toModuleId(options.cwd, file))
    if (timer) clearTimeout(timer)
    timer = setTimeout(flush, debounceMs)
  }

  for (const root of options.roots) {
    try {
      // 单个文件作为 root 时，fs.watch 的 filename 是文件 basename，不能再
      // 拼到 root 后面（否则得到 `server.tsx/server.tsx` 这种畸形模块 id）。
      const isFileRoot = !statSync(root).isDirectory()
      const watcher = watchFs(root, { recursive: !isFileRoot }, (_event, filename) => {
        if (isFileRoot) {
          enqueue(resolve(root))
          return
        }
        if (!filename) return
        enqueue(resolve(root, filename.toString()))
      })
      watcher.on("error", error => options.onError?.(error))
      watchers.push(watcher)
    } catch (error) {
      options.onError?.(error)
    }
  }

  return () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    pending.clear()
    for (const watcher of watchers) watcher.close()
    watchers.length = 0
  }
}
