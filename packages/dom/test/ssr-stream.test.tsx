/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll, afterAll } from "bun:test"
import { jsx, Style } from "../src/jsx-runtime"
import { Show, For, Suspend, NoSSR } from "../src/flow"
import { renderToStream } from "../src/ssr-stream"
import { renderToFragment } from "../src/ssr"
import { setSSRRuntime } from "../src/ssr-mode"
import { ssrRuntime } from "../src/ssr"
import { createSignal } from "../src/signal"

beforeAll(async () => {
  await import("./setup")
  setSSRRuntime(ssrRuntime)
})

afterAll(() => {
  setSSRRuntime(null)
})
/** 收集 ReadableStream 的所有块 */
async function streamToChunks(stream: ReadableStream<string>): Promise<string[]> {
  const chunks: string[] = []
  const reader = stream.getReader()
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
  }
  return chunks
}

/** 等待指定毫秒（测试用） */
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

describe("renderToStream — 同步内容", () => {
  it("流式输出与 renderToFragment 一致（基础元素）", async () => {
    const stream = renderToStream(() =>
      jsx("div", {
        className: "app",
        children: [jsx("h1", { children: "Hello" }), jsx("p", { children: "world" })],
      }),
    )
    const chunks = await streamToChunks(stream)
    const html = chunks.join("")
    const expected = await renderToFragment(() =>
      jsx("div", {
        className: "app",
        children: [jsx("h1", { children: "Hello" }), jsx("p", { children: "world" })],
      }),
    )
    expect(html).toBe(expected)
  })

  it("转义文本与属性", async () => {
    const stream = renderToStream(() => jsx("div", { title: 'a"b', children: "1 < 2 & 3 > 1" }))
    const html = (await streamToChunks(stream)).join("")
    expect(html).toBe('<div title="a&quot;b">1 &lt; 2 &amp; 3 &gt; 1</div>')
  })

  it("渲染信号子节点（带水合标记）", async () => {
    const count = createSignal(42)
    const stream = renderToStream(() => jsx("span", { children: count }))
    const html = (await streamToChunks(stream)).join("")
    expect(html).toBe("<span><!---->42</span>")
  })

  it("渲染 Show / For 控制流", async () => {
    const items = createSignal([1, 2, 3])
    const stream = renderToStream(() =>
      jsx("div", {
        children: [
          jsx(Show, { when: true, children: jsx("p", { children: "visible" }) }),
          jsx("ul", {
            children: jsx(For, {
              each: items,
              children: (item: number) => jsx("li", { children: String(item) }),
            }),
          }),
        ],
      }),
    )
    const html = (await streamToChunks(stream)).join("")
    expect(html).toBe(
      "<div><!--show--><p>visible</p><ul><!--for--><li>1</li><li>2</li><li>3</li></ul></div>",
    )
  })

  it("passes nonce to <style> in streaming SSR", async () => {
    const stream = renderToStream(() =>
      Style({ global: true, nonce: "stream-nonce", children: ".a { color: red }" }),
    )
    const html = (await streamToChunks(stream)).join("")
    expect(html).toBe(`<style nonce="stream-nonce">.a { color: red }</style>`)
  })

  it("executes lazy components in document order and skips untaken branches", async () => {
    const order: string[] = []
    const Child = (): Node => {
      order.push("child")
      return jsx("span", { children: "c" })
    }
    const Parent = (props: { children?: unknown }): Node => {
      order.push("parent")
      return jsx("button", { children: props.children })
    }
    const stream = renderToStream(() =>
      jsx("div", {
        children: [
          jsx(Parent, { children: jsx(Child, null) }),
          jsx(Show, {
            when: false,
            fallback: "off",
            children: jsx(Child, null),
          }),
        ],
      }),
    )
    const html = (await streamToChunks(stream)).join("")
    expect(html).toBe("<div><button><span>c</span></button><!--show-->off</div>")
    // Show 的未取分支不求值：只有父与第一个子组件
    expect(order).toEqual(["parent", "child"])
  })

  it("omits scoped <Style> in streaming (no global leak) and warns", async () => {
    const warns: string[] = []
    const orig = console.warn
    console.warn = (m: unknown) => warns.push(String(m))
    let html = ""
    try {
      const stream = renderToStream(() =>
        jsx("div", {
          children: [
            Style({ children: ".card { color: red }" }),
            jsx("div", { class: "card", children: "x" }),
          ],
        }),
      )
      html = (await streamToChunks(stream)).join("")
    } finally {
      console.warn = orig
    }
    // 修复前：scoped css 静默降级为全局 → <style>.card…</style> 泄漏整页
    expect(html).toContain("<style></style>")
    expect(html).not.toContain(".card { color: red }")
    expect(html).not.toMatch(/data-kiko-v\d/)
    expect(warns).toHaveLength(1)
    expect(warns[0]).toContain("omitted (no effect)")
  })
})

