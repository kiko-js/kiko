/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll, afterAll } from "bun:test"
import { Signal } from "signal-polyfill"
import { jsx, Fragment, Style } from "../src/jsx-runtime"
import { Show, For, ErrorBoundary, Suspend, NoSSR } from "../src/flow"
import { lazy } from "../src/lazy"
import { guardRawText, renderToFragment, ssrRuntime, toRawText } from "../src/ssr"
import { SSRElement } from "../src/ssr-engine"
import { chunksToString, streamValue, sync } from "../src/ssr-engine"
import { setSSRRuntime } from "../src/ssr-mode"
import { createSignal } from "../src/signal"
import { isReactiveNode } from "../src/reactive"
import type { AsyncComponent } from "../src/jsx-runtime"
import { startSignalCapture, stopSignalCapture, serializeSignals } from "../src/signal-serialize"

beforeAll(async () => {
  await import("./setup")
  // 显式注册 SSR 运行时（server.ts 入口的等价行为）；测试后重置——
  // bun test 同进程共享模块状态，残留注册会毒化其他测试文件
  setSSRRuntime(ssrRuntime)
})

afterAll(() => {
  setSSRRuntime(null)
})

// SSR 渲染路径本身不触碰 document。

describe("renderToFragment — 元素与属性", () => {
  it("renders a basic element tree", async () => {
    expect(await renderToFragment(() => jsx("div", { class: "a", children: "hi" }))).toBe(
      `<div class="a">hi</div>`,
    )
  })

  it("serializes boolean attrs bare and skips falsy ones", async () => {
    expect(
      await renderToFragment(() =>
        jsx("input", { disabled: true, checked: false, placeholder: "x" }),
      ),
    ).toBe(`<input disabled placeholder="x">`)
  })

  it("renders void elements without a closing tag", async () => {
    expect(await renderToFragment(() => jsx("img", { src: "a.png", alt: "a" }))).toBe(
      `<img src="a.png" alt="a">`,
    )
  })

  it("serializes style objects as kebab-case css", async () => {
    expect(
      await renderToFragment(() =>
        jsx("div", { style: { color: "red", backgroundColor: "blue" } }),
      ),
    ).toBe(`<div style="color: red; background-color: blue"></div>`)
  })

  it("drops event handlers", async () => {
    const html = await renderToFragment(() => jsx("button", { onClick: () => {}, children: "go" }))
    expect(html).toBe(`<button>go</button>`)
  })

  it("snapshots signal children (with hydration marker) and signal props", async () => {
    const count = createSignal(2)
    const hidden = createSignal(false)
    const html = await renderToFragment(() => jsx("p", { hidden, children: count }))
    expect(html).toBe(`<p><!---->2</p>`)
  })

  it("renders Fragment children", async () => {
    expect(await renderToFragment(() => Fragment({ children: [jsx("a", {}), jsx("b", {})] }))).toBe(
      `<a></a><b></b>`,
    )
  })

  it("serializes numeric children and skips nullish/false", async () => {
    expect(await renderToFragment(() => jsx("span", { children: 42 }))).toBe(`<span>42</span>`)
    expect(await renderToFragment(() => jsx("span", { children: 0 }))).toBe(`<span>0</span>`)
    expect(await renderToFragment(() => jsx("span", { children: null }))).toBe(`<span></span>`)
    expect(await renderToFragment(() => jsx("span", { children: false }))).toBe(`<span></span>`)
  })

  it("normalizes prop names to the same attributes as the client", async () => {
    const cases: {
      tag: string
      props: Record<string, unknown>
      attrs: string[]
      html: string
      inSvg?: boolean
    }[] = [
      {
        tag: "input",
        props: {
          className: "field",
          ariaLabel: "label",
          tabIndex: 2,
          maxLength: 3,
          autoComplete: "off",
          readOnly: true,
        },
        attrs: ["class", "aria-label", "tabindex", "maxlength", "autocomplete", "readonly"],
        html: `<input class="field" aria-label="label" tabindex="2" maxlength="3" autocomplete="off" readonly>`,
      },
      {
        tag: "svg",
        props: { viewBox: "0 0 10 10", className: "icon" },
        attrs: ["viewBox", "class"],
        html: `<svg viewBox="0 0 10 10" class="icon"></svg>`,
      },
      {
        tag: "linearGradient",
        props: { gradientUnits: "userSpaceOnUse" },
        attrs: ["gradientUnits"],
        html: `<linearGradient gradientUnits="userSpaceOnUse"></linearGradient>`,
        inSvg: true,
      },
      {
        tag: "path",
        props: { d: "M0 0", strokeWidth: 2, strokeLinecap: "round" },
        attrs: ["d", "stroke-width", "stroke-linecap"],
        html: `<path d="M0 0" stroke-width="2" stroke-linecap="round"></path>`,
        inSvg: true,
      },
      {
        tag: "use",
        props: { xlinkHref: "#icon" },
        attrs: ["xlink:href"],
        html: `<use xlink:href="#icon"></use>`,
        inSvg: true,
      },
    ]

    for (const item of cases) {
      setSSRRuntime(null)
      const client = jsx(item.tag, item.props) as Element
      const clientAttrs = [...client.attributes].map(attr => attr.name).sort()

      setSSRRuntime(ssrRuntime)
      const html = await renderToFragment(() => jsx(item.tag, item.props))
      expect(html).toBe(item.html)

      const host = document.createElement("div")
      // 独立的 <linearGradient>/<path>/<use> 只有放进 <svg> 才会被解析为
      // SVG 命名空间（否则 HTML 解析器会小写化属性名）。
      host.innerHTML = item.inSvg ? `<svg>${html}</svg>` : html
      const server = (item.inSvg ? host.querySelector(item.tag) : host.firstElementChild) as Element
      expect([...server.attributes].map(attr => attr.name).sort()).toEqual(
        item.attrs.slice().sort(),
      )
      expect(clientAttrs).toEqual(item.attrs.slice().sort())
    }
  })
})

