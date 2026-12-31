/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll, afterAll } from "bun:test"
import { Signal } from "signal-polyfill"
import { jsx, Fragment, Style } from "../src/jsx-runtime"
import { Show, For, ErrorBoundary, Suspend, NoSSR } from "../src/flow"
import { lazy } from "../src/lazy"
import { renderToFragment, ssrRuntime } from "../src/ssr"
import { renderToStream } from "../src/ssr-stream"
import { setSSRRuntime } from "../src/ssr-mode"
import { hydrate, hydrateValue, onHydrateCleanup } from "../src/hydrate"
import { createSignal } from "../src/signal"
import { effect } from "@kikojs/signal"
import { isReactiveNode } from "../src/reactive"
import { startSignalCapture, stopSignalCapture, serializeSignals } from "../src/signal-serialize"
import type { Component, Renderable } from "../src/jsx-runtime"
import { captureConsoleError, captureConsoleErrorAsync } from "./console-capture"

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

/** SSR 产出 HTML → 填入容器 → 关闭 SSR 运行时 → 客户端水合 */
async function ssrThenHydrate(root: () => Renderable, container: Element): Promise<() => void> {
  setSSRRuntime(ssrRuntime)
  try {
    container.innerHTML = await renderToFragment(root)
  } finally {
    setSSRRuntime(null)
  }
  return hydrate(root, container)
}

/** SSR 字符串渲染（只用于异步 / innerHTML 水合测试）。 */
async function renderSSR(root: () => Renderable): Promise<string> {
  setSSRRuntime(ssrRuntime)
  try {
    return await renderToFragment(root)
  } finally {
    setSSRRuntime(null)
  }
}

