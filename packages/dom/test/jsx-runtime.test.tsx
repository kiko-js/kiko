/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll } from "bun:test"
import { jsx, Fragment, Style, cleanupWatchers, setProp, toNodes } from "../src/jsx-runtime"
import { realizeLazy as realize } from "../src/lazy-node"
import { render } from "../src/render"
import { hydrate } from "../src/hydrate"
import type { Component } from "../src/jsx-runtime"
import { createSignal } from "../src/signal"
import { createReactiveAccessor } from "../src/reactive"
import { captureConsoleWarn } from "./console-capture"

beforeAll(async () => {
  await import("./setup")
})

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

describe("jsx", () => {
  it("creates an element from string tag", () => {
    const el = jsx("div", { id: "root" }) as HTMLElement
    expect(el.tagName).toBe("DIV")
    expect(el.id).toBe("root")
  })

  it("renders text children", () => {
    const el = jsx("span", { children: "hello" }) as HTMLElement
    expect(el.textContent).toBe("hello")
  })

  it("renders nested elements", () => {
    const el = jsx("div", {
      children: jsx("span", { children: "nested" }),
    }) as HTMLElement
    expect(el.innerHTML).toContain("<span>nested</span>")
  })

  it("renders multiple children", () => {
    const el = jsx("div", {
      children: [jsx("span", { children: "A" }), jsx("span", { children: "B" })],
    }) as HTMLElement
    expect(el.children.length).toBe(2)
  })

  it("sets attributes", () => {
    const el = jsx("input", { type: "text", placeholder: "Name" }) as HTMLInputElement
    expect(el.getAttribute("type")).toBe("text")
    expect(el.getAttribute("placeholder")).toBe("Name")
  })

  it("attaches event listeners", () => {
    let clicked = false
    const container = document.createElement("div")
    const dispose = render(
      jsx("button", {
        onClick: () => {
          clicked = true
        },
      }) as HTMLElement,
      container,
    )
    container.querySelector("button")!.click()
    expect(clicked).toBe(true)
    dispose()
  })

  it("calls function components", () => {
    function Greet(props: { name: string }) {
      return jsx("span", { children: `Hello ${props.name}` })
    }
    const el = realize(jsx(Greet as Component, { name: "World" })) as HTMLElement
    expect(el.tagName).toBe("SPAN")
    expect(el.textContent).toBe("Hello World")
  })

  it("renders numbers as text", () => {
    const el = jsx("span", { children: 42 }) as HTMLElement
    expect(el.textContent).toBe("42")
  })

  it("Fragment renders children without wrapper", () => {
    const frag = Fragment({
      children: [jsx("span", { children: "A" }), jsx("span", { children: "B" })],
    })
    const div = jsx("div", { children: frag })
    expect((div as HTMLElement).children.length).toBe(2)
  })

  it("renders signal as text child and updates", async () => {
    const count = createSignal(0)
    const el = jsx("span", { children: count }) as HTMLElement
    expect(el.textContent).toBe("0")
    count.set(5)
    await Promise.resolve()
    expect(el.textContent).toBe("5")
  })

  it("renders signal as prop and updates", async () => {
    const value = createSignal("hello")
    const el = jsx("input", { value }) as HTMLInputElement
    expect(el.value).toBe("hello")
    value.set("world")
    await Promise.resolve()
    expect(el.value).toBe("world")
  })

  it("renders mixed static and signal children", async () => {
    const name = createSignal("World")
    const el = jsx("div", {
      children: ["Hello ", name],
    }) as HTMLElement
    expect(el.textContent).toBe("Hello World")
    name.set("Bun")
    await Promise.resolve()
    expect(el.textContent).toBe("Hello Bun")
  })

  it("applies a function ref to the created element", () => {
    let captured: HTMLElement | null = null
    const el = jsx("div", {
      ref: (node: HTMLElement) => {
        captured = node
      },
    }) as HTMLElement
    expect(captured === el).toBe(true)
  })

  it("assigns to a ref object's current", () => {
    const ref: { current: Element | null } = { current: null }
    const el = jsx("span", { ref }) as HTMLElement
    expect(ref.current).toBe(el)
  })

  it("calls ref cleanup when the node is cleaned up", () => {
    let cleanups = 0
    const el = jsx("div", {
      ref: (node: HTMLElement) => {
        expect(node.tagName).toBe("DIV")
        return () => {
          cleanups++
        }
      },
    }) as HTMLElement
    expect(cleanups).toBe(0)
    cleanupWatchers(el)
    expect(cleanups).toBe(1)
    // cleanup is idempotent: a second pass does not re-run the callback
    cleanupWatchers(el)
    expect(cleanups).toBe(1)
  })

  it("does not treat a ref returning void as cleanup", () => {
    let called = false
    jsx("div", {
      ref: () => {
        called = true
      },
    })
    expect(called).toBe(true)
  })

  it("treats boolean attribute false as removal", () => {
    const el = jsx("button", { disabled: false }) as HTMLButtonElement
    expect(el.hasAttribute("disabled")).toBe(false)
    const on = jsx("button", { disabled: true }) as HTMLButtonElement
    expect(on.hasAttribute("disabled")).toBe(true)
    expect(on.getAttribute("disabled")).toBe("")
  })

  it("removes boolean attribute when signal flips to false", async () => {
    const flag = createSignal(true)
    const el = jsx("input", { disabled: flag }) as HTMLInputElement
    expect(el.hasAttribute("disabled")).toBe(true)
    flag.set(false)
    await Promise.resolve()
    expect(el.hasAttribute("disabled")).toBe(false)
  })

  it("normalizes className to class attribute", () => {
    const el = jsx("div", { className: "foo" }) as HTMLElement
    expect(el.getAttribute("class")).toBe("foo")
  })
  it("normalizes React-style camelCase attrs with lowercase IDL (autoFocus/htmlFor)", () => {
    // `autoFocus` must not become a bogus `auto-focus` attribute (browsers ignore it).
    const input = jsx("input", { autoFocus: true }) as HTMLInputElement
    expect(input.hasAttribute("autofocus")).toBe(true)
    expect(input.hasAttribute("auto-focus")).toBe(false)
    const label = jsx("label", { htmlFor: "name" }) as HTMLLabelElement
    expect(label.getAttribute("for")).toBe("name")
    expect(label.hasAttribute("html-for")).toBe(false)
  })

  it("applies style object via CSSStyleDeclaration", () => {
    const el = jsx("div", { style: { color: "red", "font-weight": "bold" } }) as HTMLElement
    expect(el.style.color).toBe("red")
    expect(el.style.fontWeight).toBe("bold")
  })

  it("applies style string as attribute", () => {
    const el = jsx("div", { style: "color: blue" }) as HTMLElement
    expect(el.getAttribute("style")).toBe("color: blue")
  })

  it("creates svg elements in the SVG namespace", () => {
    const svg = jsx("svg", { children: jsx("path", { d: "M0 0" }) }) as SVGSVGElement
    expect(svg.namespaceURI).toBe("http://www.w3.org/2000/svg")
    const path = svg.firstChild as SVGPathElement
    expect(path.namespaceURI).toBe("http://www.w3.org/2000/svg")
    expect(path.getAttribute("d")).toBe("M0 0")
  })

  it("maps SVG camelCase presentation attrs to kebab-case", () => {
    const svg = jsx("svg", {
      children: jsx("path", { d: "M0 0", strokeWidth: 2, strokeLinecap: "round" }),
    }) as SVGSVGElement
    const path = svg.firstChild as SVGPathElement
    expect(path.getAttribute("stroke-width")).toBe("2")
    expect(path.getAttribute("stroke-linecap")).toBe("round")
    // Spec-correct camelCase SVG attrs (IDL fallback) keep their casing.
    const svg2 = jsx("svg", { viewBox: "0 0 10 10" }) as SVGSVGElement
    expect(svg2.getAttribute("viewBox")).toBe("0 0 10 10")
  })

  it("signal event handler replaces instead of accumulating", async () => {
    const handlerSig = createSignal<() => void>(() => {})
    const container = document.createElement("div")
    const dispose = render(jsx("div", { onClick: handlerSig }) as HTMLElement, container)
    const el = container.querySelector("div")!
    // Delegated dispatch requires a bubbling event.
    const fire = () => el.dispatchEvent(new window.Event("click", { bubbles: true }))
    let count = 0
    const a = (): void => {
      count++
    }
    const b = (): void => {
      count += 10
    }
    handlerSig.set(a)
    await flush()
    fire()
    expect(count).toBe(1)
    handlerSig.set(b)
    await flush()
    fire()
    // b only — old listener removed, not double-fired
    expect(count).toBe(11)
    dispose()
  })

  it("signal style object removes stale properties on update", async () => {
    const styleSig = createSignal<Record<string, string>>({ color: "red", "font-weight": "bold" })
    const el = jsx("div", { style: styleSig }) as HTMLElement
    expect(el.style.color).toBe("red")
    expect(el.style.fontWeight).toBe("bold")
    styleSig.set({ background: "blue" })
    const { promise, resolve } = Promise.withResolvers<void>()
    queueMicrotask(resolve)
    await promise
    expect(el.style.background).toBe("blue")
    expect(el.style.color).toBe("")
    expect(el.style.fontWeight).toBe("")
  })

  it("signal style switching to a string then null clears object styles", async () => {
    const styleSig = createSignal<Record<string, string> | string | null>({ color: "red" })
    const el = jsx("div", { style: styleSig }) as HTMLElement
    expect(el.style.color).toBe("red")
    styleSig.set("color: blue")
    await flush()
    expect(el.getAttribute("style")).toBe("color: blue")
    styleSig.set(null)
    await flush()
    expect(el.hasAttribute("style")).toBe(false)
  })

  it("skips null/undefined/false/true children", () => {
    const el = jsx("div", {
      children: [null, undefined, false, true, "x"],
    }) as HTMLElement
    expect(el.textContent).toBe("x")
    expect(el.childNodes.length).toBe(1)
  })

  it("falls back to setAttribute when IDL assignment throws (SVG readonly props)", () => {
    // happy-dom 中部分 SVG 属性（如 cx/cy/r）是只读 IDL：赋值抛错时回退属性
    const circle = jsx("circle", { cx: 5, cy: 3, r: 4 }) as SVGCircleElement
    const cx = circle.getAttribute("cx")
    const cy = circle.getAttribute("cy")
    const r = circle.getAttribute("r")
    // 无论走 IDL 还是属性回退，值都必须可读
    expect(String(cx ?? circle.cx)).toBe("5")
    expect(String(cy ?? circle.cy)).toBe("3")
    expect(String(r ?? circle.r)).toBe("4")
  })

  it("normalizes unknown camelCase props to kebab-case attributes", () => {
    const el = jsx("div", { "data-foo-bar": "1", strokeWidth: 2 }) as HTMLElement
    expect(el.getAttribute("data-foo-bar")).toBe("1")
    expect(el.getAttribute("stroke-width")).toBe("2")
  })

  it("Fragment with a signal child stays reactive", async () => {
    const count = createSignal(0)
    const frag = Fragment({ children: count })
    const div = jsx("div", { children: frag }) as HTMLElement
    expect(div.textContent).toBe("0")
    count.set(5)
    await flush()
    expect(div.textContent).toBe("5")
  })
})