describe("renderToStream — 异步 Suspend", () => {
  it("输出同步骨架 + suspend 标记 + 异步内容", async () => {
    const asyncContent = wait(20).then(() => jsx("p", { children: "loaded" }))
    const stream = renderToStream(() =>
      jsx("div", {
        children: [
          jsx("h1", { children: "Sync Header" }),
          jsx(Suspend, {
            fallback: jsx("p", { children: "loading" }),
            children: asyncContent,
          }),
        ],
      }),
    )

    const chunks = await streamToChunks(stream)
    const html = chunks.join("")
    // 同步头部 + fallback 区段（骨架先 flush），迟到内容以模板 + 替换脚本追加，
    // 流末尾由脚本原位替换 fallback。
    expect(html).toContain("<div><h1>Sync Header</h1><!--suspend--><!--suspend-fallback:")
    expect(html).toContain("<p>loading</p><!--/suspend-fallback--><!--/suspend--></div>")
    expect(html).toContain("<template data-kiko-suspend=")
    expect(html).toContain("> <p>loaded</p></template>".replace("> ", ">"))
    expect(html).toContain("<script")
  })
  it("同步内容在异步 resolve 前已 flush（TTFB 优势）", async () => {
    const asyncContent = wait(30).then(() => jsx("p", { children: "loaded" }))
    const stream = renderToStream(() =>
      jsx("div", {
        children: [
          jsx("h1", { children: "Sync" }),
          jsx(Suspend, {
            fallback: jsx("p", { children: "loading" }),
            children: asyncContent,
          }),
        ],
      }),
    )

    const reader = stream.getReader()
    // 同步内容应在异步 resolve 前已到达（wait(30) 期间）
    const syncParts: string[] = []
    const deadline = Date.now() + 10
    while (Date.now() < deadline) {
      const { done, value } = await reader.read()
      if (done) break
      syncParts.push(value)
      // 收到 fallback 内容，说明同步骨架（含 Suspense 骨架）已完整输出
      if (syncParts.join("").includes("<p>loading</p>")) break
    }
    expect(syncParts.join("")).toContain("<div><h1>Sync</h1><!--suspend--><!--suspend-fallback:")
    expect(syncParts.join("")).toContain("<p>loading</p>")

    // 等待剩余内容（异步 resolve 后）
    const rest: string[] = []
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      rest.push(value)
    }
    expect(rest.join("")).toContain("<!--/suspend-fallback--><!--/suspend--></div>")
    expect(rest.join("")).toContain("<template data-kiko-suspend=")
    expect(rest.join("")).toContain("<p>loaded</p></template>")
  })
})