describe("hydrate", () => {
  it("adopts SSR html and attaches event listeners", async () => {
    const container = document.createElement("div")
    const clicks = createSignal(0)
    const App = (): Node =>
      jsx("button", {
        onClick: () => clicks.set(clicks.get() + 1),
        children: "go",
      })
    const dispose = await ssrThenHydrate(() => App(), container)
    expect(container.innerHTML).toBe(`<button>go</button>`)
    container
      .querySelector("button")!
      .dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    expect(clicks.get()).toBe(1)
    dispose()
  })

  it("binds signal children", async () => {
    const container = document.createElement("div")
    const count = createSignal(2)
    const dispose = await ssrThenHydrate(() => jsx("p", { children: count }), container)
    expect(container.textContent).toBe("2")
    count.set(3)
    await flush()
    expect(container.textContent).toBe("3")
    dispose()
  })

  it("binds signal props", async () => {
    const container = document.createElement("div")
    const theme = createSignal("light")
    const dispose = await ssrThenHydrate(
      () => jsx("div", { class: theme, children: "x" }),
      container,
    )
    expect((container.firstChild as HTMLElement).className).toBe("light")
    theme.set("dark")
    await flush()
    expect((container.firstChild as HTMLElement).className).toBe("dark")
    dispose()
  })

  it("adopts escaped text", async () => {
    const container = document.createElement("div")
    const dispose = await ssrThenHydrate(() => jsx("p", { children: `1 < 2 & 3` }), container)
    expect(container.textContent).toBe("1 < 2 & 3")
    dispose()
  })

  it("hydrates nested components and fragments", async () => {
    const container = document.createElement("div")
    const Inner = (): Node => jsx("b", { children: "inner" })
    const dispose = await ssrThenHydrate(
      () => Fragment({ children: [jsx("i", { children: "a" }), Inner()] }),
      container,
    )
    expect(container.textContent).toBe("ainner")
    dispose()
  })

  it("hydrates Show and toggles reactively", async () => {
    const container = document.createElement("div")
    const on = createSignal(true)
    const dispose = await ssrThenHydrate(
      () => Show({ when: on, fallback: "off", children: "on" }),
      container,
    )
    expect(container.textContent).toBe("on")
    on.set(false)
    await flush()
    expect(container.textContent).toBe("off")
    on.set(true)
    await flush()
    expect(container.textContent).toBe("on")
    dispose()
  })
  it("hydrated Show swaps in branches with nested elements", async () => {
    // 回归：SSR 未渲染的分支是 hydration 期 PendingNode；水合后切入时必须
    // 经 rebuild() 重建真实节点，不能掉进 toNodes 文本兜底变成 "[object Object]"。
    const container = document.createElement("div")
    const on = createSignal(false)
    const dispose = await ssrThenHydrate(
      () =>
        Show({
          when: on,
          fallback: jsx("span", { children: "off" }),
          children: jsx("svg", {
            viewBox: "0 0 16 16",
            children: [jsx("circle", { cx: "8", cy: "8", r: "3" }), jsx("path", { d: "M8 1v14" })],
          }),
        }),
      container,
    )
    expect(container.textContent).toBe("off")
    on.set(true)
    await flush()
    const svg = container.querySelector("svg")
    expect(svg).not.toBeNull()
    expect(svg?.querySelector("circle")).not.toBeNull()
    expect(svg?.querySelector("path")).not.toBeNull()
    expect(container.textContent).not.toContain("[object Object]")
    on.set(false)
    await flush()
    expect(container.textContent).toBe("off")
    on.set(true)
    await flush()
    expect(container.querySelector("svg circle")).not.toBeNull()
    expect(container.textContent).not.toContain("[object Object]")
    dispose()
  })
  it("hydrated Show with computed condition swaps svg branches", async () => {
    // 复刻主题切换按钮：跨包 computed 驱动 Show，svg 分支水合后切入。
    const { computed } = await import("../../signal/src/computed")
    const { createSignal: createSignal2 } = await import("../../signal/src/signal")
    const container = document.createElement("div")
    const theme = createSignal2("light")
    const dark = computed(() => theme.get() === "dark")
    const dispose = await ssrThenHydrate(
      () =>
        Show({
          when: dark,
          fallback: jsx("svg", {
            viewBox: "0 0 16 16",
            children: jsx("path", { d: "M1 1" }),
          }),
          children: jsx("svg", {
            viewBox: "0 0 16 16",
            children: [jsx("circle", { cx: "8", cy: "8", r: "3" }), jsx("path", { d: "M8 1v14" })],
          }),
        }),
      container,
    )
    expect(container.querySelector("svg circle")).toBeNull()
    theme.set("dark")
    await flush()
    expect(container.querySelector("svg circle")).not.toBeNull()
    expect(container.textContent).not.toContain("[object Object]")
    dispose()
  })
  it("Show keeps swapping after a set during hydration", async () => {
    // 复刻：ref 在水合期把信号同步成新值，之后 Show 仍必须随信号切换。
    const container = document.createElement("div")
    const on = createSignal(false)
    const { value: dispose, errors } = await captureConsoleErrorAsync(() =>
      ssrThenHydrate(
        () =>
          jsx("button", {
            ref: () => on.set(true),
            children: Show({
              when: on,
              fallback: "off",
              children: "on",
            }),
          }),
        container,
      ),
    )
    // SSR 渲染时 on=false，水合期 ref 改为 true → 文本失配后以客户端为准
    expect(errors.some(e => e.includes('text mismatch: expected "on", found "off"'))).toBe(true)
    expect(container.textContent).toBe("on")
    on.set(false)
    await flush()
    expect(container.textContent).toBe("off")
    on.set(true)
    await flush()
    expect(container.textContent).toBe("on")
    dispose()
  })

  it("hydrates a signal interleaved with adjacent text", async () => {
    // 回归：SSR 输出 `<!---->0` 与紧随文本在 HTML 解析后合并为一个文本节点，
    // 水合游标按"一个值=一个节点"对齐时错位。需按期望值前缀拆分。
    const container = document.createElement("div")
    const count = createSignal(0)
    const dispose = await ssrThenHydrate(
      () => jsx("p", { children: ["count = ", count, "，doubled = ", count] }),
      container,
    )
    expect(container.textContent).toBe("count = 0，doubled = 0")
    count.set(5)
    await flush()
    expect(container.textContent).toBe("count = 5，doubled = 5")
    count.set(0)
    await flush()
    expect(container.textContent).toBe("count = 0，doubled = 0")
    dispose()
  })

  it("hydrates Show with JSX element branches and swaps them reactively", async () => {
    // 回归：水合模式下 children/fallback 是急切求值的 PendingNode，切换分支时
    // 无法用游标采纳——必须 rebuild 为真实 DOM（此前渲染成 "[object Object]"）。
    const container = document.createElement("div")
    const on = createSignal(true)
    const dispose = await ssrThenHydrate(
      () =>
        Show({
          when: on,
          fallback: jsx("p", { class: "muted", children: "hidden" }),
          children: jsx("p", { class: "on", children: "visible" }),
        }),
      container,
    )
    expect(container.textContent).toBe("visible")
    on.set(false)
    await flush()
    expect(container.textContent).toBe("hidden")
    const fb = container.querySelector("p.muted")!
    expect(fb.textContent).toBe("hidden")
    on.set(true)
    await flush()
    expect(container.textContent).toBe("visible")
    expect(container.querySelector("p.on")!.textContent).toBe("visible")
    dispose()
  })

  it("hydrates For and re-renders on each change", async () => {
    const container = document.createElement("div")
    const list = createSignal(["a", "b"])
    const dispose = await ssrThenHydrate(
      () => For({ each: list, children: item => jsx("li", { children: item }) }),
      container,
    )
    expect(container.textContent).toBe("ab")
    list.set(["a", "b", "c"])
    await flush()
    expect(container.textContent).toBe("abc")
    dispose()
  })

  it("reuses hydrated nodes for object items on reorder", async () => {
    const container = document.createElement("div")
    const a = { id: 1 }
    const b = { id: 2 }
    const list = createSignal([a, b])
    const dispose = await ssrThenHydrate(
      () =>
        For({ each: list, children: (item: { id: number }) => jsx("li", { children: item.id }) }),
      container,
    )
    expect(container.textContent).toBe("12")
    list.set([b, a])
    await flush()
    // 水合采纳的节点按引用复用,顺序跟随数据
    expect(container.textContent).toBe("21")
    dispose()
  })

  it("hydrates ErrorBoundary fallback", async () => {
    const container = document.createElement("div")
    const Boom = (): Node => {
      throw new Error("boom")
    }
    const dispose = await ssrThenHydrate(
      () =>
        ErrorBoundary({
          fallback: "fallback",
          children: () => jsx(Boom, {}),
        }),
      container,
    )
    expect(container.textContent).toBe("fallback")
    dispose()
  })

  it("hydrates Suspend and swaps in client content from a lazy module", async () => {
    const container = document.createElement("div")
    const { promise, resolve } = Promise.withResolvers<Component>()
    const Card = lazy(() => promise)
    const App = (): Node => Suspend({ fallback: "loading", children: jsx(Card, {}) })
    // 先落定模块：SSR 时组件产出字符串，客户端水合后产出真实节点并换入
    resolve(() => jsx("span", { children: "lazy" }))
    const dispose = await ssrThenHydrate(() => App(), container)
    expect(container.innerHTML).toContain("<!--suspend-->")
    expect(container.textContent).toBe("lazy")
    dispose()
  })

  it("hydrates a still-pending lazy module: adopts SSR content, swaps on settle", async () => {
    const container = document.createElement("div")
    // SSR 阶段：模块已加载，输出 resolved 内容
    const serverCard = lazy(() => Promise.resolve(() => jsx("span", { children: "lazy" })))
    const serverApp = (): Node => Suspend({ fallback: "loading", children: jsx(serverCard, {}) })
    setSSRRuntime(ssrRuntime)
    try {
      container.innerHTML = await renderToFragment(serverApp)
    } finally {
      setSSRRuntime(null)
    }
    expect(container.textContent).toBe("lazy")

    // 客户端：全新 lazy 实例，模块未加载完成（pending）——水合必须静态采纳
    // SSR 内容（无 fallback 闪烁），模块 settle 后再换入客户端节点。
    const { promise, resolve } = Promise.withResolvers<Component>()
    const clientCard = lazy(() => promise)
    const clientApp = (): Node => Suspend({ fallback: "loading", children: jsx(clientCard, {}) })
    const dispose = hydrate(clientApp, container)
    expect(container.textContent).toBe("lazy")
    resolve(() => jsx("span", { children: "client" }))
    await promise
    await flush()
    expect(container.textContent).toBe("client")
    dispose()
  })

  it("hydrates Show rendering its fallback branch from SSR", async () => {
    const container = document.createElement("div")
    const dispose = await ssrThenHydrate(
      () => Show({ when: false, fallback: "off", children: "on" }),
      container,
    )
    expect(container.textContent).toBe("off")
    dispose()
  })

  it("strict mode throws on mismatch instead of warn", async () => {
    const container = document.createElement("div")
    // SSR:真分支 <b>on</b>;客户端初始 when=false → fallback 文本错位
    container.innerHTML = "<!--show--><b>on</b>"
    const on = createSignal(false)
    expect(() =>
      hydrate(
        () => Show({ when: on, fallback: "off", children: jsx("b", { children: "on" }) }),
        container,
        { strict: true },
      ),
    ).toThrow(/expected text node/)
  })

  it("mismatch warnings carry position and element context", async () => {
    const container = document.createElement("div")
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    try {
      // SSR: <b>42</b>;客户端渲染 <b>43</b> → b 内文本错位
      container.innerHTML = "<div><b>42</b></div>"
      const dispose = hydrate(
        () => jsx("div", { children: jsx("b", { children: 43 }) }),
        container,
        {
          recover: "warn",
        },
      )
      dispose()
    } finally {
      console.error = orig
    }
    const msg = errors.join("\n")
    expect(msg).toContain("text mismatch")
    expect(msg).toContain("inside <div><b>")
    expect(msg).toContain("at node")
  })

  it("restores embedded signal state with bare hydrate() (no separate API)", async () => {
    const container = document.createElement("div")
    container.innerHTML =
      '<div><!---->42</div><script id="kiko-state" type="application/json">{"v":1,"s":[42]}</script>'
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    const holder: { current: Signal.State<number> | null } = { current: null }
    try {
      const dispose = hydrate(() => {
        const client = createSignal(0)
        holder.current = client
        return jsx("div", { children: client })
      }, container)
      expect(holder.current?.get()).toBe(42)
      // 状态脚本留在容器内（真实页面结构）：只断言水合的 div 内容
      expect(container.querySelector("div")?.textContent).toBe("42")
      dispose()
    } finally {
      console.error = orig
    }
    expect(errors.join("\n")).not.toContain("signal state")
  })

  it("hydrates keyed For passing item accessors", async () => {
    const container = document.createElement("div")
    const list = createSignal([
      { id: 1, v: "a" },
      { id: 2, v: "b" },
    ])
    const dispose = await ssrThenHydrate(
      () =>
        For({
          each: list,
          getKey: item => item.id,
          children: item => {
            // keyed 语义:accessor 必须在绑定中读取(item().v 快照读不会更新);
            // 与客户端 keyed For 测试同构
            const v = new Signal.Computed(() => (item() as { v: string }).v)
            return jsx("li", { children: v })
          },
        }),
      container,
    )
    expect(container.textContent).toBe("ab")
    list.set([
      { id: 1, v: "A" },
      { id: 2, v: "b" },
    ])
    await flush()
    await flush() // keyed 原地更新是两跳:For render → state.set → 绑定 watcher
    expect(container.textContent).toBe("Ab")
    dispose()
  })

  it("hydrates keyed For: append keeps surviving nodes attached (D4)", async () => {
    const container = document.createElement("div")
    const list = createSignal([{ id: 1 }, { id: 2 }])
    const dispose = await ssrThenHydrate(
      () =>
        For({
          each: list,
          getKey: item => item.id,
          children: item => {
            const id = new Signal.Computed(() => item().id)
            return jsx("li", { children: jsx("span", { children: id }) })
          },
        }),
      container,
    )
    const lis = Array.from(container.querySelectorAll("li"))
    expect(lis.map(n => n.textContent)).toEqual(["1", "2"])

    list.set([{ id: 1 }, { id: 2 }, { id: 3 }])
    await flush()
    const after = Array.from(container.querySelectorAll("li"))
    expect(after.map(n => n.textContent)).toEqual(["1", "2", "3"])
    // 存活条目的节点是同一引用,未被拆除重挂
    expect(after[0]).toBe(lis[0])
    expect(after[1]).toBe(lis[1])
    dispose()
  })

  it("hydrates For with duplicate items: adopts every entry, rebuilds on duplicate update", async () => {
    const container = document.createElement("div")
    const list = createSignal(["x", "x"])
    const dispose = await ssrThenHydrate(
      () => For({ each: list, children: item => jsx("li", { children: item }) }),
      container,
    )
    // 采纳期游标逐项消费:重复条目也各得节点
    expect(container.querySelectorAll("li").length).toBe(2)

    list.set(["x"])
    await flush()
    expect(container.textContent).toBe("x")

    // 更新期出现重复身份 → 回退整表重建(全部新节点)
    const before = Array.from(container.querySelectorAll("li"))
    list.set(["x", "x"])
    await flush()
    const after = Array.from(container.querySelectorAll("li"))
    expect(after.map(n => n.textContent)).toEqual(["x", "x"])
    expect(after[0]).not.toBe(before[0])
    dispose()
  })

  it("hydrates Show: static branches keep node identity across toggles", async () => {
    const container = document.createElement("div")
    const on = createSignal(true)
    const dispose = await ssrThenHydrate(
      () => Show({ when: on, fallback: "off", children: jsx("b", { children: "on" }) }),
      container,
    )
    const b = container.querySelector("b")!
    expect(container.textContent).toBe("on")
    on.set(false)
    await flush()
    expect(container.textContent).toBe("off")
    on.set(true)
    await flush()
    // 静态分支换出保留 watcher,换回复用同一节点(绑定仍存活)
    expect(container.querySelector("b")).toBe(b)
    dispose()
  })

  it("hydrates Suspend whose signal value is a mixed array", async () => {
    const container = document.createElement("div")
    const { promise, resolve } = Promise.withResolvers<Node>()
    const state = createSignal<unknown>(["a", promise])
    // 手写 SSR 产物结构(流式模式下未决 promise 会先输出 fallback;
    // renderToFragment 会 await 未决 promise,无法在测试里直接产出该结构)
    container.innerHTML = "<!--suspend-->loading<!--/suspend-->"
    const dispose = hydrate(() => Suspend({ fallback: "loading", children: state }), container)
    // 初始 settle:数组含未决 promise → 保留已采纳的 fallback 内容
    expect(container.textContent).toBe("loading")
    resolve(jsx("b", { children: "async" }))
    await promise
    await flush()
    // settle 后换入混合数组:同步项 + 已解析节点
    expect(container.textContent).toBe("aasync")
    dispose()
  })

  it("hydrates a scoped Style element from SSR output", async () => {
    const container = document.createElement("div")
    const dispose = await ssrThenHydrate(
      () =>
        jsx("main", {
          children: [
            jsx("style", { children: ".card { color: red }" }),
            jsx("p", { class: "card", children: "x" }),
          ],
        }),
      container,
    )
    const styleEl = container.querySelector("style")!
    expect(styleEl.textContent).toMatch(/data-kiko-v\d+/)
    const main = container.firstChild as HTMLElement
    expect(Array.from(main.attributes).some(a => a.name.startsWith("data-kiko-v"))).toBe(true)
    dispose()
  })

  it("dispose cleans up watchers", async () => {
    const container = document.createElement("div")
    const count = createSignal(1)
    const dispose = await ssrThenHydrate(() => jsx("p", { children: count }), container)
    dispose()
    count.set(99)
    await flush()
    expect(container.textContent).toBe("1")
  })

  it("fires a component ref with the adopted root element", async () => {
    const container = document.createElement("div")
    const seen: Element[] = []
    const Card = (): Node => jsx("article", { children: jsx("h2", { children: "t" }) })
    // ref 是 jsx 层属性：水合期推迟到元素采纳完成后触发
    const dispose = await ssrThenHydrate(
      () => jsx(Card, { ref: (el: Element) => void seen.push(el) }),
      container,
    )
    expect(seen.length).toBe(1)
    expect((seen[0] as HTMLElement).tagName).toBe("ARTICLE")
    dispose()
  })
})