describe("renderToFragment — 控制流", () => {
  it("Show renders truthy branch and fallback", async () => {
    const on = createSignal(true)
    expect(
      await renderToFragment(() =>
        Show({
          when: on,
          fallback: "off",
          children: "on",
        }),
      ),
    ).toBe(`<!--show-->on`)
    expect(
      await renderToFragment(() => Show({ when: false, fallback: "off", children: "on" })),
    ).toBe(`<!--show-->off`)
  })

  it("Show calls function children with the truthy value", async () => {
    const html = await renderToFragment(() =>
      Show({
        when: createSignal(5),
        children: (n: number) => jsx("b", { children: String(n) }),
      }),
    )
    expect(html).toBe(`<!--show--><b>5</b>`)
  })

  it("For renders each item", async () => {
    const html = await renderToFragment(() =>
      For({
        each: ["a", "b", "c"],
        children: item => jsx("li", { children: item }),
      }),
    )
    expect(html).toBe(`<!--for--><li>a</li><li>b</li><li>c</li>`)
  })

  it("For keyed mode passes accessors like the client", async () => {
    const html = await renderToFragment(() =>
      For({
        each: ["a", "b"],
        getKey: item => item,
        children: item => jsx("li", { children: item() }),
      }),
    )
    expect(html).toBe(`<!--for--><li>a</li><li>b</li>`)
  })

  it("ErrorBoundary swaps to fallback on throw", async () => {
    const Boom = (): Node => {
      throw new Error("boom")
    }
    expect(
      await renderToFragment(() =>
        ErrorBoundary({
          fallback: "fallback",
          children: () => jsx(Boom, {}),
        }),
      ),
    ).toBe(`<!--error-boundary-->fallback`)
  })

  it("ErrorBoundary ignores a throwing onError callback", async () => {
    // A user-supplied onError that throws must not break the boundary: the
    // fallback still renders.
    const html = await renderToFragment(() =>
      ErrorBoundary({
        fallback: "fallback",
        onError: () => {
          throw new Error("onError boom")
        },
        children: () => {
          throw new Error("child boom")
        },
      }),
    )
    expect(html).toBe("<!--error-boundary-->fallback")
  })

  it("ErrorBoundary receives the error in a function fallback", async () => {
    const html = await renderToFragment(() =>
      ErrorBoundary({
        fallback: (e: unknown) => `caught:${(e as Error).message}`,
        children: () => {
          throw new Error("boom")
        },
      }),
    )
    expect(html).toBe("<!--error-boundary-->caught:boom")
  })
})

describe("renderToFragment — 任意子值", () => {
  it("stringifies non-text objects via String() instead of dropping them", async () => {
    const html = await renderToFragment(() =>
      jsx("p", { children: { toString: () => "custom" } as never }),
    )
    expect(html).toBe("<p>custom</p>")
  })
})

describe("ssr-engine — 块树 join helpers", () => {
  it("chunksToString joins async and suspense chunks to their final content", async () => {
    // String mode never produces a suspense chunk itself, but the shared
    // helper still degrades it to its resolved content (never dropping it).
    const asyncChunk = await chunksToString({
      kind: "async",
      promise: Promise.resolve([sync("<b>a</b>"), sync("<i>b</i>")]),
    })
    expect(asyncChunk).toBe("<b>a</b><i>b</i>")

    const suspense = await chunksToString({
      kind: "suspense",
      fallback: sync("fallback"),
      content: Promise.resolve([sync("late")]),
    })
    expect(suspense).toBe("late")
  })

  it("streamValue passes through already-built chunks and serializes primitives", () => {
    expect(streamValue(null)).toEqual({ kind: "empty" })
    expect(streamValue("1 < 2")).toEqual({ kind: "sync", html: "1 &lt; 2" })
    expect(streamValue(0)).toEqual({ kind: "sync", html: "0" })
    const prebuilt = sync("<hr>")
    expect(streamValue(prebuilt)).toBe(prebuilt)
  })

  it("chunksToString keeps empty and scope chunks (no HTML, scope metadata preserved)", async () => {
    expect(
      await chunksToString({
        kind: "sequence",
        chunks: [{ kind: "empty" }, { kind: "scope", attr: "data-kiko-v3" }, sync("<b>x</b>")],
      }),
    ).toBe("<b>x</b>")
    expect(streamValue(null)).toEqual({ kind: "empty" })
    expect(streamValue({ kind: "scope", attr: "data-kiko-v3" })).toEqual({
      kind: "scope",
      attr: "data-kiko-v3",
    })
  })
})

describe("renderToFragment — 惰性组件物化顺序", () => {
  it("executes child bodies in document order (parent BEFORE child)", async () => {
    const order: string[] = []
    const Child: () => Node = () => {
      order.push("child")
      return jsx("span", { children: "c" })
    }
    const Parent = (props: { children?: unknown }): Node => {
      order.push("parent")
      return jsx("button", { children: props.children })
    }
    const html = await renderToFragment(() => jsx(Parent, { children: jsx(Child, null) }))
    expect(html).toBe("<button><span>c</span></button>")
    // 急切求值下 child 会先于 parent（children 作为 props 参数先算完）
    expect(order).toEqual(["parent", "child"])
  })

  it("skips untaken Show branches (component body never runs)", async () => {
    let ran = false
    const Heavy = (): Node => {
      ran = true
      return jsx("b", { children: "heavy" })
    }
    const html = await renderToFragment(() =>
      Show({ when: false, fallback: "off", children: jsx(Heavy, null) }),
    )
    expect(html).toBe("<!--show-->off")
    expect(ran).toBe(false)
  })

  it("reused placeholder runs the component body once per render, not across renders", async () => {
    let runs = 0
    const Card = (): Node => {
      runs++
      return jsx("span", { children: "x" })
    }
    const shared = jsx(Card, null)
    // 同一次渲染里复用同一占位 → 只执行一次
    const html = await renderToFragment(() =>
      jsx("div", { children: [shared, jsx("i", { children: shared })] }),
    )
    expect(html).toBe("<div><span>x</span><i><span>x</span></i></div>")
    expect(runs).toBe(1)
    // 下一次渲染（另一个请求）重新执行，不使用上一次的缓存
    await renderToFragment(() => jsx("div", { children: shared }))
    expect(runs).toBe(2)
  })

  it("a child inside an ignored prop is never executed or captured", async () => {
    const Child = (): Node => jsx("span", { children: createSignal("hidden") })
    const Parent = (_props: { ignored?: unknown }): Node =>
      jsx("button", { children: createSignal("shown") })
    const p = { ignored: jsx(Child, null) }
    startSignalCapture()
    try {
      const html = await renderToFragment(() => jsx(Parent, p))
      expect(html).toBe("<button><!---->shown</button>")
      expect(serializeSignals()).toBe('{"v":1,"s":["shown"]}')
    } finally {
      stopSignalCapture()
    }
  })
})

