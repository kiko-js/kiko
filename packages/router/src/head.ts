import { effect } from "@kikojs/signal"
import type { HeadDescriptor, Router, RouterHydrationData } from "./types"

/** 把路由 head 归一化为描述符（字符串等价于 `{ title }`）。 */
export function normalizeHead(
  head: HeadDescriptor | string | null | undefined,
): HeadDescriptor | null {
  if (!head) return null
  if (typeof head === "string") return { title: head }
  return head
}

/** 合并两个 head：子级 title 覆盖父级，meta / links 按父→子追加。 */
export function mergeHeads(
  parent: HeadDescriptor | null,
  child: HeadDescriptor | null | undefined,
): HeadDescriptor | null {
  if (!child) return parent
  if (!parent) return { ...child }
  const merged: HeadDescriptor = {}
  if (child.title !== undefined) merged.title = child.title
  else if (parent.title !== undefined) merged.title = parent.title
  const meta = [...(parent.meta ?? []), ...(child.meta ?? [])]
  if (meta.length > 0) merged.meta = meta
  const links = [...(parent.links ?? []), ...(child.links ?? [])]
  if (links.length > 0) merged.links = links
  return merged
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function renderAttrs(attrs: Record<string, string>): string {
  let out = ""
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null) continue
    out += ` ${key}="${escapeHtml(String(value))}"`
  }
  return out
}

/**
 * 把 head 描述渲染为 HTML 字符串（`<title>` / `<meta>` / `<link>`），供 SSR
 * 注入 `<head>`；客户端 `<Router>` 负责在浏览器中应用同一份描述。
 */
export function renderHead(input: HeadDescriptor | Router | null | undefined): string {
  const head = isRouterLike(input) ? input.head.get() : input
  if (!head) return ""
  let out = ""
  if (head.title !== undefined) out += `<title>${escapeHtml(head.title)}</title>`
  for (const meta of head.meta ?? []) out += `<meta${renderAttrs(meta)}>`
  for (const link of head.links ?? []) out += `<link${renderAttrs(link)}>`
  return out
}

function isRouterLike(value: unknown): value is Router {
  if (typeof value !== "object" || value === null) return false
  const head = (value as { head?: unknown }).head
  return (
    typeof head === "object" &&
    head !== null &&
    typeof (head as { get?: unknown }).get === "function"
  )
}

/** 判断元素属性是否与描述完全一致（用于水合时采纳服务端已渲染的 head 标签）。 */
function elementMatches(el: Element, attrs: Record<string, string>): boolean {
  if (el.attributes.length !== Object.keys(attrs).length) return false
  for (const [key, value] of Object.entries(attrs)) {
    if (el.getAttribute(key) !== value) return false
  }
  return true
}

function createHeadElement(parent: Element, tag: string, attrs: Record<string, string>): Element {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value)
  parent.appendChild(el)
  return el
}

/**
 * 客户端 `<Router>` 的 head 副作用：订阅 `router.head`，把 title / meta / link
 * 应用到 `document.head`。只管理自己创建的节点；水合时服务端已输出的同形
 * 标签会被采纳（不重复插入）。返回清理函数：移除管理的节点并恢复挂载时的
 * 初始 title。
 */
export function installRouterHead(router: Router): () => void {
  if (typeof document === "undefined") return () => {}
  const parent = document.head
  let managed: Element[] = []
  let baseTitle = document.title
  let titleApplied = false

  const removeManaged = (): void => {
    for (const el of managed) el.remove()
    managed = []
  }

  const stop = effect(() => {
    const head = router.head.get()
    removeManaged()
    if (!head) {
      if (titleApplied) {
        document.title = baseTitle
        titleApplied = false
      }
      return
    }
    if (head.title !== undefined) {
      document.title = head.title
      titleApplied = true
    } else if (titleApplied) {
      document.title = baseTitle
      titleApplied = false
    }
    for (const meta of head.meta ?? []) {
      const existing = Array.from(parent.children).find(
        child => child.tagName === "META" && elementMatches(child, meta),
      )
      if (existing) {
        managed.push(existing)
        continue
      }
      managed.push(createHeadElement(parent, "meta", meta))
    }
    for (const link of head.links ?? []) {
      const existing = Array.from(parent.children).find(
        child => child.tagName === "LINK" && elementMatches(child, link),
      )
      if (existing) {
        managed.push(existing)
        continue
      }
      managed.push(createHeadElement(parent, "link", link))
    }
  })

  return () => {
    stop()
    removeManaged()
    if (titleApplied) document.title = baseTitle
    titleApplied = false
    baseTitle = document.title
  }
}

/** 生成 `RouterHydrationData`（loader 数据 / 状态码 / head）。 */
function serializeErrorValue(error: unknown): unknown {
  if (error instanceof Error) return { name: error.name, message: error.message }
  return error
}

export function serializeRouterData(router: Router): RouterHydrationData {
  const matched = router.matched.get()
  const loaderData = router.loaderData.get()
  const data: RouterHydrationData["data"] = []
  for (let i = 0; i < matched.length; i++) {
    const value = loaderData[i]
    if (value !== undefined) data.push({ index: i, value })
  }
  const result: RouterHydrationData = {
    v: 1,
    location: router.location.get().fullPath,
    matched: matched.map(match => ({ path: match.route.path, params: match.params })),
    data,
    status: router.status.get(),
  }
  const head = router.head.get()
  if (head) result.head = head
  if (router.notFound.get()) result.notFound = true
  // 错误 / action 状态只在存在时输出，保持既有载荷字段不变（无错时对象完全一致）。
  const routeErrors = router.errors.get()
  const errorEntries: NonNullable<RouterHydrationData["errors"]> = []
  for (let i = 0; i < routeErrors.length; i++) {
    const value = routeErrors[i]
    if (value !== null && value !== undefined) {
      errorEntries.push({ index: i, error: serializeErrorValue(value) })
    }
  }
  if (errorEntries.length > 0) result.errors = errorEntries
  const actionError = router.actionError.get()
  if (actionError !== null && actionError !== undefined) {
    result.actionError = serializeErrorValue(actionError)
  }
  const actionData = router.actionData.get()
  if (actionData !== undefined) result.actionData = actionData
  return result
}

/**
 * 把路由水合数据渲染为内联 JSON 脚本，放在 `</body>` 前；客户端
 * `createRouter({ hydrationData })` 或自动扫描 `#kiko-router-data` 时恢复，
 * 避免客户端重复执行初始 loader。
 */
export function renderRouterDataScript(router: Router): string {
  return renderRouterDataScriptFromData(serializeRouterData(router))
}

/** 已序列化数据的脚本包装（服务端自定义响应流程时使用）。 */
export function renderRouterDataScriptFromData(data: RouterHydrationData): string {
  const json = JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
  return `<script id="kiko-router-data" type="application/json">${json}</script>`
}