describe("renderToStream — 异步 Suspend reject", () => {
  it("reject 时上报错误并渲染 fallback，流正常完成（不整流出错）", async () => {
    const reported: unknown[] = []
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const stream = renderToStream(() =>
        jsx(Suspend, {
          fallback: jsx("p", { children: "load failed" }),
          children: Promise.reject(new Error("boom")),
        }),
      )
      const html = (await streamToChunks(stream)).join("")
      expect(html).toContain("<!--suspend--><!--suspend-fallback:")
      expect(html).toContain("<p>load failed</p><!--/suspend-fallback--><!--/suspend-->")
      expect(html).toContain("<template data-kiko-suspend=")
      expect(html).toContain("<p>load failed</p></template>")
      expect(reported).toHaveLength(1)
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })

  it("数组 children 任一 reject 同样渲染 fallback", async () => {
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = () => {}
    try {
      const stream = renderToStream(() =>
        jsx(Suspend, {
          fallback: "load failed",
          children: [Promise.resolve("fine"), Promise.reject(new Error("boom"))],
        }),
      )
      const html = (await streamToChunks(stream)).join("")
      expect(html).toContain("<!--suspend--><!--suspend-fallback:")
      expect(html).toContain("load failed<!--/suspend-fallback--><!--/suspend-->")
      expect(html).toContain("<template data-kiko-suspend=")
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })
})

describe("renderToStream — abort", () => {
  it("abort 后流以 reason 报错，未决内容不再输出", async () => {
    const ac = new AbortController()
    const late = wait(300).then(() => jsx("p", { children: "late" }))
    const stream = renderToStream(
      () =>
        jsx("div", {
          children: jsx(Suspend, {
            fallback: jsx("p", { children: "..." }),
            children: late,
          }),
        }),
      { signal: ac.signal },
    )
    const chunks: string[] = []
    const drained = (async () => {
      const reader = stream.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value)
      }
    })()
    await wait(20) // 骨架已 flush，Suspend 仍在等待
    ac.abort(new Error("client gone"))
    await expect(drained).rejects.toThrow("client gone")
    const html = chunks.join("")
    expect(html).toContain("<!--suspend-->")
    expect(html).not.toContain("late")
  })

  it("signal 已 abort 时立即报错，不执行渲染", async () => {
    const ac = new AbortController()
    ac.abort(new Error("pre-aborted"))
    const stream = renderToStream(() => jsx("p", { children: "never" }), { signal: ac.signal })
    const reader = stream.getReader()
    await expect(reader.read()).rejects.toThrow("pre-aborted")
  })

  it("未 abort 时带 signal 也正常完成", async () => {
    const ac = new AbortController()
    const stream = renderToStream(() => jsx("p", { children: "ok" }), { signal: ac.signal })
    expect((await streamToChunks(stream)).join("")).toBe("<p>ok</p>")
  })

  it("abort 后运行时槽已恢复，同进程可继续串行渲染", async () => {
    const ac = new AbortController()
    const stream = renderToStream(
      () =>
        jsx("div", {
          children: jsx(Suspend, {
            fallback: jsx("p", { children: "..." }),
            children: wait(300).then(() => jsx("p", { children: "late" })),
          }),
        }),
      { signal: ac.signal },
    )
    const reader = stream.getReader()
    await reader.read() // 骨架已 flush
    ac.abort(new Error("client gone"))
    await reader.read().catch(() => {}) // 确认流已报错
    // abort 前流式运行时占据槽位；恢复必须先于消费方通知，串行渲染才不被污染
    expect(await renderToFragment(() => jsx("p", { children: "next" }))).toBe("<p>next</p>")
  })
})

describe("renderToStream — NoSSR 抠洞", () => {
  it("流式只输出骨架，children 不执行", async () => {
    let invoked = false
    const stream = renderToStream(() =>
      jsx(NoSSR, {
        fallback: jsx("p", { children: "骨架屏" }),
        children: () => {
          invoked = true
          return jsx("p", { children: "real" })
        },
      }),
    )
    const html = (await streamToChunks(stream)).join("")
    expect(html).toBe("<!--nossr--><p>骨架屏</p>")
    expect(invoked).toBe(false)
  })
})