describe("binding reliability", () => {
  it("a throwing signal render does not permanently kill the binding", async () => {
    const errors: unknown[] = []
    const prevReport = globalThis.reportError
    globalThis.reportError = (e: unknown) => errors.push(e)
    try {
      const count = createSignal<unknown>(1)
      const el = jsx("span", { children: count }) as HTMLElement
      expect(el.textContent).toBe("1")
      // 信号值变成 promise:在 Suspend 外渲染 toNodes 抛错
      count.set(Promise.resolve("x"))
      await flush()
      expect(el.textContent).toBe("1")
      expect(errors.length).toBe(1)
      // 修复前:re-arm 被跳过,one-shot watcher 永久失效,后续更新全丢
      count.set(2)
      await flush()
      expect(el.textContent).toBe("2")
    } finally {
      globalThis.reportError = prevReport
    }
  })

  it("nullish IDL props do not render 'undefined' strings", async () => {
    const input = jsx("input", { value: undefined }) as HTMLInputElement
    expect(input.getAttribute("value")).toBeNull()
    const div = jsx("div", { id: null }) as HTMLElement
    expect(div.getAttribute("id")).toBeNull()
    // 信号驱动路径同样跳过 nullish
    const sig = createSignal<string | undefined>("x")
    const input2 = jsx("input", { value: sig }) as HTMLInputElement
    expect(input2.value).toBe("x")
    sig.set(undefined)
    await flush()
    expect(input2.getAttribute("value")).toBeNull()
    sig.set("y")
    await flush()
    expect(input2.value).toBe("y")
  })
})

