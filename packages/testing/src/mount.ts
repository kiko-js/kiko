import { render } from "@kikojs/dom"
import type { Renderable } from "@kikojs/dom"
import { ensureTestDOM } from "./dom"

/** `mount` 接受的根：JSX/节点/信号/数组值，或返回这些值的 thunk。 */
export type MountRenderable = Renderable | (() => Renderable)

export interface MountOptions {
  /** 已有容器（元素或选择器字符串）；不传则自动创建并挂到 document.body。 */
  container?: Element | string
  /** 自动创建容器时使用的 document；默认使用已安装测试 DOM 的 document。 */
  document?: Document
  /** 自动创建容器的 tag，默认 `div`。 */
  tagName?: string
}

/** `mount()` 返回的测试句柄。 */
export interface TestHandle {
  readonly container: Element
  /** 容器内首个节点（通常是根元素）；无输出时为 null。 */
  readonly root: Node | null
  /** 卸载：拆除 watcher/effect/委托监听并清空容器（自动创建的容器同时从文档移除）。幂等。 */
  dispose(): void
  /** 当前容器 innerHTML。 */
  html(): string
  /** 当前容器 textContent。 */
  text(): string
  query<T extends Element = Element>(selector: string): T | null
  queryAll<T extends Element = Element>(selector: string): T[]
}

function resolveContainer(
  doc: Document,
  container: Element | string | undefined,
  tagName: string,
): { container: Element; owned: boolean } {
  if (container !== undefined) {
    if (typeof container === "string") {
      const found = doc.querySelector(container)
      if (!found) throw new Error(`[kiko testing] mount container not found: ${container}`)
      return { container: found, owned: false }
    }
    return { container, owned: false }
  }
  const el = doc.createElement(tagName)
  const parent = doc.body ?? doc.documentElement
  parent.appendChild(el)
  return { container: el, owned: true }
}

/**
 * 客户端挂载（`@kikojs/dom` 的 `render`）：首次调用会自动安装测试 DOM。
 *
 * 返回句柄提供容器查询与 `dispose`；`dispose` 会卸载树并清空容器，若容器由
 * `mount` 自动创建，同时从文档移除。
 */
export function mount(renderable: MountRenderable, options: MountOptions = {}): TestHandle {
  const dom = ensureTestDOM()
  const doc = options.document ?? dom.document
  const { container, owned } = resolveContainer(doc, options.container, options.tagName ?? "div")

  let disposeRender: () => void
  try {
    disposeRender = render(renderable, container)
  } catch (err) {
    if (owned && container.parentNode) container.remove()
    throw err
  }

  let disposed = false
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    disposeRender()
    if (owned && container.parentNode) container.remove()
  }

  function query<T extends Element = Element>(selector: string): T | null {
    return container.querySelector<T>(selector)
  }
  function queryAll<T extends Element = Element>(selector: string): T[] {
    return Array.from(container.querySelectorAll<T>(selector))
  }

  return {
    container,
    get root(): Node | null {
      return container.firstChild
    },
    dispose,
    html: () => container.innerHTML,
    text: () => container.textContent ?? "",
    query,
    queryAll,
  }
}