describe("hydrated reactivity (post-hydration bindings)", () => {
  it("hydrated Show calls function children with the truthy value and re-runs on change", async () => {
    const container = document.createElement("div")
    const count = createSignal(1)
    const dispose = await ssrThenHydrate(
      () =>
        Show({
          when: count,
          fallback: "off",
          children: (n: number) => jsx("b", { children: `v=${n}` }),
        }),
      container,
    )
    expect(container.textContent).toBe("v=1")
    count.set(2)
    await flush()
    expect(container.textContent).toBe("v=2")
    dispose()
  })

  it("hydrated ErrorBoundary re-runs children when their signals change", async () => {
    const container = document.createElement("div")
    const flag = createSignal(true)
    const dispose = await ssrThenHydrate(
      () =>
        ErrorBoundary({
          children: () =>
            flag.get() ? jsx("p", { children: "on" }) : jsx("p", { children: "off" }),
        }),
      container,
    )
    expect(container.textContent).toBe("on")
    flag.set(false)
    await flush()
    // 修复前:水合后 ErrorBoundary 无 watcher,children 信号变化不重渲染
    expect(container.textContent).toBe("off")
    dispose()
  })

  it("hydrated Suspend re-renders when the children signal changes", async () => {
    const container = document.createElement("div")
    const state = createSignal<unknown>("a")
    const dispose = await ssrThenHydrate(
      () => Suspend({ fallback: jsx("span", { children: "loading" }), children: state }),
      container,
    )
    expect(container.textContent).toBe("a")
    state.set("b")
    await flush()
    // 修复前:水合后 Suspend 不订阅信号,变化被忽略
    expect(container.textContent).toBe("b")
    dispose()
  })

  it("hydrated Show with a direct Style call rebuilds on toggle", async () => {
    const container = document.createElement("div")
    const show = createSignal(true)
    const dispose = await ssrThenHydrate(
      () =>
        jsx("div", {
          children: Show({
            when: show,
            fallback: jsx("span", { children: "off" }),
            children: Style({ children: ".x { color: red }" }),
          }),
        }),
      container,
    )
    expect(container.querySelector("style")).not.toBeNull()
    show.set(false)
    await flush()
    expect(container.textContent).toBe("off")
    show.set(true)
    await flush()
    // 修复前:hydrateStyle 的 PendingNode 无 rebuild → toNodes 兜底成 "[object Object]"
    expect(container.textContent).not.toContain("[object Object]")
    // rebuild 后的 Style 是 constructable sheet 锚点(注释):scope attr 落在 div 上
    const host = container.firstElementChild as HTMLElement
    expect(Array.from(host.attributes).some(a => a.name.startsWith("data-kiko-v"))).toBe(true)
    dispose()
  })

  it("hydrated Show swaps in a Style branch that was not rendered by SSR", async () => {
    // SSR renders the fallback branch only; the client `<Style>` child is a
    // hydration-era PendingNode. Toggling in must rebuild it via the client
    // Style path (not stringify it as "[object Object]" or leave it unstyled).
    const container = document.createElement("div")
    const show = createSignal(false)
    const dispose = await ssrThenHydrate(
      () =>
        jsx("div", {
          children: Show({
            when: show,
            fallback: jsx("span", { children: "off" }),
            children: Style({ children: ".x { color: red }" }),
          }),
        }),
      container,
    )
    expect(container.textContent).toBe("off")
    show.set(true)
    await flush()
    expect(container.textContent).not.toContain("[object Object]")
    const host = container.firstElementChild as HTMLElement
    // Rebuilt client <Style> is a constructable-sheet anchor; the scope attr
    // is applied to its nearest ancestor element.
    expect(Array.from(host.attributes).some(a => a.name.startsWith("data-kiko-v"))).toBe(true)
    dispose()
  })

  it("hydrated Show swaps in a fragment branch that was not rendered by SSR", async () => {
    const container = document.createElement("div")
    const show = createSignal(false)
    const dispose = await ssrThenHydrate(
      () =>
        jsx("div", {
          children: Show({
            when: show,
            fallback: jsx("span", { children: "off" }),
            children: Fragment({
              children: [jsx("b", { children: "one" }), jsx("i", { children: "two" })],
            }),
          }),
        }),
      container,
    )
    show.set(true)
    await flush()
    expect(container.querySelector("b")?.textContent).toBe("one")
    expect(container.querySelector("i")?.textContent).toBe("two")
    expect(container.textContent).not.toContain("[object Object]")
    dispose()
  })

  it("hydrated Show skips a redundant swap when a truthy signal changes to another truthy value", async () => {
    const container = document.createElement("div")
    const flag = createSignal<unknown>(true)
    const dispose = await ssrThenHydrate(
      () => Show({ when: flag, fallback: "off", children: jsx("b", { children: "on" }) }),
      container,
    )
    const node = container.querySelector("b")!
    // truthy → truthy (different value, same static branch): the branch value
    // is identical, so after the first toggle establishes the cache, the next
    // toggle is a no-op and the node identity is kept.
    flag.set(1)
    await flush()
    flag.set(2)
    await flush()
    expect(container.querySelector("b")).toBe(node)
    expect(container.textContent).toBe("on")
    dispose()
  })

  it("hydrated Show re-evaluates function children each time the truthy value changes", async () => {
    const container = document.createElement("div")
    const flag = createSignal(1)
    const dispose = await ssrThenHydrate(
      () =>
        Show({
          when: flag,
          fallback: "off",
          children: (n: number) => jsx("b", { children: `v=${n}` }),
        }),
      container,
    )
    expect(container.textContent).toBe("v=1")
    flag.set(2)
    await flush()
    expect(container.textContent).toBe("v=2")
    flag.set(3)
    await flush()
    expect(container.textContent).toBe("v=3")
    dispose()
  })

  it("a ref on a non-element component inside hydrated function Show warns instead of throwing", async () => {
    const container = document.createElement("div")
    const flag = createSignal(1)
    const TextOnly = (): string => "text"
    const root = () =>
      Show({
        when: flag,
        fallback: "off",
        children: (n: number) => jsx(TextOnly as never, { ref: () => {}, "data-n": n }),
      })
    setSSRRuntime(ssrRuntime)
    try {
      container.innerHTML = await renderToFragment(root)
    } finally {
      setSSRRuntime(null)
    }
    const warns: string[] = []
    const origWarn = console.warn
    console.warn = (m: unknown) => warns.push(String(m))
    const errors: string[] = []
    const origError = console.error
    console.error = (m: unknown) => errors.push(String(m))
    let dispose: (() => void) | undefined
    try {
      dispose = hydrate(root, container, { recover: "warn" })
      // Changing the truthy value re-evaluates the function children; the
      // non-element component ref is reported through the plain warning path
      // (no active hydrate context at that point).
      flag.set(2)
      await flush()
    } finally {
      console.warn = origWarn
      console.error = origError
    }
    expect(container.textContent).toBe("text")
    // Initial adoption reports the ref through the structured hydrate diagnostic.
    expect(
      errors.some(e => e.includes("ref on a component that does not return a single element")),
    ).toBe(true)
    // Later re-evaluation happens outside the hydrate stack → plain warning.
    expect(
      warns.some(w => w.includes("ref on a component that does not return a single element")),
    ).toBe(true)
    dispose?.()
  })
})