describe("Style scoping and sheets", () => {
  it("warns when a scoped <Style> is inserted directly into the Document (no ancestor element)", () => {
    const anchor = Style({ children: "div{color:red}" })
    const { warnings } = captureConsoleWarn(() => {
      const el = document.createElement("div")
      el.appendChild(anchor)
    })
    // Appending to an element is fine (no warning); a raw document-level
    // insertion is the broken case the warning exists for.
    expect(warnings).toEqual([])
    const docAnchor = Style({ children: "div{color:red}" })
    const docWarn = captureConsoleWarn(() => {
      // render() into a ShadowRoot/Document has no element ancestor; use the
      // exported helper's observable behavior via a real render into a shadow root.
      const host = document.createElement("div")
      const shadow = host.attachShadow({ mode: "open" })
      render(Style({ children: "div{color:red}" }), shadow as unknown as Element)
    })
    expect(docWarn.warnings.some(w => w.includes("<Style> at fragment root"))).toBe(true)
    // The anchor carries the scope prefix so it can still be adopted if moved.
    expect((docAnchor as Comment).textContent).toContain("kiko-scope:")
    cleanupWatchers(docAnchor)
  })

  it("a Show branch (temporary fragment) does not emit a false scope warning", () => {
    const { warnings } = captureConsoleWarn(() => {
      const container = document.createElement("div")
      render(
        jsx("div", {
          children: Fragment({
            children: jsx("span", { children: "x" }),
          }),
        }),
        container,
      )
      // Direct fragment root passed through toNodes: temporary, no warning.
      toNodes(Fragment({ children: Style({ children: "div{color:red}" }) }))
    })
    expect(warnings).toEqual([])
  })

  it("extracts nested array CSS (and signals inside arrays), skipping nullish/boolean entries", () => {
    const view = document.defaultView as unknown as { CSSStyleSheet?: unknown }
    const saved = view.CSSStyleSheet
    view.CSSStyleSheet = undefined
    try {
      const color = createSignal("red")
      const frag = Style({
        global: true,
        children: [
          ["span{color:", color, "}"],
          [null, false, "div{margin:0}"],
        ],
      }) as DocumentFragment
      const styleEl = frag.querySelector("style") as HTMLStyleElement
      // extractCssText flattens arrays and joins parts with newlines.
      expect(styleEl.textContent).toBe("span{color:\nred\n}\ndiv{margin:0}")
      // Reactive css updates still flow through the flattened signal list.
      color.set("blue")
      return flush().then(() => {
        expect(styleEl.textContent).toContain("blue")
        cleanupWatchers(frag.childNodes[0]!)
      })
    } finally {
      view.CSSStyleSheet = saved
    }
  })

  it("re-adopts a scoped sheet when the anchor is swapped out and back in", async () => {
    const baseline = document.adoptedStyleSheets.length
    const css = createSignal("span{color:red}")
    // Style() adopts its sheet at construction time.
    const styleNode = Style({ children: css })
    expect(document.adoptedStyleSheets.length).toBe(baseline + 1)
    const which = createSignal<unknown>(styleNode)
    const container = document.createElement("div")
    const dispose = render(jsx("div", { children: which }) as Node, container)
    expect(document.adoptedStyleSheets.length).toBe(baseline + 1)

    which.set(jsx("span", { children: "plain" }))
    await flush()
    // Swapped out: its cleanup un-adopts the sheet.
    expect(document.adoptedStyleSheets.length).toBe(baseline)

    which.set(styleNode)
    await flush()
    // Swapped back in: the same anchor re-adopts its sheet so the css applies.
    expect(document.adoptedStyleSheets.length).toBe(baseline + 1)
    expect(
      Array.from(document.adoptedStyleSheets).some(s =>
        Array.from(s.cssRules).some(r => r.cssText.includes("color: red")),
      ),
    ).toBe(true)

    dispose()
    expect(document.adoptedStyleSheets.length).toBe(baseline)
  })
})