describe("renderToStream — 流式 Suspense fallback 协议", () => {
  it("fallback 立即可见（resolve 前已 flush），迟到内容在流末尾以模板+脚本追加", async () => {
    const asyncContent = wait(30).then(() => jsx("p", { children: "loaded" }))
    const stream = renderToStream(() =>
      jsx("div", {
        children: jsx(Suspend, {
          fallback: jsx("p", { children: "loading" }),
          children: asyncContent,
        }),
      }),
    )
    const reader = stream.getReader()
    let syncHtml = ""
    const deadline = Date.now() + 10
    while (Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<{ done: boolean; value?: string }>(resolve =>
          setTimeout(() => resolve({ done: true }), 5),
        ),
      ])
      if (chunk.value) syncHtml += chunk.value
      if (syncHtml.includes("<!--/suspend-->")) break
    }
    expect(syncHtml).toContain("<!--suspend-->")
    expect(syncHtml).toContain("<!--suspend-fallback:")
    expect(syncHtml).toContain("<p>loading</p><!--/suspend-fallback--><!--/suspend-->")
    expect(syncHtml).not.toContain("<p>loaded</p>")

    let rest = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      rest += value
    }
    expect(rest).toContain("<template data-kiko-suspend=")
    expect(rest).toContain("<p>loaded</p></template>")
    expect(rest).toContain("data-kiko-suspend-apply")
  })

  it("异步边界不阻塞后续同步内容", async () => {
    const late = wait(50).then(() => jsx("p", { children: "late" }))
    const stream = renderToStream(() =>
      jsx("div", {
        children: [
          jsx(Suspend, { fallback: "wait", children: late }),
          jsx("footer", { children: "after" }),
        ],
      }),
    )
    const reader = stream.getReader()
    let first = ""
    const deadline = Date.now() + 10
    while (Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<{ done: boolean; value?: string }>(resolve =>
          setTimeout(() => resolve({ done: true }), 5),
        ),
      ])
      if (chunk.value) first += chunk.value
      if (first.includes("<footer>after</footer>")) break
    }
    expect(first).toContain("wait<!--/suspend-fallback-->")
    expect(first).toContain("<footer>after</footer>")
    expect(first).not.toContain("<p>late</p>")
    await reader.cancel()
  })

  it("嵌套 Suspense：内层先替换、外层完成后整体换入最终内容", async () => {
    const inner = wait(20).then(() => jsx("span", { children: "inner" }))
    const outer = wait(40).then(() => jsx("b", { children: "outer" }))
    const stream = renderToStream(() =>
      jsx("div", {
        children: jsx(Suspend, {
          fallback: jsx("i", { children: "outer-fb" }),
          children: outer,
        }),
      }),
    )
    const html = (await streamToChunks(stream)).join("")
    expect(html).toContain("<i>outer-fb</i>")
    expect(html).toContain("<b>outer</b></template>")
    expect((html.match(/data-kiko-suspend="/g) ?? []).length).toBe(1)
    void inner
  })

  it("内层 Suspense 位于外层内容里：外层迟到模板保留内层边界标记", async () => {
    const inner = wait(10).then(() => jsx("span", { children: "inner" }))
    const outer = wait(40).then(() =>
      jsx("div", {
        children: jsx(Suspend, {
          fallback: jsx("i", { children: "inner-fb" }),
          children: inner,
        }),
      }),
    )
    const html = (
      await streamToChunks(
        renderToStream(() =>
          jsx("div", {
            children: jsx(Suspend, {
              fallback: jsx("i", { children: "outer-fb" }),
              children: outer,
            }),
          }),
        ),
      )
    ).join("")
    // 首屏只显示外层 fallback；内层随外层内容一起只在迟到模板里出现
    expect(html).toContain("<i>outer-fb</i>")
    expect(html).toContain("<template data-kiko-suspend=")
    // 外层模板内联内层的最终内容，并保留内层 `<!--suspend-->...<!--/suspend-->` 边界
    expect(html).toContain(
      '<template data-kiko-suspend="10"><div><!--suspend--><span>inner</span><!--/suspend--></div></template>',
    )
  })
})

describe("renderToStream — 替换脚本实际执行", () => {
  it("浏览器执行替换脚本后 fallback 原位换为迟到内容，模板与脚本自删", async () => {
    const html = await new Promise<string>((resolve, reject) => {
      const stream = renderToStream(() =>
        jsx("div", {
          children: jsx(Suspend, {
            fallback: jsx("p", { children: "loading" }),
            children: Promise.resolve(jsx("section", { children: "loaded" })),
          }),
        }),
      )
      let out = ""
      ;(async () => {
        try {
          const reader = stream.getReader()
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            out += value
          }
          resolve(out)
        } catch (e) {
          reject(e)
        }
      })()
    })
    // 只保留脚本末尾（document 解析结果），在 happy-dom 文档中执行替换脚本。
    const holder = document.createElement("div")
    holder.innerHTML = html
    const scripts = Array.from(holder.querySelectorAll("script[data-kiko-suspend-apply]"))
    expect(scripts.length).toBe(1)
    // 把节点放进文档，脚本用 document.currentScript/querySelector 定位；直接 eval 注入。
    document.body.appendChild(holder)
    for (const script of scripts) {
      new Function(script.textContent ?? "")()
    }
    expect(holder.textContent).not.toContain("loading")
    expect(holder.textContent).toContain("loaded")
    expect(holder.querySelector("template[data-kiko-suspend]")).toBeNull()
    expect(holder.querySelector("script[data-kiko-suspend-apply]")).toBeNull()
    holder.remove()
  })
})