describe("hydrate exception paths", () => {
  it("hydrated ErrorBoundary catches signal-driven errors and retries via reset", async () => {
    const container = document.createElement("div")
    const flag = createSignal(0)
    const reset = createSignal(0)
    const dispose = await ssrThenHydrate(
      () =>
        ErrorBoundary({
          resetSignal: reset,
          fallback: "fb",
          children: () => {
            const v = flag.get()
            if (v === 2) throw new Error("boom")
            return jsx("p", { children: `v=${v}` })
          },
        }),
      container,
    )
    expect(container.textContent).toBe("v=0")

    flag.set(2)
    await flush()
    expect(container.textContent).toBe("fb")

    flag.set(3)
    reset.set(1)
    await flush()
    await flush()
    expect(container.textContent).toBe("v=3")
    dispose()
  })

  it("hydrated ErrorBoundary supports a function fallback", async () => {
    const container = document.createElement("div")
    const Boom = (): Node => {
      throw new Error("boom")
    }
    const dispose = await ssrThenHydrate(
      () =>
        ErrorBoundary({
          fallback: (e: unknown) => `err:${(e as Error).message}`,
          children: () => jsx(Boom, {}),
        }),
      container,
    )
    expect(container.textContent).toBe("err:boom")
    dispose()
  })

  it("hydrated ErrorBoundary function fallback rebuilds on a later signal-driven error", async () => {
    // The initial SSR fallback is adopted; a *later* throw must invoke the
    // function fallback again with the error (not reuse the initial nodes).
    const container = document.createElement("div")
    const flag = createSignal(0)
    const dispose = await ssrThenHydrate(
      () =>
        ErrorBoundary({
          fallback: (e: unknown) => `err:${(e as Error).message}`,
          children: () => {
            if (flag.get() === 1) throw new Error("late")
            return jsx("p", { children: "ok" })
          },
        }),
      container,
    )
    expect(container.textContent).toBe("ok")
    flag.set(1)
    await flush()
    await flush()
    expect(container.textContent).toBe("err:late")
    dispose()
  })

  it("hydrated ErrorBoundary ignores an onError callback that throws", async () => {
    const container = document.createElement("div")
    const flag = createSignal(0)
    const dispose = await ssrThenHydrate(
      () =>
        ErrorBoundary({
          fallback: "fb",
          onError: () => {
            throw new Error("onError boom")
          },
          children: () => {
            if (flag.get() === 1) throw new Error("render boom")
            return jsx("p", { children: "ok" })
          },
        }),
      container,
    )
    flag.set(1)
    await flush()
    await flush()
    // A throwing user onError callback must not stop the fallback swap.
    expect(container.textContent).toBe("fb")
    dispose()
  })

  it("hydrated Suspend keeps fallback on rejection", async () => {
    const reported: unknown[] = []
    const originalReportError = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => {
      reported.push(e)
    }
    try {
      const { promise, reject } = Promise.withResolvers<Node>()
      const state = createSignal<unknown>(promise)
      reject(new Error("boom"))
      const container = document.createElement("div")
      const dispose = await ssrThenHydrate(
        () => Suspend({ fallback: "loading", children: state }),
        container,
      )
      expect(container.textContent).toBe("loading")
      await flush()
      expect(container.textContent).toBe("loading")
      expect(reported.length).toBeGreaterThan(0)
      expect((reported[0] as Error).message).toBe("boom")
      dispose()
    } finally {
      // @ts-ignore
      globalThis.reportError = originalReportError
    }
  })

  it("hydrated Suspend discards stale resolved promises when the signal changes", async () => {
    const container = document.createElement("div")
    const state = createSignal<unknown>("a")
    const dispose = await ssrThenHydrate(
      () => Suspend({ fallback: "loading", children: state }),
      container,
    )
    expect(container.textContent).toBe("a")

    const { promise: first, resolve: resolveFirst } = Promise.withResolvers<Node>()
    const { promise: second, resolve: resolveSecond } = Promise.withResolvers<Node>()

    state.set(first)
    await flush()
    expect(container.textContent).toBe("loading")

    state.set(second)
    await flush()
    expect(container.textContent).toBe("loading")

    resolveFirst(jsx("span", { children: "stale" }))
    await first
    await flush()
    expect(container.textContent).toBe("loading")

    resolveSecond(jsx("span", { children: "fresh" }))
    await second
    await flush()
    expect(container.textContent).toBe("fresh")
    dispose()
  })

  it("reuses cached fallback nodes across pending cycles, keeping bindings alive", async () => {
    const container = document.createElement("div")
    const state = createSignal<unknown>("a")
    const fallbackState = createSignal("F1")
    const dispose = await ssrThenHydrate(
      () => Suspend({ fallback: jsx("span", { children: fallbackState }), children: state }),
      container,
    )
    expect(container.textContent).toBe("a")

    const { promise: p1, resolve: resolve1 } = Promise.withResolvers<Node>()
    state.set(p1)
    await flush()
    const loadingSpan = container.querySelector("span")!
    expect(container.textContent).toBe("F1")

    // 缓存的 fallback 内部信号绑定存活
    fallbackState.set("F2")
    await flush()
    expect(loadingSpan.textContent).toBe("F2")

    resolve1(jsx("span", { children: "resolved" }))
    await p1
    await flush()
    expect(container.textContent).toBe("resolved")

    // 第二轮 pending 复用同一批 fallback 节点(身份复用,非重新物化)
    const { promise: p2 } = Promise.withResolvers<Node>()
    state.set(p2)
    await flush()
    expect(container.querySelector("span")).toBe(loadingSpan)
    expect(container.textContent).toBe("F2")

    // dispose 清理隐藏的缓存 fallback(绑定停止,不泄漏)
    dispose()
    fallbackState.set("F3")
    await flush()
    expect(loadingSpan.textContent).toBe("F2")
  })

  it("materializes a lazy component fallback via rebuild without consuming the cursor", async () => {
    const container = document.createElement("div")
    const state = createSignal<unknown>("a")
    const Spinner: Component = () => jsx("span", { children: "loading" })
    const dispose = await ssrThenHydrate(
      () => Suspend({ fallback: jsx(Spinner, {}), children: state }),
      container,
    )
    expect(container.textContent).toBe("a")

    const { promise, resolve } = Promise.withResolvers<Node>()
    state.set(promise)
    await flush()
    // 修复前:toNodes(KikoLazy→PendingNode) 字符串化或消费水合游标
    expect(container.textContent).toBe("loading")

    resolve(jsx("span", { children: "done" }))
    await promise
    await flush()
    expect(container.textContent).toBe("done")
    dispose()
  })

  it("a lazy module loader that throws synchronously on hydrate reports the error and keeps the fallback", async () => {
    const container = document.createElement("div")
    const state = createSignal<unknown>("a")
    const dispose = await ssrThenHydrate(
      () => Suspend({ fallback: "loading", children: state }),
      container,
    )
    expect(container.textContent).toBe("a")
    const reported: unknown[] = []
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const Broken = lazy(() => {
        throw new Error("loader boom")
      })
      state.set(jsx(Broken, null) as unknown)
      await flush()
      // The throw is captured and reported; the previously resolved content
      // stays in place rather than crashing hydration.
      expect(container.textContent).toBe("a")
      expect(reported.map(e => (e as Error).message)).toContain("loader boom")
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
    dispose()
  })

  it("swaps in a component that returns a Fragment inside hydrated Suspend", async () => {
    const container = document.createElement("div")
    const state = createSignal<unknown>("a")
    const dispose = await ssrThenHydrate(
      () => Suspend({ fallback: "loading", children: state }),
      container,
    )
    expect(container.textContent).toBe("a")
    const Pair = (): Node =>
      Fragment({ children: [jsx("b", { children: "one" }), jsx("i", { children: "two" })] })
    state.set(jsx(Pair, null))
    await flush()
    expect(container.innerHTML).toBe("<!--suspend--><b>one</b><i>two</i><!--/suspend-->")
    dispose()
  })

  it("a ref on a non-element component during late Suspend content warns and keeps the text", async () => {
    const container = document.createElement("div")
    const state = createSignal<unknown>("a")
    const dispose = await ssrThenHydrate(
      () => Suspend({ fallback: "loading", children: state }),
      container,
    )
    const warns: string[] = []
    const origWarn = console.warn
    console.warn = (m: unknown) => warns.push(String(m))
    try {
      const TextOnly = (): string => "text"
      state.set(jsx(TextOnly as never, { ref: () => {} }) as unknown)
      await flush()
    } finally {
      console.warn = origWarn
    }
    // Outside the root context a non-element component ref falls back to the
    // plain warning, and the text still renders.
    expect(container.textContent).toBe("text")
    expect(
      warns.some(w => w.includes("ref on a component that does not return a single element")),
    ).toBe(true)
    dispose()
  })

  it("reports a throwing lazy children inside hydrated Suspend instead of crashing hydration", async () => {
    const reported: unknown[] = []
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const container = document.createElement("div")
      const { promise, resolve } = Promise.withResolvers<Component>()
      const Bad = lazy(() => promise)
      const state = createSignal<unknown>("a")
      const dispose = await ssrThenHydrate(
        () => Suspend({ fallback: "loading", children: state }),
        container,
      )
      expect(container.textContent).toBe("a")
      // Loading a module that rejects during realization reports the error and
      // leaves the fallback in place.
      const { promise: badPromise, reject: rejectBad } = Promise.withResolvers<Component>()
      const BadLazy = lazy(() => badPromise)
      state.set(jsx(BadLazy, null))
      await flush()
      expect(container.textContent).toBe("loading")
      rejectBad(new Error("lazy module failed"))
      await badPromise.catch(() => {})
      await flush()
      expect(container.textContent).toBe("loading")
      void Bad
      void resolve
      dispose()
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })
})

describe("水合边界", () => {
  it("empty-string signal snapshot does not warn or steal following sibling", async () => {
    const container = document.createElement("div")
    const s = createSignal("")
    const bold = (): Node => jsx("b", { children: "bold" })
    setSSRRuntime(ssrRuntime)
    container.innerHTML = await renderToFragment(() => jsx("p", { children: [s, bold()] }))
    setSSRRuntime(null)
    expect(container.innerHTML).toBe("<p><!----><b>bold</b></p>")
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    const dispose = hydrate(() => jsx("p", { children: [s, bold()] }), container)
    console.error = orig
    expect(errors.filter(e => e.includes("expected text node")).length).toBe(0)
    expect(container.textContent).toBe("bold")
    s.set("x")
    await flush()
    expect(container.textContent).toBe("xbold")
    dispose()
  })

  it("backfills text on mismatch, keeps client truth, and warns", async () => {
    const container = document.createElement("div")
    setSSRRuntime(ssrRuntime)
    const server = createSignal(5)
    container.innerHTML = await renderToFragment(() => jsx("p", { children: server }))
    setSSRRuntime(null)
    const client = createSignal(6)
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    const dispose = hydrate(() => jsx("p", { children: client }), container, { recover: "warn" })
    console.error = orig
    expect(errors.some(e => e.startsWith("[kiko hydrate] text mismatch"))).toBe(true)
    // 客户端为准回填，避免静默保留过期的 SSR 内容
    expect(container.textContent).toBe("6")
    client.set(7)
    await flush()
    expect(container.textContent).toBe("7")
    dispose()
  })
})