describe("SVG props", () => {
  it("falls back to attributes for readonly SVG IDL props (cx/cy/r/width/height)", () => {
    // happy-dom throws on assigning the readonly SVGAnimatedLength IDL props;
    // the runtime must fall back to setAttribute instead of losing the value.
    const circle = jsx("circle", { cx: 5, cy: 3, r: 4 }) as SVGCircleElement
    expect(circle.getAttribute("cx")).toBe("5")
    expect(circle.getAttribute("cy")).toBe("3")
    expect(circle.getAttribute("r")).toBe("4")

    const rect = jsx("rect", { x: 1, y: 2, width: 10, height: 20 }) as SVGRectElement
    expect(rect.getAttribute("x")).toBe("1")
    expect(rect.getAttribute("y")).toBe("2")
    expect(rect.getAttribute("width")).toBe("10")
    expect(rect.getAttribute("height")).toBe("20")
  })

  it("keeps spec casing for SVG-only attributes while kebab-casing presentation props", () => {
    const svg = jsx("svg", {
      viewBox: "0 0 10 10",
      preserveAspectRatio: "xMidYMid meet",
      children: jsx("path", { d: "M0 0", strokeWidth: 2, fillOpacity: 0.5 }),
    }) as SVGSVGElement
    expect(svg.getAttribute("viewBox")).toBe("0 0 10 10")
    expect(svg.getAttribute("preserveAspectRatio")).toBe("xMidYMid meet")
    const path = svg.firstChild as SVGPathElement
    expect(path.getAttribute("stroke-width")).toBe("2")
    expect(path.getAttribute("fill-opacity")).toBe("0.5")
  })
})

