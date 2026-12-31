import { mkdir, writeFile } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"
import { createRequestHandler } from "./request-handler"
import { staticPathsOf } from "./routes"
import type { KikoAppOptions, KikoPrerenderOptions, KikoPrerenderPage } from "./types"

/**
 * 把请求路径映射为输出文件相对路径（POSIX 风格）：
 * - `/` → `index.html`
 * - `/about` → `about/index.html`（目录式，便于各种静态服务器直接托管）
 * - `/a/b` → `a/b/index.html`
 * - 末段含扩展名（如 `/sitemap.xml`、`/about.html`）→ 原样作为文件路径
 * - query / hash 忽略；`. ` / `..` / 反斜杠等不安全段直接抛错。
 */
export function pageToFilePath(path: string): string {
  const pathname = path.split(/[?#]/, 1)[0] ?? "/"
  let decoded = pathname
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    // 非法编码保留原样
  }
  const segments = decoded.split("/").filter(segment => segment !== "")
  for (const segment of segments) {
    if (segment === "." || segment === ".." || segment.includes("\\") || segment.includes("\0")) {
      throw new Error(`[kiko app] unsafe prerender path: ${path}`)
    }
  }
  if (segments.length === 0) return "index.html"
  const last = segments[segments.length - 1]!
  if (last.includes(".")) return segments.join("/")
  return [...segments, "index.html"].join("/")
}

/**
 * 把预渲染产物写入 outDir：只写 2xx 页面（重定向/404 等仍返回但不落盘），
 * 自动创建目录。返回实际写入的绝对文件路径列表（按 pages 顺序）。
 */
export async function writePrerenderPages(
  pages: readonly KikoPrerenderPage[],
  outDir: string,
): Promise<string[]> {
  const root = resolve(outDir)
  const written: string[] = []
  for (const page of pages) {
    if (!isWritableStatus(page.status)) continue
    const relativePath = pageToFilePath(page.path)
    const file = resolve(root, relativePath)
    const rel = relative(root, file)
    if (rel.startsWith("..") || rel === "" || rel.startsWith("..\\")) {
      throw new Error(`[kiko app] unsafe prerender output path: ${page.path}`)
    }
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, page.html, "utf8")
    written.push(file)
  }
  return written
}

function isWritableStatus(status: number): boolean {
  return status >= 200 && status < 300
}

function normalizeRequestPath(path: string): string {
  if (/^https?:\/\//i.test(path)) {
    const url = new URL(path)
    return url.pathname + url.search
  }
  if (!path) return "/"
  return path.startsWith("/") ? path : "/" + path
}

function dedupePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const path of paths) {
    if (!seen.has(path)) {
      seen.add(path)
      out.push(path)
    }
  }
  return out
}

/**
 * 预渲染（SSG）：逐条用与线上相同的请求处理器渲染页面。
 *
 * 路径来源：
 * 1. 显式 `paths` 参数优先（不做自动枚举/合并且完全按它来）；
 * 2. 否则 = 自动枚举的静态路由（递归拼接，跳过 `:param` / `*` / redirect）
 *    与 `getStaticPaths()`（`opts.getStaticPaths` 优先于 `options.getStaticPaths`）
 *    的并集，去重并保持顺序。
 *
 * 返回所有路径的 `{ path, html, status }`；传 `outDir`（或 `opts.write: true`）
 * 时把 2xx 页面写入磁盘（映射规则见 `pageToFilePath`）。
 */
export async function prerender(
  options: KikoAppOptions,
  paths?: readonly string[],
  opts: KikoPrerenderOptions = {},
): Promise<KikoPrerenderPage[]> {
  const shouldWrite = opts.write ?? Boolean(opts.outDir)
  if (shouldWrite && !opts.outDir) {
    throw new TypeError("[kiko app] prerender({ write: true }) requires outDir")
  }
  const origin = opts.origin ?? options.origin ?? "http://localhost"
  let targets: string[]
  if (paths !== undefined) {
    targets = dedupePaths(paths.map(normalizeRequestPath))
  } else {
    const provider = opts.getStaticPaths ?? options.getStaticPaths
    const extra = provider ? await provider() : []
    targets = dedupePaths([
      ...staticPathsOf(options.routes),
      ...(extra ?? []).map(normalizeRequestPath),
    ])
  }

  const handler = createRequestHandler(options)
  const pages: KikoPrerenderPage[] = []
  for (const path of targets) {
    const request = new Request(new URL(path, origin), { method: "GET" })
    const response = await handler(request)
    const html = await response.text()
    pages.push({ path, html, status: response.status })
  }

  if (shouldWrite && opts.outDir) {
    await writePrerenderPages(pages, opts.outDir)
  }
  if (opts.onPage) {
    const root = opts.outDir ? resolve(opts.outDir) : null
    for (const page of pages) {
      const file =
        shouldWrite && root !== null && isWritableStatus(page.status)
          ? join(root, pageToFilePath(page.path))
          : null
      await opts.onPage(page, file)
    }
  }
  return pages
}

/** `prerender` 的别名（generate 语义更直观）。 */
export const generateStatic: typeof prerender = prerender

export { staticPathsOf }