describe("hydrate — 信号状态恢复", () => {
  it("restores signals in document order when child JSX is passed as props (button on/off)", async () => {
    const Child = (): Node => {
      const on = createSignal("on")
      return jsx("span", { children: on })
    }
    const Parent = (props: { children?: unknown }): Node => {
      const off = createSignal("off")
      return jsx("div", {
        children: [jsx("button", { children: off }), props.children],
      })
    }
    const root = (): Renderable => jsx(Parent, { children: jsx(Child, null) })

    const container = document.createElement("div")
    setSSRRuntime(ssrRuntime)
    startSignalCapture()
    let html = ""
    let state = ""
    try {
      html = await renderToFragment(root)
      state = serializeSignals()
    } finally {
      stopSignalCapture()
      setSSRRuntime(null)
    }
    expect(html).toBe(`<div><button><!---->off</button><span><!---->on</span></div>`)
    expect(state).toBe('{"v":1,"s":["off","on"]}')
    container.innerHTML = html

    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    let dispose: (() => void) | undefined
    try {
      dispose = hydrate(root, container, { state })
    } finally {
      console.error = orig
    }
    // 修复前：SSR 急切求值子组件先占信号槽 → 按钮文本 expected "on", found "off"
    expect(errors).toEqual([])
    expect(container.textContent).toBe("offon")
    dispose?.()
  })

  it("从序列化状态恢复信号初始值后水合", async () => {
    const container = document.createElement("div")
    // 服务端渲染时信号值为 42
    setSSRRuntime(ssrRuntime)
    const server = createSignal(42)
    container.innerHTML = await renderToFragment(() => jsx("div", { children: server }))
    setSSRRuntime(null)
    expect(container.innerHTML).toBe("<div><!---->42</div>")

    // 客户端：信号在组件内创建，初始值 0；通过状态恢复应为 42
    const holder: { current: Signal.State<number> | null } = { current: null }
    const dispose = hydrate(
      () => {
        const client = createSignal(0)
        holder.current = client
        return jsx("div", { children: client })
      },
      container,
      { state: { v: 1, s: [42] } },
    )
    expect(holder.current?.get()).toBe(42)
    expect(container.textContent).toBe("42")
    holder.current?.set(100)
    await flush()
    expect(container.textContent).toBe("100")
    dispose()
  })

  it("从 script 标签自动读取状态", async () => {
    const container = document.createElement("div")
    setSSRRuntime(ssrRuntime)
    const server = createSignal(7)
    container.innerHTML = await renderToFragment(() => jsx("div", { children: server }))
    setSSRRuntime(null)
    // 嵌入序列化状态脚本（在容器外，模拟真实场景）
    const script = document.createElement("script")
    script.id = "kiko-state"
    script.type = "application/json"
    script.textContent = '{"v":1,"s":[7]}'
    document.body.appendChild(script)

    const holder: { current: Signal.State<number> | null } = { current: null }
    const dispose = hydrate(() => {
      const client = createSignal(0)
      holder.current = client
      return jsx("div", { children: client })
    }, container)
    expect(holder.current?.get()).toBe(7)
    expect(container.textContent).toBe("7")
    dispose()
    script.remove()
  })

  it("reports a mismatch when the server serialized more signals than the client creates", () => {
    const container = document.createElement("div")
    container.innerHTML = "<div></div>"
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    const dispose = hydrate(() => jsx("div", { children: "static" }), container, {
      state: { v: 1, s: [1, 2] },
    })
    console.error = orig
    expect(errors.some(e => e.includes("signal state mismatch"))).toBe(true)
    expect(errors.some(e => e.includes("server serialized 2 signals, client created 0"))).toBe(true)
    dispose()
  })

  it("reports a mismatch when the client creates more signals than the server serialized", () => {
    const container = document.createElement("div")
    container.innerHTML = "<div></div>"
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    const dispose = hydrate(
      () => {
        createSignal(0)
        createSignal(0)
        return jsx("div", { children: "static" })
      },
      container,
      { state: { v: 1, s: [1] } },
    )
    console.error = orig
    expect(errors.some(e => e.includes("server serialized 1 signals, client created 2"))).toBe(true)
    dispose()
  })
  it("stays silent when server and client signal counts match", async () => {
    const container = document.createElement("div")
    setSSRRuntime(ssrRuntime)
    const server = createSignal(9)
    container.innerHTML = await renderToFragment(() => jsx("div", { children: server }))
    setSSRRuntime(null)
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    const dispose = hydrate(() => jsx("div", { children: createSignal(0) }), container, {
      state: { v: 1, s: [9] },
    })
    console.error = orig
    expect(container.textContent).toBe("9")
    expect(errors.some(e => e.includes("signal state mismatch"))).toBe(false)
    dispose()
  })
})

describe("NoSSR hydration — 抠洞填充", () => {
  it("采纳骨架，微任务填充真实内容", async () => {
    // ssrThenHydrate 的 await 会先放行填充微任务；此处手写同步水合以断言骨架中间态
    const container = document.createElement("div")
    const root = () =>
      jsx(NoSSR, {
        fallback: jsx("span", { children: "skel" }),
        children: () => jsx("div", { children: "real" }),
      })
    setSSRRuntime(ssrRuntime)
    try {
      container.innerHTML = await renderToFragment(root)
    } finally {
      setSSRRuntime(null)
    }
    const dispose = hydrate(root, container)
    expect(container.textContent).toBe("skel")
    await flush()
    expect(container.textContent).toBe("real")
    expect(container.querySelector("span")).toBeNull()
    expect(container.querySelector("div")).not.toBeNull()
    dispose()
  })
  it("填充内容响应式：洞内信号后续更新", async () => {
    const container = document.createElement("div")
    const text = createSignal("a")
    const dispose = await ssrThenHydrate(
      () =>
        jsx(NoSSR, {
          fallback: "skel",
          children: () => jsx("p", { children: text }),
        }),
      container,
    )
    await flush()
    expect(container.textContent).toBe("a")
    text.set("b")
    await flush()
    expect(container.textContent).toBe("b")
    dispose()
  })

  it("dispose 先于填充：取消填充，骨架保留", async () => {
    const container = document.createElement("div")
    const root = () =>
      jsx(NoSSR, {
        fallback: jsx("span", { children: "skel" }),
        children: () => jsx("div", { children: "real" }),
      })
    setSSRRuntime(ssrRuntime)
    try {
      container.innerHTML = await renderToFragment(root)
    } finally {
      setSSRRuntime(null)
    }
    const dispose = hydrate(root, container)
    dispose()
    await flush()
    expect(container.textContent).toBe("skel")
    expect(container.textContent).not.toContain("real")
  })
  it("children 抛错：上报并保留骨架", async () => {
    const container = document.createElement("div")
    const reported: unknown[] = []
    const original = globalThis.reportError
    globalThis.reportError = (err: unknown) => {
      reported.push(err)
    }
    try {
      const dispose = await ssrThenHydrate(
        () =>
          jsx(NoSSR, {
            fallback: jsx("span", { children: "skel" }),
            children: () => {
              throw new Error("hole boom")
            },
          }),
        container,
      )
      await flush()
      expect(container.textContent).toBe("skel")
      expect(reported.length).toBe(1)
      dispose()
    } finally {
      globalThis.reportError = original
    }
  })

  it("accepts pre-built children (non-function) and replaces the skeleton with them", async () => {
    const container = document.createElement("div")
    const root = () =>
      jsx(NoSSR, {
        fallback: jsx("span", { children: "skel" }),
        children: jsx("p", { children: "direct" }),
      })
    setSSRRuntime(ssrRuntime)
    try {
      container.innerHTML = await renderToFragment(root)
    } finally {
      setSSRRuntime(null)
    }
    expect(container.innerHTML).toBe("<!--nossr--><span>skel</span>")
    const dispose = hydrate(root, container)
    await flush()
    expect(container.innerHTML).toBe("<!--nossr--><p>direct</p>")
    dispose()
  })
})

describe("hydrate — public helper misuse and cleanup robustness", () => {
  it("hydrateValue called outside hydrate() throws a clear error", () => {
    expect(() => hydrateValue(jsx("div", { children: "x" }))).toThrow(
      /hydrate internals called outside of hydrate/,
    )
  })

  it("reports an exhausted cursor in warn mode without adding DOM", () => {
    const container = document.createElement("div")
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    let dispose: (() => void) | undefined
    try {
      dispose = hydrate(() => jsx("div", { children: "x" }), container, { recover: "warn" })
    } finally {
      console.error = orig
    }
    // Warn mode reports but does not rebuild; the container stays empty.
    expect(container.innerHTML).toBe("")
    expect(errors.some(e => e.includes("expected element, ran out of nodes"))).toBe(true)
    dispose?.()
  })

  it("reports a throwing root cleanup and still removes watchers", async () => {
    const container = document.createElement("div")
    const count = createSignal(1)
    container.innerHTML = await (async () => {
      setSSRRuntime(ssrRuntime)
      try {
        return await renderToFragment(() => jsx("p", { children: count }))
      } finally {
        setSSRRuntime(null)
      }
    })()
    const reported: unknown[] = []
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const dispose = hydrate(() => {
        onHydrateCleanup(() => {
          throw new Error("cleanup boom")
        })
        return jsx("p", { children: count })
      }, container)
      expect(() => dispose()).not.toThrow()
      expect(reported.map(e => (e as Error).message)).toContain("cleanup boom")
      count.set(9)
      await flush()
      // Watchers were still torn down even though a root cleanup threw.
      expect(container.textContent).toBe("1")
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })
})

describe("hydrate — 流式 Suspense fallback 区段", () => {
  it("采纳 fallback 区段并忽略传输模板/脚本，painted 内容随后换入", async () => {
    setSSRRuntime(ssrRuntime)
    let serverContainer = document.createElement("div")
    try {
      const serverPromise = Promise.resolve(jsx("p", { children: "loaded" }))
      const serverApp = () =>
        Suspend({ fallback: jsx("span", { children: "loading" }), children: serverPromise })
      const stream = renderToStream(serverApp)
      const reader = stream.getReader()
      let html = ""
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        html += value
      }
      // 模拟浏览器 DOM 解析（innerHTML 不执行脚本）：模板与脚本仍残留
      serverContainer.innerHTML = html
    } finally {
      setSSRRuntime(null)
    }
    expect(serverContainer.textContent).toContain("loading")
    const { promise, resolve } = Promise.withResolvers<Node>()
    const clientApp = () =>
      Suspend({ fallback: jsx("span", { children: "loading" }), children: promise })
    const dispose = hydrate(clientApp, serverContainer)
    expect(serverContainer.textContent).toBe("loading")
    resolve(jsx("p", { children: "client" }))
    await promise
    await flush()
    expect(serverContainer.textContent).toBe("client")
    dispose()
  })
})