describe("component ref and hydration rebuild", () => {
  it("warns and skips when a component ref targets an array or text output", () => {
    const ArrayComp: Component = () =>
      [jsx("span", { children: "a" }), jsx("span", { children: "b" })] as unknown as Node
    const TextComp: Component = () => "text" as unknown as Node
    for (const Comp of [ArrayComp, TextComp]) {
      const { warnings } = captureConsoleWarn(() => {
        jsx("div", { children: jsx(Comp, { ref: () => {} }) })
      })
      expect(
        warnings.some(w => w.includes("ref on a component that does not return a single element")),
      ).toBe(true)
    }
  })

  it("does not warn for a ref on a null-returning component", () => {
    const NullComp: Component = () => null as unknown as Node
    const { warnings } = captureConsoleWarn(() => {
      jsx("div", { children: jsx(NullComp, { ref: () => {} }) })
    })
    expect(warnings).toEqual([])
  })

  it("rebuilds a hydrated PendingNode child into its real DOM instead of stringifying it", () => {
    // Capture a real PendingNode produced during hydration: the component body
    // runs under hydrate() and its `jsx("span")` returns a placeholder.
    let captured: unknown = null
    const Capture = (): Node => {
      const pending = jsx("span", { children: "rebuilt" })
      captured = pending
      return pending
    }
    const container = document.createElement("div")
    container.innerHTML = "<span>rebuilt</span>"
    const dispose = hydrate(() => jsx(Capture, null) as Node, container)
    expect(container.textContent).toBe("rebuilt")
    expect((captured as { kind?: string })?.kind).toBe("element")
    dispose()

    // Using the stale placeholder as a child after hydration must go through
    // its rebuild() closure — not become "[object Object]" text.
    const host = jsx("div", { children: captured }) as HTMLElement
    expect(host.innerHTML).toBe("<span>rebuilt</span>")
    expect(host.textContent).toBe("rebuilt")
  })
})

