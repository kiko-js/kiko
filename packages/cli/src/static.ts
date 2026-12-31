import { stat } from "node:fs/promises"
import { extname, resolve, sep } from "node:path"

/** Content types for static build output. */
export const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
}

export function mimeTypeFor(file: string): string {
  return MIME_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream"
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** Decode a URL pathname into a safe relative path, or null when it escapes / is malformed. */
export function decodeStaticPath(pathname: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (decoded.includes("\0")) return null
  const segments = decoded.split("/").filter(Boolean)
  if (segments.some(segment => segment === ".." || segment === "." || segment.includes("\\"))) {
    return null
  }
  return segments.join("/")
}

/**
 * Resolve a request pathname to a file inside `dir`.
 * `/` → index.html; `/about` → about/index.html or about.html (when present).
 */
export async function resolveStaticFile(
  dir: string,
  pathname: string,
): Promise<{ file: string; relative: string } | null> {
  const root = resolve(dir)
  const rel = decodeStaticPath(pathname)
  if (rel === null) return null
  const candidates: string[] = []
  if (rel === "") {
    candidates.push("index.html")
  } else {
    candidates.push(rel)
    candidates.push(`${rel}/index.html`)
    candidates.push(`${rel}.html`)
  }
  for (const candidate of candidates) {
    const file = resolve(root, candidate)
    if (file !== root && !file.startsWith(root + sep)) continue
    if (await isFile(file)) return { file, relative: candidate }
  }
  return null
}

export interface StaticOptions {
  /** Cache-Control header for served files. */
  cacheControl?: (relative: string) => string
}

/**
 * Serve a GET/HEAD request from `dir`. Returns null when the file is not found
 * or the method is not GET/HEAD, so callers can fall through (to the app
 * handler, or to their own 404).
 */
export async function tryServeStatic(
  dir: string,
  request: Request,
  options: StaticOptions = {},
): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return null
  if (!(await isDirectory(dir))) return null
  const url = new URL(request.url)
  const resolved = await resolveStaticFile(dir, url.pathname)
  if (!resolved) return null
  const headers: Record<string, string> = {
    "content-type": mimeTypeFor(resolved.file),
    "cache-control": options.cacheControl ? options.cacheControl(resolved.relative) : "no-cache",
  }
  if (request.method === "HEAD") {
    const info = await stat(resolved.file)
    headers["content-length"] = String(info.size)
    return new Response(null, { headers })
  }
  return new Response(Bun.file(resolved.file), { headers })
}

/** Serve `dir` as a standalone preview: 405 for non-GET/HEAD, 404 when missing. */
export async function serveStatic(
  dir: string,
  request: Request,
  options: StaticOptions = {},
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD" } })
  }
  const response = await tryServeStatic(dir, request, options)
  if (response) return response
  const url = new URL(request.url)
  if (decodeStaticPath(url.pathname) === null) return new Response("Bad Request", { status: 400 })
  return new Response("Not Found", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8" },
  })
}