describe("hydrate — adversarial markup and XSS", () => {
  it("adopts escaped SSR text as text without creating elements", async () => {
    const container = document.createElement("div")
    const payload = `<img src=x onerror=alert(1)> & "quotes" 'single'`
    const dispose = await ssrThenHydrate(() => jsx("p", { children: payload }), container)
    // The escaped SSR text parses back into a text node; hydration must adopt
    // it as text, never as markup.
    expect(container.querySelectorAll("img").length).toBe(0)
    expect(container.textContent).toBe(payload)
    dispose()
  })

  it("replays attributes and listeners over SSR markup (the client props win)", async () => {
    const container = document.createElement("div")
    container.innerHTML = await (async () => {
      setSSRRuntime(ssrRuntime)
      try {
        return await renderToFragment(() =>
          jsx("button", { class: "srv", title: "srv", disabled: true, children: "go" }),
        )
      } finally {
        setSSRRuntime(null)
      }
    })()
    let clicks = 0
    const dispose = hydrate(
      () =>
        jsx("button", {
          class: "cli",
          title: "cli",
          disabled: false,
          onClick: () => clicks++,
          children: "go",
        }),
      container,
    )
    const button = container.querySelector("button")!
    // Client props are replayed onto the adopted element (truth is client-side).
    expect(button.className).toBe("cli")
    expect(button.getAttribute("title")).toBe("cli")
    expect(button.hasAttribute("disabled")).toBe(false)
    button.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    expect(clicks).toBe(1)
    dispose()
  })

  it("a hostile state script is parsed as data and never executes as markup", async () => {
    // Generate the real page (state script + escaped text) from renderToPage:
    // serializeSignals escapes `<` so the browser sees JSON text, and the text
    // node is HTML-escaped. Hydration must restore the payload intact and
    // create no element from it.
    const { renderToPage } = await import("../src/ssr-page")
    const payload = `</script><img src=x onerror=alert(1)>`
    setSSRRuntime(ssrRuntime)
    let page: { html: string; stateScript: string }
    try {
      page = await renderToPage(() => {
        const sig = createSignal(payload)
        return jsx("div", { children: sig })
      })
    } finally {
      setSSRRuntime(null)
    }
    expect(page.html).not.toContain("<img")
    expect(page.stateScript).not.toContain("</script><img")
    const container = document.createElement("div")
    container.innerHTML = page.html + page.stateScript
    expect(container.querySelectorAll("img").length).toBe(0)
    let restored: unknown
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    const dispose = hydrate(() => {
      const sig = createSignal<string>("client-default")
      restored = sig.get()
      return jsx("div", { children: sig })
    }, container)
    console.error = orig
    expect(restored).toBe(payload)
    expect(container.querySelectorAll("img").length).toBe(0)
    expect(container.querySelector("div")!.textContent).toBe(payload)
    expect(errors).toEqual([])
    dispose()
  })

  it("removes attacker-supplied extra nodes when recovering in client mode", async () => {
    const container = document.createElement("div")
    container.innerHTML =
      "<p>ok</p><script>window.__pwned=1</script><img src=x onerror=alert(1)><i>stale</i>"
    const { value: dispose, errors: logged } = captureConsoleError(() =>
      hydrate(() => jsx("p", { children: "ok" }), container, { recover: "client" }),
    )
    expect(container.innerHTML).toBe("<p>ok</p>")
    expect(logged.some(e => e.includes("unmatched nodes remain in container"))).toBe(true)
    dispose()
  })

  it("ignores and removes streaming transfer nodes (template + apply script) at the root", () => {
    const container = document.createElement("div")
    container.innerHTML =
      '<p>ok</p><template data-kiko-suspend="5"><b>late</b></template>' +
      '<script data-kiko-suspend-apply="5"></script>'
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    let dispose: (() => void) | undefined
    try {
      dispose = hydrate(() => jsx("p", { children: "ok" }), container)
    } finally {
      console.error = orig
    }
    // Transfer metadata is dropped (not reported as unmatched, not left in DOM).
    expect(container.innerHTML).toBe("<p>ok</p>")
    expect(errors).toEqual([])
    dispose?.()
  })

  it("real client nodes adopt same-shape server nodes and replace mismatched ones", async () => {
    const container = document.createElement("div")
    container.innerHTML = await (async () => {
      setSSRRuntime(ssrRuntime)
      try {
        return await renderToFragment(() =>
          jsx("div", { children: jsx("span", { children: "srv" }) }),
        )
      } finally {
        setSSRRuntime(null)
      }
    })()
    const serverSpan = container.querySelector("span")!
    // Same-shape client node: the server node is adopted (identity kept).
    const same = document.createElement("span")
    same.textContent = "srv"
    const disposeSame = hydrate(() => jsx("div", { children: same }), container)
    expect(container.querySelector("span")).toBe(serverSpan)
    expect(container.firstElementChild!.firstChild).toBe(serverSpan)
    disposeSame()

    // Mismatched client node: in client-recover mode the server node is
    // replaced by the client node.
    container.innerHTML = await (async () => {
      setSSRRuntime(ssrRuntime)
      try {
        return await renderToFragment(() =>
          jsx("div", { children: jsx("span", { children: "srv" }) }),
        )
      } finally {
        setSSRRuntime(null)
      }
    })()
    const em = document.createElement("em")
    em.textContent = "cli"
    const { value: disposeMismatch, errors } = captureConsoleError(() =>
      hydrate(() => jsx("div", { children: em }), container, { recover: "client" }),
    )
    expect(container.innerHTML).toBe("<div><em>cli</em></div>")
    expect(container.querySelector("em")).toBe(em)
    expect(errors.some(e => e.includes("node mismatch"))).toBe(true)
    disposeMismatch()
  })

  it("walks a deeply nested adversarial tree without cascading corruption", async () => {
    // Simulate a server tree that differs from the client at every level but
    // has the same shape; recovery must replace each level and leave a clean
    // client tree.
    const container = document.createElement("div")
    container.innerHTML = "<div><section><b>srv</b><i>srv2</i></section></div>"
    const { value: dispose, errors } = captureConsoleError(() =>
      hydrate(
        () =>
          jsx("div", {
            children: jsx("section", {
              children: [jsx("b", { children: "cli" }), jsx("i", { children: "cli2" })],
            }),
          }),
        container,
        { recover: "client" },
      ),
    )
    expect(container.textContent).toBe("clicli2")
    expect(errors.filter(e => e.includes("text mismatch")).length).toBe(2)
    dispose()
  })
})

describe("hydrate — streaming output end to end", () => {
  it("hydrates a full page (html + state script) produced by renderToPage", async () => {
    const { renderToPage } = await import("../src/ssr-page")
    setSSRRuntime(ssrRuntime)
    let page: { html: string; stateScript: string }
    try {
      page = await renderToPage(() => {
        // Signals are created inside the render so renderToPage's capture
        // window records them (module-level / pre-created signals are not).
        const serverCount = createSignal(5)
        const serverName = createSignal("server")
        return jsx("main", {
          children: [jsx("p", { children: serverCount }), jsx("span", { children: serverName })],
        })
      })
    } finally {
      setSSRRuntime(null)
    }
    const { html, stateScript } = page
    const container = document.createElement("div")
    container.innerHTML = html + stateScript
    // Client creates its signals *inside* the hydrate root (where the restore
    // window is active) with different defaults; state restores the server
    // snapshot, then reactivity continues.
    let clientCount!: Signal.State<number>
    let clientName!: Signal.State<string>
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    let dispose: (() => void) | undefined
    try {
      dispose = hydrate(() => {
        clientCount = createSignal(0)
        clientName = createSignal("")
        return jsx("main", {
          children: [jsx("p", { children: clientCount }), jsx("span", { children: clientName })],
        })
      }, container)
    } finally {
      console.error = orig
    }
    expect(errors).toEqual([])
    expect(clientCount.get()).toBe(5)
    expect(clientName.get()).toBe("server")
    expect(container.querySelector("main")!.textContent).toBe("5server")
    clientCount.set(9)
    await flush()
    expect(container.querySelector("main")!.textContent).toBe("9server")
    dispose?.()
  })

  it("hydrates a streamed Suspend page: adopts fallback then swaps in late content", async () => {
    const { renderToStreamPage } = await import("../src/ssr-page")
    setSSRRuntime(ssrRuntime)
    const stream = renderToStreamPage(() => {
      const head = createSignal("head")
      return jsx("div", {
        children: [
          head,
          jsx(Suspend, {
            fallback: jsx("p", { children: "loading" }),
            children: new Promise(resolve =>
              setTimeout(() => resolve(jsx("b", { children: "late" })), 5),
            ),
          }),
        ],
      })
    })
    setSSRRuntime(null)
    const reader = stream.getReader()
    let html = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      html += value
    }
    // Place the server output in a container, then hydrate with a fresh
    // client-side pending promise: the adopted fallback is swapped for the
    // client's late content.
    const container = document.createElement("div")
    container.innerHTML = html
    expect(container.textContent).toContain("loading")
    const { promise, resolve } = Promise.withResolvers<Node>()
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    let clientHead!: Signal.State<string>
    const dispose = hydrate(() => {
      // Signals are created inside the hydrate root so they consume the
      // server snapshot (head → "head", nothing left for the late content).
      clientHead = createSignal("client-head")
      return jsx("div", {
        children: [
          clientHead,
          jsx(Suspend, {
            fallback: jsx("p", { children: "loading" }),
            children: promise,
          }),
        ],
      })
    }, container)
    console.error = orig
    resolve(jsx("b", { children: "client-late" }))
    await promise
    await flush()
    expect(container.textContent).toContain("client-late")
    expect(errors).toEqual([])
    dispose()
  })
})