describe("event handler clearing and non-function on* props", () => {
  it("signal-bound delegated handler set to null/undefined stops dispatching", async () => {
    const handler = createSignal<unknown>(() => {})
    let clicks = 0
    const container = document.createElement("div")
    const dispose = render(jsx("button", { onClick: handler, children: "b" }) as Node, container)
    const el = container.querySelector("button")!
    const fire = () => el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    handler.set(() => {
      clicks++
    })
    await flush()
    fire()
    expect(clicks).toBe(1)

    // Clearing the handler must remove the delegated registration — not leave
    // the previous function active.
    handler.set(null)
    await flush()
    fire()
    expect(clicks).toBe(1)

    handler.set(undefined)
    await flush()
    fire()
    expect(clicks).toBe(1)

    // Installing a handler again works.
    handler.set(() => {
      clicks += 10
    })
    await flush()
    fire()
    expect(clicks).toBe(11)
    dispose()
  })

  it("signal-bound capture handler set to null removes the direct listener", async () => {
    const handler = createSignal<unknown>(() => {})
    let clicks = 0
    const container = document.createElement("div")
    const dispose = render(
      jsx("div", { onClickCapture: handler, children: "x" }) as Node,
      container,
    )
    const el = container.querySelector("div")!
    const fire = () => el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    handler.set(() => {
      clicks++
    })
    await flush()
    fire()
    expect(clicks).toBe(1)
    handler.set(null)
    await flush()
    fire()
    expect(clicks).toBe(1)
    dispose()
  })

  it("a null/undefined onClick prop emits no bogus on-click attribute", () => {
    const el = jsx("button", { onClick: null, children: "x" }) as HTMLElement
    expect(el.getAttribute("on-click")).toBeNull()
    expect(el.hasAttribute("on-click")).toBe(false)
    expect(el.getAttributeNames()).toEqual([])

    const el2 = jsx("button", { onClick: undefined, children: "x" }) as HTMLElement
    expect(el2.getAttributeNames()).toEqual([])
  })

  it("signal-bound handler starting null is inert, then installs on function", async () => {
    const handler = createSignal<unknown>(null)
    let clicks = 0
    const container = document.createElement("div")
    const dispose = render(jsx("button", { onClick: handler, children: "b" }) as Node, container)
    const el = container.querySelector("button")!
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    expect(clicks).toBe(0)
    handler.set(() => {
      clicks++
    })
    await flush()
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    expect(clicks).toBe(1)
    dispose()
  })

  it("a signal prop flipping from a handler to a string does not create an attribute", async () => {
    const handler = createSignal<unknown>(() => {})
    const el = jsx("button", { onClick: handler }) as HTMLElement
    expect(el.getAttributeNames()).toEqual([])
    handler.set("not-a-function")
    await flush()
    expect(el.getAttributeNames()).toEqual([])
  })
})

