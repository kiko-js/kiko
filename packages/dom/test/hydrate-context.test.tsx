/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll, afterAll } from "bun:test"
import { jsx } from "../src/jsx-runtime"
import { ErrorBoundary, For, NoSSR, Show, Suspend } from "../src/flow"
import { renderToFragment, ssrRuntime } from "../src/ssr"
import { setSSRRuntime } from "../src/ssr-mode"
import {
  createHydrateAnchor,
  hydrate,
  hydratePendingElement,
  hydratePendingGroup,
  hydrateValue,
  isHydrating,
  onHydrateCleanup,
} from "../src/hydrate"
import { createScopeAttr, reserveScopeIds } from "../src/style"
import { createSignal } from "../src/signal"
import type { HydrateMismatch } from "../src/hydrate"
import type { Renderable } from "../src/jsx-runtime"
import { captureConsoleError } from "./console-capture"

beforeAll(async () => {
  await import("./setup")
})

afterAll(() => {
  setSSRRuntime(null)
})

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

async function ssrHtml(root: () => unknown): Promise<string> {
  setSSRRuntime(ssrRuntime)
  try {
    return await renderToFragment(root)
  } finally {
    setSSRRuntime(null)
  }
}

/** 临时把 process.env.NODE_ENV 设为指定值，结束后精确还原。 */
function withNodeEnv<T>(value: string, fn: () => T): T {
  const prev = process.env.NODE_ENV
  process.env.NODE_ENV = value
  try {
    return fn()
  } finally {
    if (prev === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = prev
  }
}

/** 临时把 process.env.NODE_ENV 设为 production，结束后精确还原。 */
function withProduction<T>(fn: () => T): T {
  return withNodeEnv("production", fn)
}

describe("HydrateContext — 多根与嵌套隔离", () => {
  it("每个根的 onHydrateCleanup 只随自己的 disposer 执行", async () => {
    const a = document.createElement("div")
    const b = document.createElement("div")
    a.innerHTML = await ssrHtml(() => jsx("p", { children: "a" }))
    b.innerHTML = await ssrHtml(() => jsx("p", { children: "b" }))
    const events: string[] = []
    const disposeA = hydrate(() => {
      onHydrateCleanup(() => events.push("a"))
      return jsx("p", { children: "a" })
    }, a)
    const disposeB = hydrate(() => {
      onHydrateCleanup(() => events.push("b"))
      return jsx("p", { children: "b" })
    }, b)
    expect(events).toEqual([])
    disposeA()
    // 修复前:rootCleanups 是模块级数组,disposeA 会把 b 的清理一并执行
    expect(events).toEqual(["a"])
    disposeB()
    expect(events).toEqual(["a", "b"])
  })

  it("顺序水合两个根：游标、严格模式与恢复策略各自独立", async () => {
    const a = document.createElement("div")
    a.innerHTML = "<p>a</p>"
    const b = document.createElement("div")
    b.innerHTML = "<p>a</p>"
    const seenA: HydrateMismatch[] = []
    const seenB: HydrateMismatch[] = []
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    try {
      const disposeA = hydrate(() => jsx("p", { children: "a" }), a, {
        strict: true,
        onMismatch: m => seenA.push(m),
      })
      // a 的 strict 不泄漏到 b:b 在 warn 模式下报告并采纳,不抛错
      const disposeB = hydrate(() => jsx("b", { children: "a" }), b, {
        recover: "warn",
        onMismatch: m => seenB.push(m),
      })
      expect(seenA).toEqual([])
      expect(seenB.length).toBe(1)
      expect(seenB[0]!.kind).toBe("tag")
      expect(seenB[0]!.strict).toBe(false)
      expect(errors.some(e => e.startsWith("[kiko hydrate] tag mismatch"))).toBe(true)
      expect(isHydrating()).toBe(false)
      disposeA()
      disposeB()
    } finally {
      console.error = orig
    }
  })

  it("嵌套 hydrate 使用独立恢复槽位，不截断外层的信号恢复窗口", async () => {
    const outer = document.createElement("div")
    outer.innerHTML = "<p><!---->2</p>"
    const inner = document.createElement("div")
    inner.innerHTML = "<span><!---->9</span>"
    document.body.appendChild(inner)
    const seen: number[] = []
    const cleanups: string[] = []
    let disposeInner: (() => void) | null = null
    try {
      const disposeOuter = hydrate(
        () => {
          onHydrateCleanup(() => cleanups.push("outer"))
          const outerSignal = createSignal(0) // 恢复外层槽位第 1 个值 → 1
          disposeInner = hydrate(
            () => {
              onHydrateCleanup(() => cleanups.push("inner"))
              const innerSignal = createSignal(0) // 恢复内层槽位 → 9
              seen.push(innerSignal.get())
              return jsx("span", { children: innerSignal })
            },
            inner,
            { state: { v: 1, s: [9] } },
          )
          const after = createSignal(0) // 仍应恢复外层槽位第 2 个值 → 2
          seen.push(outerSignal.get(), after.get())
          return jsx("p", { children: after })
        },
        outer,
        { state: { v: 1, s: [1, 2] } },
      )
      expect(seen).toEqual([9, 1, 2])
      expect(inner.textContent).toBe("9")
      expect(outer.textContent).toBe("2")
      // dispose 外层不清理内层根的登记
      disposeOuter()
      expect(cleanups).toEqual(["outer"])
      disposeInner!()
      expect(cleanups).toEqual(["outer", "inner"])
    } finally {
      inner.remove()
    }
  })

  it("嵌套 hydrate without state reuses the outer restore window (no second window)", () => {
    const outer = document.createElement("div")
    outer.innerHTML = "<p><!---->2</p>"
    const inner = document.createElement("div")
    inner.innerHTML = "<span><!---->2</span>"
    document.body.appendChild(inner)
    const seen: number[] = []
    let disposeInner: (() => void) | null = null
    const { errors } = captureConsoleError(() => {
      try {
        // Outer state has two values [1, 2]; the nested root passes no state, so
        // it must consume from the SAME window in creation order (outer signal
        // → 1, inner signal → 2) instead of opening a fresh [ ] window that
        // would leave the inner signal at its default and skew the rest.
        const disposeOuter = hydrate(
          () => {
            const outerSignal = createSignal(0)
            disposeInner = hydrate(() => {
              const innerSignal = createSignal(0)
              seen.push(innerSignal.get())
              return jsx("span", { children: innerSignal })
            }, inner)
            // Third signal has no remaining snapshot value → client initial,
            // and the count mismatch is reported because more signals were
            // created than the server serialized.
            const after = createSignal(99)
            seen.push(outerSignal.get(), after.get())
            return jsx("p", { children: after })
          },
          outer,
          { state: { v: 1, s: [1, 2] } },
        )
        disposeInner!()
        disposeOuter()
      } finally {
        inner.remove()
      }
    })
    // Values arrive in creation order from the single shared window: the inner
    // root did NOT open a new window (which would have restored 0 → default
    // and left `after` with the stale 2).
    expect(seen).toEqual([2, 1, 99])
    expect(errors.some(e => e.includes("server serialized 2 signals, client created 3"))).toBe(true)
  })

  it("re-hydrating the same container detaches the previous root's bindings", async () => {
    const container = document.createElement("div")
    const first = createSignal("first")
    container.innerHTML = await ssrHtml(() => jsx("p", { children: first }))
    const disposeFirst = hydrate(() => jsx("p", { children: first }), container)

    // A second hydrate on the same container (SPA re-mount / island refresh):
    // the first root's watchers must stop, so updating `first` no longer
    // mutates the DOM owned by the new root.
    const second = createSignal("second")
    container.innerHTML = await ssrHtml(() => jsx("p", { children: second }))
    const disposeSecond = hydrate(() => jsx("p", { children: second }), container)
    first.set("stale-update")
    await flush()
    expect(container.textContent).toBe("second")
    second.set("fresh")
    await flush()
    expect(container.textContent).toBe("fresh")
    disposeFirst()
    disposeSecond()
  })

  it("a throwing root cleans up the hydrate context so the next root works", async () => {
    const container = document.createElement("div")
    container.innerHTML = "<p>x</p>"
    expect(() =>
      hydrate(
        () => {
          throw new Error("root boom")
        },
        container,
        { strict: true },
      ),
    ).toThrow("root boom")
    expect(isHydrating()).toBe(false)
    // Next hydrate is not poisoned by the leaked depth/context stack.
    const next = document.createElement("div")
    next.innerHTML = "<p>ok</p>"
    const dispose = hydrate(() => jsx("p", { children: "ok" }), next)
    expect(next.textContent).toBe("ok")
    dispose()
  })

  it("a malformed embedded state payload throws before touching the DOM/context", async () => {
    const container = document.createElement("div")
    container.innerHTML = "<p>keep</p>"
    expect(() =>
      hydrate(() => jsx("p", { children: "keep" }), container, {
        state: '{"v":1,"s":"nope"}' as unknown as string,
      }),
    ).toThrow(/"s" must be an array/)
    expect(isHydrating()).toBe(false)
    // Container DOM is untouched (we threw before evaluating the tree).
    expect(container.innerHTML).toBe("<p>keep</p>")
    // A following valid hydrate works.
    const dispose = hydrate(() => jsx("p", { children: "keep" }), container)
    dispose()
  })
})

describe("hydrate — 供路由/自定义采纳使用的公共钩子", () => {
  it("hydratePendingElement adopts an existing element and runs the post hook", async () => {
    const container = document.createElement("div")
    container.innerHTML = await ssrHtml(() =>
      jsx("a", { class: "link", href: "/x", children: "go" }),
    )
    let seenEl: Node | null = null
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    let dispose: (() => void) | undefined
    try {
      dispose = hydrate(
        () =>
          hydratePendingElement(
            "a",
            { class: "link", href: "/x", onClick: () => {}, children: "go" },
            el => {
              seenEl = el
            },
          ),
        container,
      )
    } finally {
      console.error = orig
    }
    expect(errors).toEqual([])
    expect(container.innerHTML).toBe('<a class="link" href="/x">go</a>')
    // The post hook sees the real adopted node (same identity as SSR DOM).
    expect(seenEl === container.querySelector("a")).toBe(true)
    dispose?.()
  })

  it("hydratePendingElement rebuilds in client-recover mode when the cursor is exhausted", async () => {
    const container = document.createElement("div")
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    let dispose: (() => void) | undefined
    try {
      dispose = hydrate(
        () => hydratePendingElement("div", { class: "c", children: "fresh" }),
        container,
        { recover: "client" },
      )
    } finally {
      console.error = orig
    }
    expect(container.innerHTML).toBe('<div class="c">fresh</div>')
    expect(errors.some(e => e.includes("expected element, ran out of nodes"))).toBe(true)
    dispose?.()
  })

  it("hydratePendingGroup resolves its nodes through the current cursor", async () => {
    const container = document.createElement("div")
    container.innerHTML = await ssrHtml(() => jsx("span", { children: "grouped" }))
    const dispose = hydrate(
      () => hydratePendingGroup(() => hydrateValue(jsx("span", { children: "grouped" }))),
      container,
    )
    expect(container.textContent).toBe("grouped")
    expect(container.querySelectorAll("span").length).toBe(1)
    dispose()
  })

  it("createHydrateAnchor inserts an anchor at the cursor position for empty outlets", async () => {
    const container = document.createElement("div")
    container.innerHTML = await ssrHtml(() => jsx("p", { children: "a" }))
    const dispose = hydrate(
      () =>
        hydratePendingGroup(() => {
          const anchor = createHydrateAnchor("outlet")
          const nodes = hydrateValue(jsx("p", { children: "a" }))
          return anchor ? [anchor, ...nodes] : nodes
        }),
      container,
    )
    // Anchor is a new comment before the adopted content; existing content is
    // still adopted (not duplicated).
    expect(container.innerHTML).toBe("<!--outlet--><p>a</p>")
    dispose()
  })

  it("onHydrateCleanup called outside hydrate runs immediately", () => {
    let ran = false
    onHydrateCleanup(() => {
      ran = true
    })
    // No active context: defensive fallback executes the cleanup now.
    expect(ran).toBe(true)
  })
})

describe("scoped CSS — 水合后 scope ID 对齐", () => {
  it("hydrate 扫描 SSR 已占用的 scope id，后续新建 <Style> 不复用", async () => {
    const container = document.createElement("div")
    const show = createSignal(false)
    const root = (): Renderable =>
      jsx("div", {
        children: [
          jsx("style", { children: ".old { color: red }" }),
          Show({
            when: show,
            fallback: jsx("span", { children: "off" }),
            children: jsx("style", { children: ".new { color: blue }" }),
          }),
        ],
      })
    const html = await ssrHtml(root)
    container.innerHTML = html
    const ssrId = Number(/data-kiko-v(\d+)/.exec(html)![1])
    const dispose = hydrate(root, container)
    const host = container.firstElementChild as HTMLElement
    expect(host.hasAttribute(`data-kiko-v${ssrId}`)).toBe(true)

    show.set(true)
    await flush()
    const scopeIds = host
      .getAttributeNames()
      .filter(name => name.startsWith("data-kiko-v"))
      .map(name => Number(name.slice("data-kiko-v".length)))
    // 新 Style 拿到新 id，且严格大于 SSR 已占用的值（不再复用 data-kiko-v1）
    expect(scopeIds).toContain(ssrId)
    expect(scopeIds.some(id => id > ssrId)).toBe(true)
    dispose()
  })

  it("reserveScopeIds 同时扫描后代属性、祖先属性与 <style> 文本", () => {
    const base = Number(createScopeAttr().slice("data-kiko-v".length))
    const ancestor = document.createElement("div")
    ancestor.setAttribute(`data-kiko-v${base + 100}`, "")
    const container = document.createElement("section")
    container.setAttribute(`data-kiko-v${base + 200}`, "")
    container.innerHTML =
      `<div data-kiko-v${base + 500}></div>` +
      `<style>[data-kiko-v${base + 1000}] .x { color: red }</style>`
    ancestor.appendChild(container)
    document.body.appendChild(ancestor)
    try {
      reserveScopeIds(container)
      expect(createScopeAttr()).toBe(`data-kiko-v${base + 1001}`)
    } finally {
      ancestor.remove()
    }
  })

  it("同页多根：第一个根水合时也不复用兄弟根 SSR 已占用的 id", () => {
    const base = Number(createScopeAttr().slice("data-kiko-v".length))
    const idA = base + 100
    const idB = base + 200
    const a = document.createElement("div")
    const b = document.createElement("div")
    // 手工写入 SSR 产物（真实部署里 SSR 与客户端是两个进程，客户端计数器为 0）
    a.innerHTML =
      `<div data-kiko-v${idA}><style>[data-kiko-v${idA}] .a { color: red }</style>` +
      '<p class="a">a</p></div>'
    b.innerHTML =
      `<div data-kiko-v${idB}><style>[data-kiko-v${idB}] .b { color: blue }</style>` +
      '<p class="b">b</p></div>'
    document.body.appendChild(a)
    document.body.appendChild(b)
    try {
      // 只水合 a；b 尚未水合，其 SSR id 仍必须被避开
      const disposeA = hydrate(
        () =>
          jsx("div", {
            children: [
              jsx("style", { children: ".a { color: red }" }),
              jsx("p", { class: "a", children: "a" }),
            ],
          }),
        a,
      )
      const created = createScopeAttr()
      expect(Number(created.slice("data-kiko-v".length))).toBe(idB + 1)
      disposeA()
    } finally {
      a.remove()
      b.remove()
    }
  })
})

describe("失配恢复与 onMismatch", () => {
  it("recover: 'client' 重建 tag 失配的子树并报告结构化诊断", () => {
    const container = document.createElement("div")
    container.innerHTML = "<div>stale</div>"
    const seen: HydrateMismatch[] = []
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(() => jsx("span", { children: "fresh" }), container, {
        recover: "client",
        onMismatch: m => seen.push(m),
      }),
    )
    expect(container.innerHTML).toBe("<span>fresh</span>")
    expect(errors.some(e => e.startsWith("[kiko hydrate] tag mismatch"))).toBe(true)
    expect(seen.length).toBe(1)
    const m = seen[0]!
    expect(m.kind).toBe("tag")
    expect(m.expected).toBe("<span>")
    expect(m.found).toBe("DIV")
    expect(m.recovered).toBe(true)
    expect(m.strict).toBe(false)
    expect(m.path).toBe("")
    expect(m.position).toEqual({ index: 1, total: 1 })
    expect(m.message).toContain("tag mismatch")
    dispose()
  })

  it("recover: true 等价于 'client'", () => {
    const container = document.createElement("div")
    container.innerHTML = "<div>stale</div>"
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(() => jsx("b", { children: "fresh" }), container, { recover: true }),
    )
    expect(container.innerHTML).toBe("<b>fresh</b>")
    expect(errors.some(e => e.startsWith("[kiko hydrate] tag mismatch"))).toBe(true)
    dispose()
  })

  it("recover: 'client' 回填文本失配并移除多余节点", () => {
    const container = document.createElement("div")
    container.innerHTML = "<p>5</p><b>extra</b>"
    const seen: HydrateMismatch[] = []
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(() => jsx("p", { children: 6 }), container, {
        recover: "client",
        onMismatch: m => seen.push(m),
      }),
    )
    expect(container.innerHTML).toBe("<p>6</p>")
    expect(errors.some(e => e.startsWith("[kiko hydrate] text mismatch"))).toBe(true)
    expect(errors.some(e => e.startsWith("[kiko hydrate] unmatched nodes remain"))).toBe(true)
    expect(seen.map(m => m.kind)).toEqual(["text", "extra"])
    const [text, extra] = seen
    expect(text!.expected).toBe("6")
    expect(text!.found).toBe("5")
    expect(text!.recovered).toBe(true)
    expect(text!.path).toBe("p")
    expect(extra!.recovered).toBe(true)
    expect(extra!.message).toContain("unmatched nodes remain in container")
    dispose()
  })

  it("recover: 'client' 移除元素内多余子节点并携带路径", () => {
    const container = document.createElement("div")
    container.innerHTML = "<div><span>a</span><i>stale</i></div>"
    const seen: HydrateMismatch[] = []
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(() => jsx("div", { children: jsx("span", { children: "a" }) }), container, {
        recover: "client",
        onMismatch: m => seen.push(m),
      }),
    )
    expect(container.innerHTML).toBe("<div><span>a</span></div>")
    expect(errors.some(e => e.startsWith("[kiko hydrate] unmatched children remain"))).toBe(true)
    expect(seen.length).toBe(1)
    expect(seen[0]!.kind).toBe("extra")
    expect(seen[0]!.path).toBe("div")
    expect(seen[0]!.position).toEqual({ index: 1, total: 2 })
    dispose()
  })

  it("recover: 'client' 在 marker 缺失时重建控制流（替换错位节点）", async () => {
    const container = document.createElement("div")
    container.innerHTML = "<b>stale</b>"
    const show = createSignal(true)
    const seen: HydrateMismatch[] = []
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(
        () =>
          Show({
            when: show,
            fallback: "off",
            children: jsx("b", { children: "on" }),
          }),
        container,
        { recover: "client", onMismatch: m => seen.push(m) },
      ),
    )
    expect(errors.some(e => e.includes("expected show marker"))).toBe(true)
    expect(seen.length).toBe(1)
    expect(seen[0]!.kind).toBe("marker")
    expect(seen[0]!.recovered).toBe(true)
    expect(container.innerHTML).toBe("<!--show--><b>on</b>")
    // 重建后的客户端分支仍然响应
    show.set(false)
    await flush()
    expect(container.textContent).toBe("off")
    dispose()
  })

  it("recover: 'client' 在 marker 缺失且游标耗尽时追加控制流", () => {
    const container = document.createElement("div")
    const seen: HydrateMismatch[] = []
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(
        () =>
          Show({
            when: true,
            fallback: "off",
            children: jsx("b", { children: "on" }),
          }),
        container,
        { recover: "client", onMismatch: m => seen.push(m) },
      ),
    )
    expect(errors.some(e => e.includes("expected show marker"))).toBe(true)
    expect(seen[0]!.kind).toBe("marker")
    expect(seen[0]!.position).toBeNull()
    expect(container.innerHTML).toBe("<!--show--><b>on</b>")
    dispose()
  })

  it("recover: 'client' 在信号子节点缺失 <!----> 锚点时重建锚点与快照", () => {
    const container = document.createElement("div")
    container.innerHTML = "<p><b>stale</b><i>tail</i></p>"
    const count = createSignal(7)
    const seen: HydrateMismatch[] = []
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(() => jsx("p", { children: [jsx("b", { children: "stale" }), count] }), container, {
        recover: "client",
        onMismatch: m => seen.push(m),
      }),
    )
    expect(errors.some(e => e.includes("expected signal marker comment"))).toBe(true)
    // 信号子节点期待 <!----> 标记：错位节点被替换为锚点 + 客户端当前值
    expect(container.querySelector("p")!.innerHTML).toBe("<b>stale</b><!---->7")
    expect(seen.length).toBe(1)
    expect(seen[0]!.kind).toBe("marker")
    expect(seen[0]!.recovered).toBe(true)
    count.set(8)
    return flush().then(() => {
      expect(container.textContent).toBe("stale8")
      dispose()
    })
  })

  it.each([
    [
      "for",
      () => For({ each: [1, 2], children: (n: number) => jsx("li", { children: String(n) }) }),
      (el: HTMLElement) => {
        expect(el.querySelectorAll("li").length).toBe(2)
        expect(el.textContent).toBe("12")
      },
    ],
    [
      "nossr",
      () =>
        NoSSR({
          fallback: jsx("span", { children: "skel" }),
          children: () => jsx("p", { children: "real" }),
        }),
      (el: HTMLElement) => {
        // Rebuilt NoSSR fills its hole on a microtask (asserted after flush).
        expect(el.textContent).toBe("real")
      },
    ],
    [
      "error-boundary",
      () => ErrorBoundary({ fallback: "fb", children: () => jsx("p", { children: "ok" }) }),
      (el: HTMLElement) => {
        expect(el.innerHTML).toBe("<!--error-boundary--><p>ok</p>")
      },
    ],
    [
      "suspend",
      () => Suspend({ fallback: "fb", children: "resolved" }),
      (el: HTMLElement) => {
        expect(el.innerHTML).toBe("<!--suspend-->resolved")
      },
    ],
  ])(
    "recover: 'client' rebuilds a missing %s marker instead of leaving stale SSR nodes",
    async (_label, root, assert) => {
      const container = document.createElement("div")
      container.innerHTML = "<b>stale</b>"
      const seen: HydrateMismatch[] = []
      const { value: dispose, errors } = captureConsoleError(() =>
        hydrate(root, container, { recover: "client", onMismatch: m => seen.push(m) }),
      )
      expect(errors.some(e => e.includes("marker"))).toBe(true)
      expect(seen.length).toBeGreaterThanOrEqual(1)
      expect(seen[0]!.kind).toBe("marker")
      expect(seen[0]!.recovered).toBe(true)
      // The stale node is replaced by rebuilt control-flow content.
      await flush()
      expect(container.textContent).not.toBe("stale")
      assert(container)
      dispose()
    },
  )

  it("strict: true 仍抛错，但 onMismatch 先被调用且上下文被完整清理", () => {
    const container = document.createElement("div")
    container.innerHTML = "<i>x</i>"
    const seen: HydrateMismatch[] = []
    expect(() =>
      hydrate(() => jsx("b", { children: "y" }), container, {
        strict: true,
        recover: "warn",
        onMismatch: m => seen.push(m),
      }),
    ).toThrow(/tag mismatch/)
    expect(seen.length).toBe(1)
    expect(seen[0]!.strict).toBe(true)
    expect(seen[0]!.recovered).toBe(false)
    // 上下文栈 / hydrateDepth 已恢复：后续 hydrate 不受影响
    expect(isHydrating()).toBe(false)
    const next = document.createElement("div")
    next.innerHTML = "<p>ok</p>"
    const dispose = hydrate(() => jsx("p", { children: "ok" }), next)
    expect(next.textContent).toBe("ok")
    dispose()
  })

  it("a promise child outside <Suspend> throws a clear error (same as client render)", () => {
    const container = document.createElement("div")
    container.innerHTML = "<p>x</p>"
    const { errors } = captureConsoleError(() => {
      expect(() =>
        hydrate(
          () =>
            jsx("p", {
              children: Promise.resolve("late"),
            }),
          container,
          { recover: "warn" },
        ),
      ).toThrow(/Promise rendered outside <Suspend>/)
    })
    expect(errors).toEqual([])
    // Context is unwound after the throw.
    expect(isHydrating()).toBe(false)
  })

  it("recovers a text mismatch when the cursor points at an element (warn backfills, client replaces)", () => {
    // Server produced text "6" inside <p>, but the DOM contains an element at
    // that position (e.g. stale markup). In client mode the wrong node is
    // replaced by the expected text node; siblings after it are then reported
    // as unmatched and removed.
    const container = document.createElement("div")
    container.innerHTML = "<p><b>wrong</b>tail</p>"
    const seen: HydrateMismatch[] = []
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(() => jsx("p", { children: "6" }), container, {
        recover: "client",
        onMismatch: m => seen.push(m),
      }),
    )
    expect(container.innerHTML).toBe("<p>6</p>")
    expect(errors.some(e => e.includes("expected text node"))).toBe(true)
    expect(seen[0]!.kind).toBe("node-type")
    expect(seen[0]!.recovered).toBe(true)
    expect(seen.some(m => m.kind === "extra")).toBe(true)
    dispose()
  })

  it("recovers an exhausted text cursor by appending the client text node", () => {
    const container = document.createElement("div")
    container.innerHTML = "<p></p>"
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(() => jsx("p", { children: "missing" }), container, { recover: "client" }),
    )
    expect(container.innerHTML).toBe("<p>missing</p>")
    expect(errors.some(e => e.includes("expected text node"))).toBe(true)
    dispose()
  })

  it("recovers a missing element in client mode by rebuilding it at the cursor", () => {
    const container = document.createElement("div")
    container.innerHTML = "<div><i>only</i></div>"
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(
        () =>
          jsx("div", { children: [jsx("span", { children: "a" }), jsx("b", { children: "b" })] }),
        container,
        { recover: "client" },
      ),
    )
    expect(container.innerHTML).toBe("<div><span>a</span><b>b</b></div>")
    expect(errors.some(e => e.includes("tag mismatch"))).toBe(true)
    dispose()
  })

  it("recovers by appending a client element when the cursor is exhausted", () => {
    const container = document.createElement("div")
    container.innerHTML = "<p>x</p>"
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(
        () =>
          jsx("div", {
            children: [jsx("span", { children: "a" }), jsx("b", { children: "b" })],
          }),
        container,
        { recover: "client" },
      ),
    )
    expect(container.innerHTML).toBe("<div><span>a</span><b>b</b></div>")
    expect(errors.some(e => e.includes("tag mismatch"))).toBe(true)
    dispose()
  })

  it("recovers an exhausted real client node by appending it", () => {
    const container = document.createElement("div")
    container.innerHTML = "<p>x</p>"
    const real = document.createElement("em")
    real.textContent = "real"
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(() => jsx("div", { children: real }), container, { recover: "client" }),
    )
    expect(container.innerHTML).toBe("<div><em>real</em></div>")
    expect(errors.some(e => e.includes("tag mismatch"))).toBe(true)
    dispose()
  })

  it("recovers a real client node at the root when the cursor is exhausted", () => {
    // Client root is a real DOM node (not a PendingNode) and the server sent
    // nothing: in client mode the node is materialized into the container.
    const container = document.createElement("div")
    const real = document.createElement("em")
    real.textContent = "real-root"
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(() => real, container, { recover: "client" }),
    )
    expect(container.innerHTML).toBe("<em>real-root</em>")
    expect(container.firstChild).toBe(real)
    expect(errors.some(e => e.includes("ran out of nodes"))).toBe(true)
    dispose()
  })

  it("warn mode reports an exhausted real client node and adds nothing to the DOM", () => {
    const container = document.createElement("div")
    const real = document.createElement("em")
    real.textContent = "unused"
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(() => real, container, { recover: "warn" }),
    )
    expect(container.innerHTML).toBe("")
    expect(errors.some(e => e.includes("expected node, ran out of nodes"))).toBe(true)
    dispose()
  })

  it("adopts a same-type real text node and reports a text/comment node mismatch", () => {
    // Same node type (text) → adopted, no error.
    const textBox = document.createElement("div")
    textBox.innerHTML = "hello"
    const { value: disposeText, errors: textErrors } = captureConsoleError(() =>
      hydrate(() => document.createTextNode("hello"), textBox, { recover: "warn" }),
    )
    expect(textBox.textContent).toBe("hello")
    expect(textErrors).toEqual([])
    disposeText()

    // Different node type (comment expected vs text found) → node mismatch,
    // and the client comment replaces the server text in client mode.
    const commentBox = document.createElement("div")
    commentBox.innerHTML = "hello"
    const { value: disposeComment, errors: commentErrors } = captureConsoleError(() =>
      hydrate(() => document.createComment("c"), commentBox, { recover: "client" }),
    )
    expect(commentBox.innerHTML).toBe("<!--c-->")
    expect(commentErrors.some(e => e.includes("node mismatch"))).toBe(true)
    disposeComment()
  })

  it("reports a component ref on a non-element output instead of swallowing it", () => {
    const container = document.createElement("div")
    container.innerHTML = "text"
    const seen: HydrateMismatch[] = []
    const Comp = (): string => "text"
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(() => jsx(Comp as never, { ref: () => {} }), container, {
        recover: "warn",
        onMismatch: m => seen.push(m),
      }),
    )
    expect(seen.some(m => m.kind === "unsupported")).toBe(true)
    expect(
      errors.some(e => e.includes("ref on a component that does not return a single element")),
    ).toBe(true)
    dispose()
  })

  it("survives a throwing onError callback during initial hydration", () => {
    const container = document.createElement("div")
    container.innerHTML = "<!--error-boundary-->fb"
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(
        () =>
          ErrorBoundary({
            fallback: "fb",
            onError: () => {
              throw new Error("onError boom")
            },
            children: () => {
              throw new Error("child boom")
            },
          }),
        container,
        { recover: "warn" },
      ),
    )
    // The fallback is adopted; the user's throwing onError must not escape.
    expect(container.textContent).toBe("fb")
    expect(errors).toEqual([])
    dispose()
  })

  it("reports unsupported child values instead of stringifying them into the DOM", () => {
    const container = document.createElement("div")
    container.innerHTML = "<p></p>"
    const seen: HydrateMismatch[] = []
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(
        () =>
          jsx("p", {
            children: { not: "renderable" } as never,
          }),
        container,
        { recover: "warn", onMismatch: m => seen.push(m) },
      ),
    )
    expect(container.innerHTML).toBe("<p></p>")
    expect(seen.some(m => m.kind === "unsupported")).toBe(true)
    expect(errors.some(e => e.includes("unsupported value in children"))).toBe(true)
    dispose()
  })

  it("drops streaming metadata nodes inside an element without reporting them as extra", () => {
    const container = document.createElement("div")
    container.innerHTML =
      '<div><p>ok</p><template data-kiko-suspend="3"><b>late</b></template>' +
      '<script data-kiko-suspend-apply="3"></script></div>'
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(() => jsx("div", { children: jsx("p", { children: "ok" }) }), container),
    )
    expect(container.innerHTML).toBe("<div><p>ok</p></div>")
    expect(errors).toEqual([])
    dispose()
  })

  it("生产环境默认静默回退到客户端重建，onMismatch 仍被调用", () => {
    const container = document.createElement("div")
    container.innerHTML = "<div>stale</div>"
    const seen: HydrateMismatch[] = []
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    try {
      withProduction(() => {
        const dispose = hydrate(() => jsx("span", { children: "fresh" }), container, {
          onMismatch: m => seen.push(m),
        })
        expect(container.innerHTML).toBe("<span>fresh</span>")
        expect(seen.length).toBe(1)
        expect(seen[0]!.recovered).toBe(true)
        expect(errors).toEqual([])
        dispose()
      })
    } finally {
      console.error = orig
    }
  })

  it("显式 recover: false 在生产环境仍保留告警而不重建", () => {
    const container = document.createElement("div")
    container.innerHTML = "<div>stale</div>"
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    try {
      withProduction(() => {
        const dispose = hydrate(() => jsx("span", { children: "fresh" }), container, {
          recover: false,
        })
        // warn 路径沿用既有对齐行为：采纳错位节点本身，不重建
        expect(errors.some(e => e.startsWith("[kiko hydrate] tag mismatch"))).toBe(true)
        expect(container.firstElementChild?.tagName).toBe("DIV")
        dispose()
      })
    } finally {
      console.error = orig
    }
  })

  it("默认（开发/测试）warn 模式仍报告文本失配并回填客户端值", () => {
    const container = document.createElement("div")
    container.innerHTML = "<p>5</p>"
    const seen: HydrateMismatch[] = []
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    try {
      // 默认恢复策略随 NODE_ENV 变化（生产=client）；显式固定为测试环境，
      // 避免发布流程带着 NODE_ENV=production 时把默认行为误测成生产策略。
      const dispose = withNodeEnv("test", () =>
        hydrate(() => jsx("p", { children: 6 }), container, {
          onMismatch: m => seen.push(m),
        }),
      )
      expect(container.textContent).toBe("6")
      expect(seen.length).toBe(1)
      expect(seen[0]!.kind).toBe("text")
      expect(seen[0]!.path).toBe("p")
      expect(seen[0]!.position).toEqual({ index: 1, total: 1 })
      expect(errors.some(e => e.startsWith("[kiko hydrate] text mismatch"))).toBe(true)
      dispose()
    } finally {
      console.error = orig
    }
  })
})