describe("renderToFragment — 异步", () => {
  it("Suspend renders synchronous content immediately (no await needed)", async () => {
    const html = await renderToFragment(() => Suspend({ fallback: "loading", children: "sync" }))
    expect(html).toBe("<!--suspend-->sync<!--/suspend-->")
  })

  it("Suspend awaits an array that contains a promise", async () => {
    const html = await renderToFragment(() =>
      Suspend({ fallback: "loading", children: ["a", Promise.resolve("b")] }),
    )
    expect(html).toBe("<!--suspend-->ab<!--/suspend-->")
  })

  it("Suspend awaits promise children and renders resolved html", async () => {
    const { promise, resolve } = Promise.withResolvers<Node>()
    const htmlPromise = renderToFragment(() => Suspend({ fallback: "loading", children: promise }))
    resolve(jsx("span", { children: "loaded" }))
    expect(await htmlPromise).toBe(`<!--suspend--><span>loaded</span><!--/suspend-->`)
  })

  it("Suspend renders fallback when a promise rejects", async () => {
    const reported: unknown[] = []
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => {
      reported.push(e)
    }
    try {
      const { promise, reject } = Promise.withResolvers<Node>()
      const htmlPromise = renderToFragment(() =>
        Suspend({ fallback: "fallback", children: promise }),
      )
      reject(new Error("nope"))
      expect(await htmlPromise).toBe(`<!--suspend-->fallback<!--/suspend-->`)
      expect(reported.length).toBe(1)
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })

  it("Suspend renders fallback when any promise in an array rejects", async () => {
    const reported: unknown[] = []
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => {
      reported.push(e)
    }
    try {
      const { promise: a, resolve: ra } = Promise.withResolvers<Node>()
      const { promise: b, reject: rb } = Promise.withResolvers<Node>()
      const htmlPromise = renderToFragment(() =>
        Suspend({ fallback: "fallback", children: [a, b] }),
      )
      ra(jsx("span", { children: "A" }))
      rb(new Error("b failed"))
      expect(await htmlPromise).toBe(`<!--suspend-->fallback<!--/suspend-->`)
      expect(reported.length).toBe(1)
      expect((reported[0] as Error).message).toBe("b failed")
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })

  it("renders async components and lazy modules", async () => {
    const AsyncCard: AsyncComponent = async () => jsx("span", { children: "async" })
    const LazyCard = lazy(() => Promise.resolve(() => jsx("span", { children: "lazy" })))
    const html = await renderToFragment(() =>
      Suspend({
        fallback: "loading",
        children: [jsx(AsyncCard, {}), jsx(LazyCard, {})],
      }),
    )
    expect(html).toBe(`<!--suspend--><span>async</span><span>lazy</span><!--/suspend-->`)
  })

  it("realizes a lazy async component before checking pending so rejection renders fallback", async () => {
    const reported: unknown[] = []
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const Bad: AsyncComponent = async () => {
        throw new Error("boom")
      }
      const html = await renderToFragment(() =>
        Suspend({ fallback: "fallback", children: jsx(Bad, {}) }),
      )
      expect(html).toBe("<!--suspend-->fallback<!--/suspend-->")
      expect(reported.length).toBe(1)
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })

  it("resolves promises nested inside arrays and elements", async () => {
    const { promise, resolve } = Promise.withResolvers<string>()
    const htmlPromise = renderToFragment(() =>
      jsx("div", { children: [jsx("b", { children: "x" }), promise] }),
    )
    resolve("y")
    expect(await htmlPromise).toBe(`<div><b>x</b>y</div>`)
  })
})

describe("Style 的 SSR", () => {
  it("scoped style attaches the scope attr to the nearest ancestor", async () => {
    const html = await renderToFragment(() =>
      jsx("main", {
        children: [
          jsx("span", { children: "" }),
          jsx("div", { children: [Style({ children: ".card { color: red }" })] }),
        ],
      }),
    )
    expect(html).toMatch(/<div data-kiko-v\d+>/)
    expect(html).toMatch(/<style>\[data-kiko-v\d+\] \.card/)
    expect(html).not.toMatch(/<span data-kiko-v/)
  })

  it("global style renders the css verbatim", async () => {
    const html = await renderToFragment(() =>
      Style({ global: true, children: ".a > .b { color: red }" }),
    )
    expect(html).toBe(`<style>.a > .b { color: red }</style>`)
  })

  it("scope attr lands on the ancestor even when style has later siblings", async () => {
    // 回归：序列化顺序下兄弟元素先于父序列化，scope 曾错误落在兄弟上
    // （<p data-kiko-v1>），导致 scoped css 失效且与客户端（挂父）不一致。
    const html = await renderToFragment(() =>
      jsx("main", {
        children: [
          Style({ children: ".card { color: red }" }),
          jsx("p", { class: "card", children: "x" }),
        ],
      }),
    )
    expect(html).toMatch(/<main data-kiko-v\d+><style>/)
    expect(html).not.toMatch(/<p class="card" data-kiko-v/)
    expect(html).not.toContain("kiko-scope")
  })

  it("scope attr nests to the innermost containing element", async () => {
    const html = await renderToFragment(() =>
      jsx("main", {
        children: jsx("div", {
          children: [Style({ children: ".a { color: red }" })],
        }),
      }),
    )
    expect(html).toMatch(/<main><div data-kiko-v\d+><style>/)
  })

  it("passes nonce to global style", async () => {
    const html = await renderToFragment(() =>
      Style({ global: true, nonce: "abc123", children: ".a { color: red }" }),
    )
    expect(html).toBe(`<style nonce="abc123">.a { color: red }</style>`)
  })

  it("passes nonce to scoped style", async () => {
    const html = await renderToFragment(() =>
      jsx("div", {
        children: [Style({ nonce: "xyz789", children: ".card { color: red }" })],
      }),
    )
    expect(html).toMatch(/<div data-kiko-v\d+>/)
    expect(html).toMatch(/<style nonce="xyz789">\[data-kiko-v\d+\] \.card/)
  })

  it("escapes nonce attribute value", async () => {
    const html = await renderToFragment(() =>
      Style({ global: true, nonce: 'a"b', children: ".a { color: red }" }),
    )
    expect(html).toBe(`<style nonce="a&quot;b">.a { color: red }</style>`)
  })

  it("scoped style at fragment root warns", async () => {
    const warnings: string[] = []
    const orig = console.warn
    console.warn = (m: unknown) => warnings.push(String(m))
    try {
      const html = await renderToFragment(() => Style({ children: ".card { color: red }" }))
      // scope 标记被 extractScopeMarkers 清理，但 CSS 仍是 scoped 选择器
      expect(html).not.toContain("kiko-scope")
      expect(html).toMatch(/<style>\[data-kiko-v\d+\] \.card/)
      // 应输出警告
      expect(warnings.some(w => w.includes("fragment root"))).toBe(true)
    } finally {
      console.warn = orig
    }
  })
})

// 并发/请求作用域隔离见 repro-concurrency.test.tsx（真实交错 + withSSRScope）。

describe("RAW TEXT 元素的 SSR", () => {
  it("renders script content verbatim (no HTML escaping)", async () => {
    const html = await renderToFragment(() =>
      jsx("script", { children: 'const x = 1 < 2; window.data = "<b>hi</b>";' }),
    )
    expect(html).toBe('<script>const x = 1 < 2; window.data = "<b>hi</b>";</script>')
  })

  it("guards closing-tag injection inside raw text", async () => {
    const html = await renderToFragment(() =>
      jsx("script", { children: "if (a) {</script><img src=x onerror=alert(1)>}" }),
    )
    // "</script" 被转义为 "<\/script"，注入的标签留在文本里，不会提前闭合
    expect(html).toBe("<script>if (a) {<\\/script><img src=x onerror=alert(1)>}</script>")
    expect(html).not.toMatch(/<\/script><img/)
  })

  it("flattens signals and arrays inside raw text", async () => {
    const label = createSignal("L")
    const html = await renderToFragment(() =>
      jsx("script", { type: "application/json", children: ['{"name":', label, "}"] }),
    )
    expect(html).toBe('<script type="application/json">{"name":L}</script>')
  })

  it("renders noscript/iframe raw content", async () => {
    const html = await renderToFragment(() =>
      jsx("noscript", { children: jsx("iframe", { src: "x", children: "plain" }) }),
    )
    expect(html).toBe('<noscript><iframe src="x">plain</iframe></noscript>')
  })

  it("renders lazy components and promises inside raw text", async () => {
    // The raw-text path walks the same lazy/promise values as normal children:
    // a component's tag becomes text, an awaited promise is concatenated.
    const Label = (): Node => jsx("b", { children: "bold" })
    expect(await renderToFragment(() => jsx("script", { children: jsx(Label, null) }))).toBe(
      "<script><b>bold</b></script>",
    )
    const { promise, resolve } = Promise.withResolvers<string>()
    const htmlPromise = renderToFragment(() =>
      jsx("script", { type: "application/json", children: ['{"a":', promise, "}"] }),
    )
    resolve('"x"')
    // Async raw text is awaited before the closing tag and still guards
    // against `</script` inside the resolved value.
    expect(await htmlPromise).toBe('<script type="application/json">{"a":"x"}</script>')
  })

  it("guards the closing tag case-insensitively for both single and array async values", async () => {
    // Browsers close raw-text elements on `</script` regardless of case, so a
    // JS string like `"</SCRIPT>"` must be neutralized too.
    expect(guardRawText("</SCRIPT>", "script")).toBe("<\\/script>")
    const html = await renderToFragment(() =>
      jsx("script", {
        children: ["a", Promise.resolve("</ScRiPt><img src=x onerror=alert(1)>")],
      }),
    )
    expect(html).toBe("<script>a<\\/script><img src=x onerror=alert(1)></script>")
    expect(html).not.toMatch(/<\/script><img/i)
  })

  it("toRawText flattens signals/arrays/promises and stringifies primitives", () => {
    expect(toRawText(null)).toBe("")
    expect(toRawText(false)).toBe("")
    expect(toRawText(0)).toBe("0")
    expect(toRawText(["a", 1, null])).toBe("a1")
    expect(toRawText("</script>")).toBe("</script>")
  })
})

describe("XSS / injection hardening", () => {
  it("escapes text and every attribute metacharacter", async () => {
    const html = await renderToFragment(() =>
      jsx("a", {
        title: `" onmouseover="alert(1)" data-x='y' & < >`,
        children: `<script>alert(1)</script> & 'quoted'`,
      }),
    )
    // No unescaped quote can break out of the attribute, no `<` can open a tag
    // in the text, and the attribute metacharacters (`"`, `'`, `&`, `<`, `>`)
    // are all encoded. Text escaping leaves `'` alone (standard for text).
    expect(html).toBe(
      `<a title="&quot; onmouseover=&quot;alert(1)&quot; data-x=&#39;y&#39; &amp; &lt; &gt;">` +
        `&lt;script&gt;alert(1)&lt;/script&gt; &amp; 'quoted'</a>`,
    )
    expect(html).not.toContain("<script>")
    expect(html).not.toContain('onmouseover="alert')
    // Parse it: the malicious attribute must not become a real attribute and
    // the text must contain no element.
    const host = document.createElement("div")
    host.innerHTML = html
    const anchor = host.firstElementChild!
    expect([...anchor.attributes].map(a => a.name)).toEqual(["title"])
    expect(anchor.querySelector("script")).toBeNull()
    expect(anchor.textContent).toBe(`<script>alert(1)</script> & 'quoted'`)
  })

  it("escapes `</style>` inside <Style> css so css cannot close the element", async () => {
    const html = await renderToFragment(() =>
      Style({ global: true, children: `.x{background:url("</style><script>alert(1)</script>")}` }),
    )
    expect(html).toContain("</style".replace("</style", "<\\/style"))
    expect(html).not.toContain("</style><script>")
    // The element still ends only once, at the real closer.
    expect(html.match(/<\/style>/g)).toHaveLength(1)
    expect(html.endsWith("</style>")).toBe(true)
  })

  it("escapes a malicious nonce attribute value", async () => {
    const html = await renderToFragment(() =>
      Style({ global: true, nonce: `a" onload="alert(1)`, children: ".a{color:red}" }),
    )
    expect(html).toContain(`nonce="a&quot; onload=&quot;alert(1)"`)
    expect(html).not.toMatch(/\sonload="/)
  })

  it("drops invalid attribute names while keeping valid neighbours", async () => {
    const warns: string[] = []
    const orig = console.warn
    console.warn = (m: unknown) => warns.push(String(m))
    try {
      const html = await renderToFragment(() =>
        jsx("div", {
          'x"><img src=x onerror=alert(1)>': "1",
          onclick: "alert(1)",
          "data-ok": "1",
        }),
      )
      expect(html).toBe(`<div data-ok="1"></div>`)
      expect(warns).toHaveLength(1)
      expect(warns[0]).toContain("dropped invalid attribute name")
    } finally {
      console.warn = orig
    }
  })

  it("rejects scope attributes that are not `data-kiko-vN` (defense in depth)", async () => {
    // Scope attrs are internal, but the opening-tag serializer validates them
    // so a forged/invalid attr can never reach the tag.
    const warns: string[] = []
    const orig = console.warn
    console.warn = (m: unknown) => warns.push(String(m))
    try {
      const html = await renderToFragment(() =>
        jsx("div", {
          children: new SSRElement("<style></style>", ["data-kiko-v7", 'x onload="alert(1)"']),
        }),
      )
      expect(html).toBe("<div data-kiko-v7><style></style></div>")
      expect(warns.some(w => w.includes("dropped invalid scope attribute"))).toBe(true)
    } finally {
      console.warn = orig
    }
  })

  it("does not inject attributes when script/style raw text contains marker-like comments", async () => {
    // Regression for the in-band scope-marker XSS: the old implementation
    // scanned serialized HTML for `<!--kiko-scope:...-->` and copied its
    // contents into the parent's opening tag. User data in a script (JSON-LD,
    // analytics, serialized config) or a CSS comment must stay inert text.
    const payload = `<!--kiko-scope:><img src=x onerror=alert(1)><!---->`
    const viaScript = await renderToFragment(() =>
      jsx("div", {
        children: jsx("script", {
          type: "application/ld+json",
          children: JSON.stringify({ note: payload }),
        }),
      }),
    )
    // The div opening tag stays exactly `<div>` (no injected attributes) and
    // the payload stays inside the script's raw text, where the HTML parser
    // treats it as character data. Parsing the HTML proves no live element
    // escaped.
    expect(viaScript.startsWith("<div><script")).toBe(true)
    const scriptHost = document.createElement("div")
    scriptHost.innerHTML = viaScript
    expect(scriptHost.querySelector("img")).toBeNull()
    expect(scriptHost.firstElementChild!.getAttributeNames()).toEqual([])
    expect(scriptHost.querySelector("script")!.textContent).toContain("onerror=alert")

    const viaStyleComment = await renderToFragment(() =>
      jsx("div", {
        children: Style({ global: true, children: `/* ${payload} */ .a{color:red}` }),
      }),
    )
    expect(viaStyleComment.startsWith("<div><style>")).toBe(true)
    const styleHost = document.createElement("div")
    styleHost.innerHTML = viaStyleComment
    expect(styleHost.querySelector("img")).toBeNull()
    expect(styleHost.firstElementChild!.getAttributeNames()).toEqual([])
  })

  it("keeps marker-like text in <noscript> inert and escaped text escaped", async () => {
    const payload = `<!--kiko-scope:data-kiko-v999-->`
    const noscript = await renderToFragment(() =>
      jsx("div", { children: jsx("noscript", { children: payload }) }),
    )
    expect(noscript.startsWith("<div>")).toBe(true)
    expect(noscript).not.toContain("<div data-kiko-v999")

    // Plain text children have `<` escaped (the parser sees text, not a
    // comment), so marker-like text is never extracted either.
    const text = await renderToFragment(() =>
      jsx("div", { children: `<!--kiko-scope:data-kiko-v999-->` }),
    )
    expect(text).toBe("<div>&lt;!--kiko-scope:data-kiko-v999--&gt;</div>")
    expect(text).not.toContain("data-kiko-v999>")
  })

  it("keeps scoped <Style> attributes on the containing element only", async () => {
    const html = await renderToFragment(() =>
      jsx("main", {
        children: [
          jsx("p", { children: "before" }),
          jsx("div", {
            children: [
              Style({ children: ".card { color: red }" }),
              jsx("p", { class: "card", children: "x" }),
            ],
          }),
          jsx("p", { children: "after" }),
        ],
      }),
    )
    expect(html).toMatch(/<div data-kiko-v\d+><style>\[data-kiko-v\d+\] \.card/)
    expect(html).not.toMatch(/<main data-kiko-v/)
    expect(html).not.toMatch(/<p data-kiko-v/)
    expect(html).not.toContain("kiko-scope")
  })

  it("emits no stray scope attribute when a scoped <Style> is at the fragment root", async () => {
    const warns: string[] = []
    const orig = console.warn
    console.warn = (m: unknown) => warns.push(String(m))
    let html = ""
    try {
      html = await renderToFragment(() => Style({ children: ".card { color: red }" }))
    } finally {
      console.warn = orig
    }
    expect(html).toMatch(/^<style>\[data-kiko-v\d+\] \.card/)
    expect(html).not.toContain("kiko-scope")
    expect(warns.some(w => w.includes("fragment root"))).toBe(true)
  })
})

describe("renderToPage — 单调用 SSR", () => {
  it("renders html and an embeddable state script in one call", async () => {
    const { renderToPage } = await import("../src/ssr-page")
    const { html, stateScript } = await renderToPage(() =>
      jsx("div", { children: createSignal("hi") }),
    )
    expect(html).toBe("<div><!---->hi</div>")
    expect(stateScript).toBe(
      `<script id="kiko-state" type="application/json">{"v":1,"s":["hi"]}</script>`,
    )
  })

  it("stops signal capture when the component throws (next capture is clean)", async () => {
    const { renderToPage } = await import("../src/ssr-page")
    const serialize = await import("../src/signal-serialize")
    await expect(
      renderToPage(() => {
        createSignal("leaked")
        throw new Error("page boom")
      }),
    ).rejects.toThrow("page boom")
    // The capture window is closed even on the failure path, so a following
    // capture cannot see the failed request's signal.
    serialize.startSignalCapture()
    try {
      expect(serialize.serializeSignals()).toBe('{"v":1,"s":[]}')
    } finally {
      serialize.stopSignalCapture()
    }
  })

  it("concurrent renderToPage calls keep their own state scripts (request scopes)", async () => {
    const { renderToPage } = await import("../src/ssr-page")
    const gate = Promise.withResolvers<void>()
    const slow = renderToPage(async () => {
      await gate.promise
      return jsx("p", { children: createSignal("slow") })
    })
    const fast = await renderToPage(() => jsx("p", { children: createSignal("fast") }))
    expect(fast.stateScript).toContain('{"v":1,"s":["fast"]}')
    gate.resolve()
    const slowPage = await slow
    expect(slowPage.stateScript).toContain('{"v":1,"s":["slow"]}')
    expect(slowPage.stateScript).not.toContain("fast")
    expect(fast.stateScript).not.toContain("slow")
  })
})

describe("NoSSR — 静态页抠洞", () => {
  it("只输出 fallback，children 函数永不执行", async () => {
    let invoked = false
    const html = await renderToFragment(() =>
      jsx(NoSSR, {
        fallback: jsx("ul", { children: jsx("li", { class: "skeleton", children: "骨架屏" }) }),
        children: () => {
          invoked = true
          return jsx("p", { children: "real" })
        },
      }),
    )
    expect(invoked).toBe(false)
    expect(html).toBe('<!--nossr--><ul><li class="skeleton">骨架屏</li></ul>')
    expect(html).not.toContain("real")
  })

  it("组件形态 children 也永不执行（SSR 不触发组件体）", async () => {
    let ran = false
    const Real = (): Node => {
      ran = true
      return jsx("p", { children: "real" })
    }
    const html = await renderToFragment(() =>
      jsx(NoSSR, {
        fallback: jsx("span", { children: "skel" }),
        children: jsx(Real, {}),
      }),
    )
    expect(ran).toBe(false)
    expect(html).toBe("<!--nossr--><span>skel</span>")
  })

  it("洞内信号不占捕获槽：state 只有洞外信号", async () => {
    const { renderToPage } = await import("../src/ssr-page")
    const { html, stateScript } = await renderToPage(() => {
      // 捕获窗口内按创建顺序记录；洞 children 永不执行，其信号无槽位
      const before = createSignal("static")
      const after = createSignal("tail")
      return jsx("main", {
        children: [
          jsx("p", { children: before }),
          jsx(NoSSR, {
            fallback: jsx("span", { children: "skel" }),
            children: () => jsx("b", { children: createSignal("hole") }),
          }),
          jsx("p", { children: after }),
        ],
      })
    })
    expect(html).not.toContain("hole")
    expect(html).toContain("<!--nossr--><span>skel</span>")
    expect(stateScript).toBe(
      `<script id="kiko-state" type="application/json">{"v":1,"s":["static","tail"]}</script>`,
    )
  })
})

describe("renderToStreamPage — 流式整页 + 状态脚本", () => {
  it("先输出骨架，末尾追加与信号快照一致的状态脚本", async () => {
    const { renderToStreamPage } = await import("../src/ssr-page")
    const stream = renderToStreamPage(() => {
      const count = createSignal(7)
      return jsx("div", {
        children: [
          jsx("p", { children: count }),
          jsx(Suspend, {
            fallback: jsx("span", { children: "loading" }),
            children: new Promise(resolve =>
              setTimeout(() => resolve(jsx("b", { children: "late" })), 15),
            ),
          }),
        ],
      })
    })
    const reader = stream.getReader()
    let html = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      html += value
    }
    expect(html).toContain("<p><!---->7</p>")
    expect(html).toContain("<span>loading</span>")
    expect(html).toContain("<template data-kiko-suspend=")
    expect(html).toContain("<b>late</b></template>")
    expect(html).toContain('<script id="kiko-state" type="application/json">')
    expect(html).toContain('{"v":1,"s":[7]}')
  })

  it("流被取消时停止信号捕获，后续渲染不受污染", async () => {
    const { renderToStreamPage } = await import("../src/ssr-page")
    const stream = renderToStreamPage(() => {
      createSignal("captured")
      return jsx(Suspend, {
        fallback: "wait",
        children: new Promise(() => {}),
      })
    })
    const reader = stream.getReader()
    await reader.read()
    await reader.cancel("gone")
    // 捕获已停止：下一次独立渲染/捕获不应看到上一个流的信号
    const serial = await import("../src/signal-serialize")
    serial.startSignalCapture()
    try {
      expect(serial.serializeSignals()).toBe('{"v":1,"s":[]}')
    } finally {
      serial.stopSignalCapture()
    }
  })

  it("a sync render failure throws synchronously and stops capture", async () => {
    const { renderToStreamPage } = await import("../src/ssr-page")
    const serialize = await import("../src/signal-serialize")
    // A non-string nonce reaches escapeAttr synchronously during construction;
    // this is the sync-throw path through renderToStreamPage, which must stop
    // the capture window it opened.
    expect(() =>
      renderToStreamPage(() => jsx("p", { children: "x" }), { nonce: 123 as unknown as string }),
    ).toThrow()
    serialize.startSignalCapture()
    try {
      expect(serialize.serializeSignals()).toBe('{"v":1,"s":[]}')
    } finally {
      serialize.stopSignalCapture()
    }
  })

  it("a streaming component error is forwarded to the consumer and stops capture", async () => {
    const { renderToStreamPage } = await import("../src/ssr-page")
    const serialize = await import("../src/signal-serialize")
    const stream = renderToStreamPage(() => {
      throw new Error("stream page boom")
    })
    await expect(stream.getReader().read()).rejects.toThrow("stream page boom")
    serialize.startSignalCapture()
    try {
      expect(serialize.serializeSignals()).toBe('{"v":1,"s":[]}')
    } finally {
      serialize.stopSignalCapture()
    }
  })
})

describe("renderToFragment — D3 control-flow accessors and diagnostics", () => {
  it("keyed For passes branded item/index accessors that bind directly", async () => {
    const shapes: Array<{ item: boolean; index: boolean }> = []
    const html = await renderToFragment(() =>
      For({
        each: ["a", "b"],
        getKey: item => item,
        children: (item, index) => {
          shapes.push({ item: isReactiveNode(item), index: isReactiveNode(index) })
          return jsx("li", { children: [item, ":", index] })
        },
      }),
    )
    expect(html).toBe(`<!--for--><li><!---->a:<!---->0</li><li><!---->b:<!---->1</li>`)
    expect(shapes).toEqual([
      { item: true, index: true },
      { item: true, index: true },
    ])
  })

  it("keyed item accessor supports item() / .get() / .signal in SSR", async () => {
    const shapes: Array<{
      callable: boolean
      viaCall: string
      viaGet: string
      viaSignal: string
    }> = []
    const html = await renderToFragment(() =>
      For({
        each: [{ id: 1, v: "a" }],
        getKey: item => item.id,
        children: (item: unknown) => {
          const accessor = item as {
            (): { v: string }
            get(): { v: string }
            signal: { get(): { v: string } }
          }
          shapes.push({
            callable: typeof item === "function",
            viaCall: accessor().v,
            viaGet: accessor.get().v,
            viaSignal: accessor.signal.get().v,
          })
          return jsx("li", { children: accessor().v })
        },
      }),
    )
    expect(shapes).toEqual([{ callable: true, viaCall: "a", viaGet: "a", viaSignal: "a" }])
    expect(html).toBe(`<!--for--><li>a</li>`)
  })

  it("non-keyed For passes the raw item and a reactive index accessor", async () => {
    const itemTypes: string[] = []
    const indexBranded: boolean[] = []
    const html = await renderToFragment(() =>
      For({
        each: ["a", "b"],
        children: (item, index) => {
          itemTypes.push(typeof item)
          indexBranded.push(isReactiveNode(index))
          return jsx("li", { children: [item, ":", index] })
        },
      }),
    )
    expect(itemTypes).toEqual(["string", "string"])
    expect(indexBranded).toEqual([true, true])
    expect(html).toBe(`<!--for--><li>a:<!---->0</li><li>b:<!---->1</li>`)
  })

  it("throws a TypeError for duplicate keyed For keys", async () => {
    await expect(
      renderToFragment(() =>
        For({
          each: [
            { id: 1, v: "a" },
            { id: 1, v: "b" },
          ],
          getKey: item => item.id,
          children: item => jsx("li", { children: item().v }),
        }),
      ),
    ).rejects.toThrow(/duplicate key/)
  })

  it("rejects a plain getter function as For each / Show when", async () => {
    const list = createSignal([1])
    await expect(
      renderToFragment(() =>
        For({
          each: (() => list.get()) as unknown as readonly number[],
          children: (n: number) => jsx("li", { children: String(n) }),
        }),
      ),
    ).rejects.toThrow(/<For> each=\.\.\. received a plain function/)

    const on = createSignal(true)
    await expect(
      renderToFragment(() =>
        Show({
          when: (() => on.get()) as unknown as boolean,
          fallback: "off",
          children: "on",
        }),
      ),
    ).rejects.toThrow(/<Show> when=\.\.\. received a plain function/)
  })

  it("SSR keyed For accessors do not enter signal capture", async () => {
    startSignalCapture()
    try {
      const html = await renderToFragment(() => {
        const s = createSignal("x")
        return jsx("div", {
          children: [
            s,
            For({
              each: [1, 2],
              getKey: n => n,
              children: item => jsx("li", { children: item }),
            }),
          ],
        })
      })
      expect(html).toBe(`<div><!---->x<!--for--><li><!---->1</li><li><!---->2</li></div>`)
      expect(serializeSignals()).toBe('{"v":1,"s":["x"]}')
    } finally {
      stopSignalCapture()
    }
  })

  it("Show passes the falsy condition to a function fallback", async () => {
    const html = await renderToFragment(() =>
      Show({
        when: 0,
        children: "on",
        fallback: (v: unknown) => jsx("i", { children: `off:${String(v)}` }),
      }),
    )
    expect(html).toBe(`<!--show--><i>off:0</i>`)
  })

  it("uses JS truthiness for Show when (NaN and 0n are falsy)", async () => {
    for (const falsy of [NaN, 0n, -0, "", 0, false, null, undefined]) {
      expect(
        await renderToFragment(() => Show({ when: falsy, fallback: "off", children: "on" })),
      ).toBe(`<!--show-->off`)
    }
    for (const truthy of [1, 1n, "x", true, {}, []]) {
      expect(
        await renderToFragment(() => Show({ when: truthy, fallback: "off", children: "on" })),
      ).toBe(`<!--show-->on`)
    }
  })

  it("Suspend calls a children thunk once and renders its value", async () => {
    let calls = 0
    const html = await renderToFragment(() =>
      Suspend({
        fallback: "loading",
        children: () => {
          calls++
          return jsx("b", { children: "ok" })
        },
      }),
    )
    expect(html).toBe(`<!--suspend--><b>ok</b><!--/suspend-->`)
    expect(calls).toBe(1)
  })

  it("Suspend renders a fallback thunk on rejection (called once)", async () => {
    const reported: unknown[] = []
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => reported.push(e)
    let fallbackCalls = 0
    try {
      const { promise, reject } = Promise.withResolvers<Node>()
      const htmlPromise = renderToFragment(() =>
        Suspend({
          fallback: () => {
            fallbackCalls++
            return jsx("span", { children: "failed" })
          },
          children: promise,
        }),
      )
      reject(new Error("boom"))
      expect(await htmlPromise).toBe(`<!--suspend--><span>failed</span><!--/suspend-->`)
      expect(fallbackCalls).toBe(1)
      expect(reported.length).toBe(1)
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })

  it("rejects plain function children instead of stringifying them", async () => {
    await expect(
      renderToFragment(() => jsx("div", { children: (() => "nope") as never })),
    ).rejects.toThrow(/plain function was passed where a node\/value is rendered/)
    expect(() => streamValue(() => "nope")).toThrow(
      /plain function was passed where a node\/value is rendered/,
    )
  })

  it("rejects a plain function in raw-text children", async () => {
    await expect(
      renderToFragment(() => jsx("script", { children: (() => "x") as never })),
    ).rejects.toThrow(/plain function was passed where a node\/value is rendered/)
  })
})

describe("renderToFragment — 异步 ErrorBoundary 与嵌套异步", () => {
  it("resolves an async component nested in an element under Suspend", async () => {
    const Async: AsyncComponent = async () => jsx("span", { children: "nested" })
    const html = await renderToFragment(() =>
      Suspend({
        fallback: "loading",
        children: jsx("div", { children: jsx(Async, {}) }),
      }),
    )
    expect(html).toBe("<!--suspend--><div><span>nested</span></div><!--/suspend-->")
  })

  it("routes an async Suspend rejection to the nearest ErrorBoundary", async () => {
    const reported: unknown[] = []
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const { promise, reject } = Promise.withResolvers<Node>()
      const Async: AsyncComponent = async () => promise
      const errorSignal = new Signal.State<unknown>(null)
      let seen: unknown
      const htmlPromise = renderToFragment(() =>
        ErrorBoundary({
          fallback: "boundary-fb",
          errorSignal,
          onError: (e: unknown) => {
            seen = e
          },
          children: () =>
            Suspend({
              fallback: "loading",
              children: jsx("div", { children: jsx(Async, {}) }),
            }),
        }),
      )
      reject(new Error("ssr async boom"))
      expect(await htmlPromise).toBe("<!--error-boundary-->boundary-fb")
      expect((seen as Error).message).toBe("ssr async boom")
      expect((errorSignal.get() as Error).message).toBe("ssr async boom")
      expect(reported).toEqual([])
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })

  it("catches a direct async child rejection in ErrorBoundary", async () => {
    const { promise, reject } = Promise.withResolvers<Node>()
    const Async: AsyncComponent = async () => promise
    const htmlPromise = renderToFragment(() =>
      ErrorBoundary({
        fallback: "boundary-fb",
        children: () => jsx(Async, {}),
      }),
    )
    reject(new Error("direct boom"))
    expect(await htmlPromise).toBe("<!--error-boundary-->boundary-fb")
  })

  it("isolates async errors to the nearest nested ErrorBoundary", async () => {
    const { promise, reject } = Promise.withResolvers<Node>()
    const Async: AsyncComponent = async () => promise
    let outer = 0
    let inner = 0
    const htmlPromise = renderToFragment(() =>
      ErrorBoundary({
        fallback: "outer-fb",
        onError: () => {
          outer++
        },
        children: () =>
          ErrorBoundary({
            fallback: "inner-fb",
            onError: () => {
              inner++
            },
            children: () =>
              Suspend({
                fallback: "loading",
                children: jsx("div", { children: jsx(Async, {}) }),
              }),
          }),
      }),
    )
    reject(new Error("inner boom"))
    expect(await htmlPromise).toBe("<!--error-boundary--><!--error-boundary-->inner-fb")
    expect(inner).toBe(1)
    expect(outer).toBe(0)
  })

  it("emits innerHTML raw content and ignores children", async () => {
    const html = await renderToFragment(() =>
      jsx("div", { innerHTML: "<b>raw</b>", children: "ignored" }),
    )
    expect(html).toBe("<div><b>raw</b></div>")
  })
})