describe("style object keys (client)", () => {
  it("maps camelCase / vendor-prefixed keys to CSS property names, keeping --custom", () => {
    // happy-dom drops vendor-prefixed declarations from CSSStyleDeclaration, so
    // spy on the setProperty calls to assert the exact property names.
    const el = document.createElement("div")
    const calls: Array<[string, string]> = []
    el.style.setProperty = ((prop: string, value: string) => {
      calls.push([prop, value])
    }) as typeof el.style.setProperty
    setProp(el, "style", {
      fontSize: "12px",
      WebkitTransform: "scale(1)",
      msTransform: "none",
      "--accent": "red",
    })
    expect(calls).toEqual([
      ["font-size", "12px"],
      ["-webkit-transform", "scale(1)"],
      ["-ms-transform", "none"],
      ["--accent", "red"],
    ])
  })

  it("converts camelCase/vendor keys on signal updates and removes stale names", async () => {
    const el = document.createElement("div")
    const set: Array<[string, string]> = []
    const removed: string[] = []
    el.style.setProperty = ((prop: string, value: string) => {
      set.push([prop, value])
    }) as typeof el.style.setProperty
    el.style.removeProperty = ((prop: string) => {
      removed.push(prop)
      return ""
    }) as typeof el.style.removeProperty
    const styleSig = createSignal<Record<string, string>>({
      fontSize: "12px",
      WebkitTransform: "scale(1)",
    })
    setProp(el, "style", styleSig)
    expect(set).toEqual([
      ["font-size", "12px"],
      ["-webkit-transform", "scale(1)"],
    ])
    styleSig.set({ msTransform: "none" })
    await flush()
    expect(removed).toEqual(["font-size", "-webkit-transform"])
    expect(set).toEqual([
      ["font-size", "12px"],
      ["-webkit-transform", "scale(1)"],
      ["-ms-transform", "none"],
    ])
  })

  it("applies supported camelCase style keys through CSSStyleDeclaration", () => {
    const el = jsx("div", {
      style: { fontSize: "12px", "--accent": "red" },
    }) as HTMLElement
    expect(el.style.fontSize).toBe("12px")
    expect(el.style.getPropertyValue("--accent")).toBe("red")
  })

  it("removes properties whose keys disappear on signal update (camelCase included)", async () => {
    const styleSig = createSignal<Record<string, string>>({
      fontSize: "12px",
      backgroundColor: "red",
    })
    const el = jsx("div", { style: styleSig }) as HTMLElement
    expect(el.style.fontSize).toBe("12px")
    expect(el.style.backgroundColor).toBe("red")
    styleSig.set({ marginTop: "4px" })
    await flush()
    expect(el.style.marginTop).toBe("4px")
    expect(el.style.fontSize).toBe("")
    expect(el.style.backgroundColor).toBe("")
  })

  it("skips nullish/false style values on static and signal paths", async () => {
    const el = jsx("div", {
      style: { color: "red", background: null, border: false },
    }) as HTMLElement
    expect(el.style.color).toBe("red")
    expect(el.style.background).toBe("")
    expect(el.style.border).toBe("")

    const sig = createSignal<Record<string, string | null | false>>({
      fontSize: "10px",
      color: "red",
    })
    const el2 = jsx("div", { style: sig }) as HTMLElement
    expect(el2.style.fontSize).toBe("10px")
    expect(el2.style.color).toBe("red")
    sig.set({ fontSize: "10px", color: null })
    await flush()
    expect(el2.style.fontSize).toBe("10px")
    expect(el2.style.color).toBe("")
  })
})

describe("dataset prop (client)", () => {
  it("maps camelCase keys to data-* attributes", () => {
    const el = jsx("div", {
      dataset: { userId: 42, isActive: true, off: false, nil: null, "data-x": "y" },
    }) as HTMLElement
    expect(el.getAttribute("data-user-id")).toBe("42")
    expect(el.getAttribute("data-is-active")).toBe("true")
    expect(el.hasAttribute("data-off")).toBe(false)
    expect(el.hasAttribute("data-nil")).toBe(false)
    expect(el.getAttribute("data-x")).toBe("y")
    expect(el.dataset.userId).toBe("42")
  })

  it("removes data-* attributes whose keys disappear on signal update", async () => {
    const data = createSignal<Record<string, string> | null>({ userId: "1", role: "admin" })
    const el = jsx("div", { dataset: data }) as HTMLElement
    expect(el.dataset.userId).toBe("1")
    expect(el.dataset.role).toBe("admin")
    data.set({ userId: "2" })
    await flush()
    expect(el.dataset.userId).toBe("2")
    expect(el.hasAttribute("data-role")).toBe(false)
    data.set(null)
    await flush()
    expect(el.hasAttribute("data-user-id")).toBe(false)
  })
})

describe("checked/selected boolean IDL props", () => {
  it("assigns the IDL property and keeps the attribute in sync (static)", () => {
    const input = jsx("input", { checked: true }) as HTMLInputElement
    expect(input.checked).toBe(true)
    expect(input.hasAttribute("checked")).toBe(true)
    const off = jsx("input", { checked: false }) as HTMLInputElement
    expect(off.checked).toBe(false)
    expect(off.hasAttribute("checked")).toBe(false)
    const opt = jsx("option", { selected: true }) as HTMLOptionElement
    expect(opt.selected).toBe(true)
    expect(opt.hasAttribute("selected")).toBe(true)
    const optOff = jsx("option", { selected: false }) as HTMLOptionElement
    expect(optOff.selected).toBe(false)
    expect(optOff.hasAttribute("selected")).toBe(false)
  })

  it("updates property and attribute reactively and removes when falsy", async () => {
    const flag = createSignal(true)
    const input = jsx("input", { checked: flag }) as HTMLInputElement
    expect(input.checked).toBe(true)
    expect(input.hasAttribute("checked")).toBe(true)
    flag.set(false)
    await flush()
    expect(input.checked).toBe(false)
    expect(input.hasAttribute("checked")).toBe(false)
    flag.set(true)
    await flush()
    expect(input.checked).toBe(true)
    expect(input.hasAttribute("checked")).toBe(true)
  })
})

