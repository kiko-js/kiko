import { describe, it, expect } from "bun:test"
import { Window } from "happy-dom"
import { installHmr, type HmrDomAdapters } from "../src/runtime"

/**
 * 运行时是渲染器无关的：DOM 原语全部经 `HmrDomAdapters` 注入。这里用最小的
 * 自定义宿主验证两件事——没有宿主接线时给出可操作的报错，以及宿主不提供
 * 可选 owner 适配器时（旧宿主）运行时仍能完成热替换。
 *
 * 这个文件刻意不加载 `@kikojs/dom/hmr`（它会在模块加载时安装 DOM 适配器）。
 */

function node(text: string): Node {
  // 用全局 happy-dom 的 document 构造真实节点，但不经过 dom 的 jsx/render。
  return document.createTextNode(text)
}

function setupDocument(): void {
  // happy-dom 的 Window 通过 setup.ts 注入；这里只需要 document。
  const win = new Window()
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    Node: win.Node,
    HTMLElement: win.HTMLElement,
  })
}

describe("runtime without a host wiring layer", () => {
  it("reports a helpful error when no adapters are installed", () => {
    // 全新进程里直接使用注册表（未调用 installHmr(host) / 未 import @kikojs/dom/hmr）：
    // 第一次物化组件必须抛错说明缺少宿主接线，而不是静默返回空节点。
    setupDocument()
    const hmr = installHmr()
    const wrapper = hmr.ref("no-host.tsx", "C", () => node("x")) as (props: object) => unknown
    expect(() => wrapper({})).toThrow(/DOM adapters not installed/)
    expect(() => wrapper({})).toThrow(/@kikojs\/dom\/hmr/)
  })
})

describe("runtime with a minimal custom renderer host", () => {
  it("hot-swaps components without the optional owner adapters", async () => {
    setupDocument()
    const cleaned: Node[] = []
    const adopted: Node[] = []
    const reported: unknown[] = []
    const adapters: HmrDomAdapters = {
      resolveNodes(out) {
        if (out == null) return []
        if (out instanceof Node) return [out]
        if (Array.isArray(out)) return out.filter((item): item is Node => item instanceof Node)
        return [document.createTextNode(String(out))]
      },
      cleanup(target) {
        cleaned.push(target)
      },
      adopt(target, parent) {
        adopted.push(target)
        void parent
      },
      report(err) {
        reported.push(err)
      },
      defer(run) {
        // 最小宿主没有惰性节点：直接物化。
        return run()
      },
      // 刻意不提供 runWithOwner / attachOwner（旧宿主行为）。
    }
    const hmr = installHmr(adapters)

    // 组件体直接返回节点（不经 DOM 的 jsx/render，所以没有节点级 watcher）。
    hmr.beginModule("custom.tsx")
    const V1 = () => node("v1")
    const wrapper = hmr.ref("custom.tsx", "C", V1) as unknown as (props: object) => Node
    hmr.endModule("custom.tsx")

    const container = document.createElement("div")
    document.body.appendChild(container)
    const first = wrapper({})
    container.appendChild(first)
    expect(first.textContent).toBe("v1")

    // 更新实现并触发批次：旧节点被清理，新节点换入原位。
    const V2 = () => node("v2")
    hmr.beginModule("custom.tsx")
    hmr.ref("custom.tsx", "C", V2)
    hmr.endModule("custom.tsx")
    hmr.moduleUpdated("custom.tsx", null)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(container.textContent).toBe("v2")
    expect(cleaned).toContain(first)
    expect(adopted.length).toBe(1)

    // 组件在更新中被删除：实例卸载并清理。
    const second = container.firstChild!
    hmr.beginModule("custom.tsx")
    hmr.endModule("custom.tsx")
    hmr.moduleUpdated("custom.tsx", null)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(container.textContent).toBe("")
    expect(cleaned).toContain(second)
    expect(reported).toEqual([])
  })

  it("reports a throwing component through the host adapter", async () => {
    setupDocument()
    const reported: unknown[] = []
    const hmr = installHmr({
      resolveNodes(out) {
        return out instanceof Node ? [out] : []
      },
      cleanup() {},
      adopt() {},
      report(err) {
        reported.push(err)
      },
      defer(run) {
        return run()
      },
    })
    const V1 = () => node("ok")
    hmr.beginModule("custom-throw.tsx")
    const wrapper = hmr.ref("custom-throw.tsx", "C", V1) as unknown as (props: object) => Node
    hmr.endModule("custom-throw.tsx")
    const container = document.createElement("div")
    document.body.appendChild(container)
    container.appendChild(wrapper({}))

    const V2 = () => {
      throw new Error("host reported boom")
    }
    hmr.beginModule("custom-throw.tsx")
    hmr.ref("custom-throw.tsx", "C", V2)
    hmr.endModule("custom-throw.tsx")
    hmr.moduleUpdated("custom-throw.tsx", null)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(reported.length).toBe(1)
    expect((reported[0] as Error).message).toBe("host reported boom")
    // 旧节点保持原位，不因重跑失败被清空。
    expect(container.textContent).toBe("ok")
  })
})