describe("hydrate — D2/D3 root args and control-flow alignment", () => {
  it("accepts a root thunk, a root lazy node (<App />), and a real node root", () => {
    const App = (): Node => jsx("p", { children: "hello" })

    const thunkContainer = document.createElement("div")
    thunkContainer.innerHTML = "<p>hello</p>"
    const disposeThunk = hydrate(() => jsx(App, {}), thunkContainer)
    expect(thunkContainer.innerHTML).toBe("<p>hello</p>")
    disposeThunk()

    const lazyContainer = document.createElement("div")
    lazyContainer.innerHTML = "<p>hello</p>"
    const disposeLazy = hydrate(jsx(App, {}), lazyContainer)
    expect(lazyContainer.innerHTML).toBe("<p>hello</p>")
    disposeLazy()

    const nodeContainer = document.createElement("div")
    nodeContainer.innerHTML = "<p>hello</p>"
    const node = document.createElement("p")
    node.textContent = "hello"
    const disposeNode = hydrate(node, nodeContainer)
    expect(nodeContainer.innerHTML).toBe("<p>hello</p>")
    disposeNode()

    const signalContainer = document.createElement("div")
    signalContainer.innerHTML = "<!---->x"
    const sig = new Signal.State("x")
    const disposeSignal = hydrate(sig, signalContainer)
    expect(signalContainer.textContent).toBe("x")
    disposeSignal()
  })

  it("does not call a branded reactive root as a thunk", async () => {
    const state = new Signal.State("branded")
    let calls = 0
    const branded = (() => {
      calls++
      throw new Error("branded reactive root must not be called as a thunk")
    }) as unknown as (() => string) & { get: () => string; signal: typeof state }
    branded.get = () => state.get()
    branded.signal = state
    Object.defineProperty(branded, Symbol.for("kiko.reactive-node"), { value: true })

    const container = document.createElement("div")
    container.innerHTML = "<!---->branded"
    const dispose = hydrate(branded, container)
    expect(calls).toBe(0)
    expect(container.textContent).toBe("branded")
    state.set("updated")
    await flush()
    expect(container.textContent).toBe("updated")
    dispose()
  })

  it("hydrates a Show function fallback receiving the falsy condition and re-runs it", async () => {
    const container = document.createElement("div")
    const flag = createSignal<unknown>(false)
    const seen: unknown[] = []
    const dispose = await ssrThenHydrate(
      () =>
        Show({
          when: flag,
          children: "on",
          fallback: (v: unknown) => {
            seen.push(v)
            return jsx("i", { children: `off:${String(v)}` })
          },
        }),
      container,
    )
    expect(container.textContent).toBe("off:false")
    seen.length = 0
    flag.set(0)
    await flush()
    expect(container.textContent).toBe("off:0")
    flag.set(null)
    await flush()
    expect(container.textContent).toBe("off:null")
    flag.set(true)
    await flush()
    expect(container.textContent).toBe("on")
    expect(seen).toEqual([0, null])
    dispose()
  })

  it("hydrates Show with JS truthiness (NaN, 0n, -0 and '' are falsy)", async () => {
    for (const falsy of [NaN, 0n, -0, ""]) {
      const container = document.createElement("div")
      const dispose = await ssrThenHydrate(
        () => Show({ when: falsy, fallback: "off", children: "on" }),
        container,
      )
      expect(container.textContent).toBe("off")
      dispose()
    }
  })

  it("hydrates Show: a static fallback keeps its bindings while a function child toggles", async () => {
    const container = document.createElement("div")
    const when = createSignal(true)
    const label = createSignal("a")
    const dispose = await ssrThenHydrate(
      () =>
        Show({
          when,
          fallback: jsx("span", { children: label }),
          children: () => jsx("b", { children: "on" }),
        }),
      container,
    )
    expect(container.textContent).toBe("on")
    when.set(false)
    await flush()
    expect(container.textContent).toBe("a")
    when.set(true)
    await flush()
    expect(container.textContent).toBe("on")
    when.set(false)
    await flush()
    expect(container.textContent).toBe("a")
    label.set("b")
    await flush()
    expect(container.textContent).toBe("b")
    dispose()
  })

  it("disposes a hydrated Show function fallback owner when the branch swaps out", async () => {
    const container = document.createElement("div")
    const when = createSignal(false)
    const count = createSignal(0)
    let runs = 0
    const dispose = await ssrThenHydrate(
      () =>
        Show({
          when,
          children: "on",
          fallback: () => {
            effect(() => {
              count.get()
              runs++
            })
            return jsx("span", { children: "off" })
          },
        }),
      container,
    )
    expect(container.textContent).toBe("off")
    expect(runs).toBe(1)
    when.set(true)
    await flush()
    expect(container.textContent).toBe("on")
    count.set(1)
    await flush()
    expect(runs).toBe(1)
    dispose()
  })

  it("disposes a hydrated Show function child owner when the truthiness flips", async () => {
    const container = document.createElement("div")
    const when = createSignal(true)
    const count = createSignal(0)
    let runs = 0
    const dispose = await ssrThenHydrate(
      () =>
        Show({
          when,
          fallback: "off",
          children: () => {
            effect(() => {
              count.get()
              runs++
            })
            return jsx("span", { children: "on" })
          },
        }),
      container,
    )
    expect(container.textContent).toBe("on")
    expect(runs).toBe(1)
    when.set(false)
    await flush()
    expect(container.textContent).toBe("off")
    count.set(1)
    await flush()
    expect(runs).toBe(1)
    dispose()
  })

  it("hydrates keyed For with direct {item}/{index} bindings and updates them in place", async () => {
    const container = document.createElement("div")
    const list = createSignal(["a", "b"])
    const shapes: Array<{ item: boolean; index: boolean }> = []
    const dispose = await ssrThenHydrate(
      () =>
        For({
          each: list,
          getKey: item => item,
          children: (item, index) => {
            shapes.push({ item: isReactiveNode(item), index: isReactiveNode(index) })
            return jsx("li", { children: [item, ":", index] })
          },
        }),
      container,
    )
    const texts = (): Array<string | null> =>
      Array.from(container.querySelectorAll("li")).map(li => li.textContent)
    expect(texts()).toEqual(["a:0", "b:1"])
    expect(shapes.every(s => s.item && s.index)).toBe(true)
    expect(shapes.length).toBe(4) // 2 SSR + 2 hydration adoptions

    // Reorder: keyed entries survive, their index bindings update in place.
    list.set(["b", "a"])
    await flush()
    await flush()
    expect(texts()).toEqual(["b:0", "a:1"])
    // Keyed entries update in place: children never re-run on value/reorder.
    expect(shapes.length).toBe(4)
    dispose()
  })

  it("hydrates non-keyed For with a reactive index that updates on reorder", async () => {
    const a = { id: 1 }
    const b = { id: 2 }
    const container = document.createElement("div")
    const list = createSignal([a, b])
    const runs: number[] = []
    const dispose = await ssrThenHydrate(
      () =>
        For({
          each: list,
          children: (item, index) => {
            runs.push(item.id)
            return jsx("li", { children: [`${item.id}@`, index] })
          },
        }),
      container,
    )
    const texts = (): Array<string | null> =>
      Array.from(container.querySelectorAll("li")).map(li => li.textContent)
    expect(texts()).toEqual(["1@0", "2@1"])
    runs.length = 0
    list.set([b, a])
    await flush()
    await flush()
    expect(texts()).toEqual(["2@0", "1@1"])
    expect(runs).toEqual([])
    dispose()
  })

  it("rejects plain getter functions as Show when / For each during hydration", () => {
    const s = createSignal(true)
    const container = document.createElement("div")
    expect(() =>
      hydrate(
        () => Show({ when: (() => s.get()) as unknown as boolean, children: "x" }),
        container,
      ),
    ).toThrow(/<Show> when=\.\.\. received a plain function/)

    const list = createSignal([1])
    expect(() =>
      hydrate(
        () =>
          For({
            each: (() => list.get()) as unknown as readonly number[],
            children: (n: number) => jsx("li", { children: String(n) }),
          }),
        container,
      ),
    ).toThrow(/<For> each=\.\.\. received a plain function/)
  })

  it("throws a TypeError for duplicate keyed For keys during hydration adoption", () => {
    const container = document.createElement("div")
    container.innerHTML = `<!--for--><li><!---->a</li><li><!---->b</li>`
    const list = createSignal([
      { id: 1, v: "a" },
      { id: 1, v: "b" },
    ])
    expect(() =>
      hydrate(
        () =>
          For({
            each: list,
            getKey: item => item.id,
            children: item => jsx("li", { children: item }),
          }),
        container,
      ),
    ).toThrow(/duplicate key/)
  })

  it("rejects a plain function child during hydration instead of dropping it", () => {
    const container = document.createElement("div")
    container.innerHTML = "<div></div>"
    expect(() =>
      hydrate(() => jsx("div", { children: (() => "nope") as never }), container),
    ).toThrow(/plain function was passed where a node\/value is rendered/)
  })

  it("hydrates Suspend with a children thunk (called once per render)", async () => {
    const container = document.createElement("div")
    let calls = 0
    const root = (): Renderable =>
      Suspend({
        fallback: "loading",
        children: () => {
          calls++
          return jsx("b", { children: "ok" })
        },
      })
    setSSRRuntime(ssrRuntime)
    try {
      container.innerHTML = await renderToFragment(root)
    } finally {
      setSSRRuntime(null)
    }
    expect(calls).toBe(1)
    calls = 0
    const dispose = hydrate(root, container)
    expect(calls).toBe(1)
    expect(container.textContent).toBe("ok")
    dispose()
  })

  it("hydrates Suspend with a fallback thunk and re-creates it on each pending", async () => {
    const container = document.createElement("div")
    const { promise, resolve } = Promise.withResolvers<Node>()
    const state = createSignal<unknown>("one")
    let fallbackRuns = 0
    const dispose = await ssrThenHydrate(
      () =>
        Suspend({
          fallback: () => {
            fallbackRuns++
            return jsx("span", { children: `loading-${fallbackRuns}` })
          },
          children: state,
        }),
      container,
    )
    expect(container.textContent).toBe("one")
    state.set(promise)
    await flush()
    await flush()
    expect(container.textContent).toBe("loading-1")
    expect(fallbackRuns).toBe(1)
    resolve(jsx("i", { children: "two" }))
    await promise
    await flush()
    await flush()
    expect(container.textContent).toBe("two")
    dispose()
  })

  it("disposes a hydrated Suspend fallback thunk owner when content resolves", async () => {
    const container = document.createElement("div")
    const { promise, resolve } = Promise.withResolvers<Node>()
    const state = createSignal<unknown>("one")
    const count = createSignal(0)
    let runs = 0
    const dispose = await ssrThenHydrate(
      () =>
        Suspend({
          fallback: () => {
            effect(() => {
              count.get()
              runs++
            })
            return jsx("span", { children: "loading" })
          },
          children: state,
        }),
      container,
    )
    state.set(promise)
    await flush()
    await flush()
    expect(runs).toBe(1)
    resolve(jsx("i", { children: "two" }))
    await promise
    await flush()
    await flush()
    expect(container.textContent).toBe("two")
    count.set(1)
    await flush()
    expect(runs).toBe(1)
    dispose()
  })

  it("hydrates Suspend treating a branded function children as a reactive source", async () => {
    const container = document.createElement("div")
    const source = createSignal<unknown>("first")
    let calls = 0
    const branded = (() => {
      calls++
      return source.get()
    }) as (() => unknown) & { get: () => unknown; signal: typeof source }
    branded.get = () => source.get()
    branded.signal = source
    Object.defineProperty(branded, Symbol.for("kiko.reactive-node"), { value: true })

    const dispose = await ssrThenHydrate(
      () => Suspend({ fallback: "loading", children: branded }),
      container,
    )
    expect(container.textContent).toBe("first")
    expect(calls).toBe(0)
    source.set("second")
    await flush()
    expect(container.textContent).toBe("second")
    expect(calls).toBe(0)
    dispose()
  })

  it("disposes a hydrated Suspend children thunk's effects when the host is disposed", async () => {
    const container = document.createElement("div")
    const count = createSignal(0)
    let runs = 0
    const dispose = await ssrThenHydrate(
      () =>
        Suspend({
          fallback: "loading",
          children: () => {
            effect(() => {
              count.get()
              runs++
            })
            return jsx("b", { children: "ok" })
          },
        }),
      container,
    )
    expect(container.textContent).toBe("ok")
    expect(runs).toBe(1)
    dispose()
    count.set(1)
    await flush()
    expect(runs).toBe(1)
  })
})