describe("ref ordering and cleanup", () => {
  it("runs an intrinsic ref after children are appended", () => {
    const observed: { value: { childCount: number; text: string | null } | null } = {
      value: null,
    }
    const el = jsx("div", {
      ref: (node: HTMLElement) => {
        observed.value = { childCount: node.childNodes.length, text: node.textContent }
      },
      children: [jsx("span", { children: "a" }), "b"],
    }) as HTMLElement
    expect(observed.value).toEqual({ childCount: 2, text: "ab" })
    expect(el.childNodes.length).toBe(2)
  })

  it("clears an object ref to null on node cleanup", () => {
    const ref: { current: HTMLElement | null } = { current: null }
    const el = jsx("div", { ref }) as HTMLElement
    expect(ref.current).toBe(el)
    cleanupWatchers(el)
    expect(ref.current).toBeNull()
  })

  it("does not clear an object ref that now points at a different element", () => {
    const ref: { current: HTMLElement | null } = { current: null }
    const first = jsx("div", { ref }) as HTMLElement
    const second = jsx("span", { ref }) as HTMLElement
    cleanupWatchers(first)
    expect(ref.current).toBe(second)
    cleanupWatchers(second)
    expect(ref.current).toBeNull()
  })

  it("runs a component ref after its root element's children exist", () => {
    const observed: { value: { childCount: number; text: string | null } | null } = {
      value: null,
    }
    const Comp = () => jsx("div", { children: [jsx("span", { children: "x" }), "y"] }) as Node
    realize(
      jsx(Comp, {
        ref: (node: HTMLElement) => {
          observed.value = { childCount: node.childNodes.length, text: node.textContent }
        },
      }),
    )
    expect(observed.value).toEqual({ childCount: 2, text: "xy" })
  })
})

describe("plain function value slots", () => {
  it("rejects a plain function child in an intrinsic element", () => {
    expect(() => jsx("div", { children: () => "x" })).toThrow(TypeError)
    expect(() => jsx("div", { children: () => "x" })).toThrow(/plain function/)
  })

  it("rejects a plain function nested in an array child", () => {
    expect(() => jsx("div", { children: [jsx("span", { children: "a" }), () => "x"] })).toThrow(
      /plain function/,
    )
  })

  it("rejects a plain function passed to toNodes", () => {
    expect(() => toNodes(() => "x")).toThrow(/plain function/)
  })

  it("rejects a plain function child in Fragment", () => {
    expect(() => Fragment({ children: () => "x" })).toThrow(/plain function/)
  })

  it("rejects a plain function in <Style> children", () => {
    expect(() => Style({ children: () => ".x{}" })).toThrow(/plain function/)
  })

  it("still accepts reactive accessors (callable, branded) as children", () => {
    const sig = createSignal("hi")
    const accessor = createReactiveAccessor(() => sig.get(), sig)
    const el = jsx("span", { children: accessor }) as HTMLElement
    expect(el.textContent).toBe("hi")
  })

  it("reports a plain function resolved from a signal child and keeps the binding alive", async () => {
    const errors: unknown[] = []
    const prev = globalThis.reportError
    globalThis.reportError = (e: unknown) => errors.push(e)
    try {
      const bad = createSignal<unknown>("ok")
      const el = jsx("span", { children: bad }) as HTMLElement
      expect(el.textContent).toBe("ok")
      bad.set(() => "x")
      await flush()
      expect(errors.length).toBe(1)
      expect(errors[0]).toBeInstanceOf(TypeError)
      bad.set("recovered")
      await flush()
      expect(el.textContent).toBe("recovered")
    } finally {
      globalThis.reportError = prev
    }
  })
})

describe("key prop runtime behavior", () => {
  it("is ignored at runtime (no key attribute emitted)", () => {
    const el = jsx("div", { key: "k", id: "x" }) as HTMLElement
    expect(el.hasAttribute("key")).toBe(false)
    expect(el.id).toBe("x")
  })
})