describe("hydrate — 嵌套异步与 innerHTML 契约", () => {
  it("hydrates nested Suspend and swaps in client pending async content on settle", async () => {
    const container = document.createElement("div")
    const ServerAsync = async (): Promise<Node> => jsx("span", { children: "server" }) as Node
    container.innerHTML = await renderSSR(() =>
      jsx("div", {
        children: Suspend({
          fallback: "loading",
          children: jsx("div", { children: jsx(ServerAsync, {}) }),
        }),
      }),
    )
    expect(container.textContent).toBe("server")
    const { promise, resolve } = Promise.withResolvers<Node>()
    const ClientAsync = async (): Promise<Node> => promise
    const app = () =>
      jsx("div", {
        children: Suspend({
          fallback: "loading",
          children: jsx("div", { children: jsx(ClientAsync, {}) }),
        }),
      })
    const dispose = hydrate(app, container)
    expect(container.textContent).toBe("server")
    resolve(jsx("b", { children: "client" }) as Node)
    await promise
    await flush()
    await flush()
    await flush()
    expect(container.textContent).toBe("client")
    expect(container.querySelector("div b")?.textContent).toBe("client")
    dispose()
  })

  it("hydrated ErrorBoundary catches an async Suspend rejection and retries via reset", async () => {
    const container = document.createElement("div")
    const ServerAsync = async (): Promise<Node> => jsx("span", { children: "server" }) as Node
    container.innerHTML = await renderSSR(() =>
      ErrorBoundary({
        fallback: "boundary-fb",
        children: () =>
          jsx("div", {
            children: Suspend({
              fallback: "loading",
              children: jsx("div", { children: jsx(ServerAsync, {}) }),
            }),
          }),
      }),
    )
    expect(container.textContent).toBe("server")
    let fail = true
    let attempts = 0
    let onErrorCount = 0
    const errorSignal = new Signal.State<unknown>(null)
    const reset = new Signal.State<unknown>(0)
    const Async = async (): Promise<Node> => {
      attempts++
      if (fail) throw new Error("boom")
      return jsx("i", { children: "ok" }) as Node
    }
    const app = () =>
      ErrorBoundary({
        fallback: "client-fb",
        errorSignal,
        resetSignal: reset,
        onError: () => {
          onErrorCount++
        },
        children: () =>
          jsx("div", {
            children: Suspend({
              fallback: "loading",
              children: jsx("div", { children: jsx(Async, {}) }),
            }),
          }),
      })
    const dispose = hydrate(app, container)
    expect(container.textContent).toBe("server")
    await flush()
    await flush()
    await flush()
    await flush()
    expect(container.textContent).toBe("client-fb")
    expect(onErrorCount).toBe(1)
    expect((errorSignal.get() as Error).message).toBe("boom")
    expect(attempts).toBe(1)
    fail = false
    reset.set(1)
    await flush()
    await flush()
    await flush()
    await flush()
    await flush()
    expect(container.textContent).toBe("ok")
    expect(errorSignal.get()).toBeNull()
    expect(attempts).toBe(2)
    dispose()
  })

  it("hydrates innerHTML-controlled elements without mismatch and ignores children", async () => {
    const container = document.createElement("div")
    const html = await renderSSR(() => jsx("div", { innerHTML: "<b>raw</b>", children: "ignored" }))
    expect(html).toBe("<div><b>raw</b></div>")
    container.innerHTML = html
    const content = createSignal("<b>raw</b>")
    const mismatches: unknown[] = []
    const dispose = hydrate(
      () => jsx("div", { innerHTML: content, children: "ignored" }),
      container,
      { strict: true, onMismatch: m => mismatches.push(m) },
    )
    expect(container.innerHTML).toBe("<div><b>raw</b></div>")
    expect(mismatches).toEqual([])
    content.set("<i>two</i>")
    await flush()
    expect(container.innerHTML).toBe("<div><i>two</i></div>")
    dispose()
  })

  it("treats declared null innerHTML as owning the content slot", async () => {
    const container = document.createElement("div")
    container.innerHTML = await renderSSR(() =>
      jsx("section", {
        children: [
          jsx("p", { innerHTML: null, children: "ignored" }),
          jsx("span", { children: "after" }),
        ],
      }),
    )
    expect(container.innerHTML).toBe("<section><p></p><span>after</span></section>")
    const mismatches: unknown[] = []
    const dispose = hydrate(
      () =>
        jsx("section", {
          children: [
            jsx("p", { innerHTML: null, children: jsx("b", { children: "ignored" }) }),
            jsx("span", { children: "after" }),
          ],
        }),
      container,
      { strict: true, onMismatch: m => mismatches.push(m) },
    )
    expect(container.textContent).toBe("after")
    expect(mismatches).toEqual([])
    dispose()
  })
})

describe("hydrate — keyed signal state across async", () => {
  it("restores a keyed signal created after await from the SSR state script", async () => {
    const { renderToPage } = await import("../src/ssr-page")
    setSSRRuntime(ssrRuntime)
    let page: { html: string; stateScript: string }
    try {
      page = await renderToPage(() => {
        const a = createSignal(0)
        const c = createSignal("server-c")
        const Async = async (): Promise<Node> => {
          await Promise.resolve()
          const b = createSignal("server-b", { key: "b" })
          return jsx("span", { children: b }) as Node
        }
        return jsx("div", {
          children: [a, jsx(Suspend, { fallback: "loading", children: jsx(Async, {}) }), c],
        })
      })
    } finally {
      setSSRRuntime(null)
    }
    expect(page.stateScript).toContain('"k":[null,null,"b"]')
    const container = document.createElement("div")
    container.innerHTML = page.html + page.stateScript
    let clientA!: Signal.State<number>
    let clientB!: Signal.State<string>
    let clientC!: Signal.State<string>
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    let dispose: (() => void) | undefined
    try {
      dispose = hydrate(() => {
        clientA = createSignal(-1)
        clientC = createSignal("client-c")
        const Async = async (): Promise<Node> => {
          await Promise.resolve()
          clientB = createSignal("client-b", { key: "b" })
          return jsx("span", { children: clientB }) as Node
        }
        return jsx("div", {
          children: [
            clientA,
            jsx(Suspend, { fallback: "loading", children: jsx(Async, {}) }),
            clientC,
          ],
        })
      }, container)
      for (let i = 0; i < 6; i++) await flush()
    } finally {
      console.error = orig
    }
    expect(errors).toEqual([])
    expect(clientA.get()).toBe(0)
    expect(clientC.get()).toBe("server-c")
    expect(clientB.get()).toBe("server-b")
    expect(container.textContent).toBe("0server-bserver-c")
    dispose?.()
  })
})
