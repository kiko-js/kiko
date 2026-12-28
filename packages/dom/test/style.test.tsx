/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll, beforeEach } from "bun:test"
import { Style } from "../src/jsx-runtime"
import { render } from "../src/render"
import { Show, For } from "../src/flow"
import { createSignal } from "../src/signal"
import { createScopeAttr, rewriteScopedCss } from "../src/style"
import { captureConsoleWarn } from "./console-capture"

beforeAll(async () => {
  await import("./setup")
})

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

function adoptedRules(): string[] {
  return Array.from(document.adoptedStyleSheets).flatMap(sheet =>
    Array.from(sheet.cssRules).map(rule => rule.cssText),
  )
}

function scopeAttrIn(cssText: string): string {
  const m = /\[(data-kiko-v\d+)\]/.exec(cssText)
  if (m === null) throw new Error(`no scope attr in: ${cssText}`)
  return m[1]!
}

beforeEach(() => {
  // happy-dom shares one document across tests in a file — drop adopted sheets
  const sheets = document.adoptedStyleSheets as unknown as CSSStyleSheet[]
  sheets.length = 0
})

describe("Style — constructable stylesheets", () => {
  it("adopts a sheet and scopes selectors to the containing element", () => {
    const el = (
      <div>
        <Style>{`.card { color: red }`}</Style>
        <p class="card">x</p>
      </div>
    ) as HTMLElement
    expect(document.adoptedStyleSheets.length).toBe(1)
    const [rule] = adoptedRules()
    expect(rule).toMatch(/\[data-kiko-v\d+\] \.card, \[data-kiko-v\d+\]\.card \{ color: red; \}/)
    expect(el.hasAttribute(scopeAttrIn(rule!))).toBe(true)
  })

  it("scopes via the intrinsic <style> spelling", () => {
    const el = (
      <div>
        <style>{`.title { font-weight: bold }`}</style>
        <p class="title">t</p>
      </div>
    ) as HTMLElement
    // intercepted — no <style> element in the DOM, only the adopted sheet
    expect(el.querySelector("style")).toBeNull()
    const [rule] = adoptedRules()
    expect(rule).toMatch(/\[data-kiko-v\d+\] \.title/)
    expect(el.hasAttribute(scopeAttrIn(rule!))).toBe(true)
  })

  it("injects global css unchanged with global", () => {
    const el = (
      <div>
        <Style global>{`body { margin: 0 }`}</Style>
      </div>
    ) as HTMLElement
    expect(adoptedRules()).toEqual(["body { margin: 0px; }"])
    expect(el.getAttributeNames()).toHaveLength(0)
  })

  it("gives each scoped style its own scope attribute", () => {
    const el = (
      <div>
        <Style>{`.a { color: red }`}</Style>
        <Style>{`.b { color: blue }`}</Style>
      </div>
    ) as HTMLElement
    const [a, b] = adoptedRules()
    const attrA = scopeAttrIn(a!)
    const attrB = scopeAttrIn(b!)
    expect(attrA).not.toBe(attrB)
    expect(el.hasAttribute(attrA)).toBe(true)
    expect(el.hasAttribute(attrB)).toBe(true)
  })

  it("rewrites & and pierces :deep / :global", () => {
    const el = (
      <div>
        <Style>{`
          & .sub { color: blue }
          :deep(input) { border: 0 }
          :global(.legacy) { color: gray }
        `}</Style>
      </div>
    ) as HTMLElement
    const [amp, deep, global] = adoptedRules()
    expect(amp).toMatch(/^\[data-kiko-v\d+\] \.sub \{ color: blue; \}$/)
    expect(deep).toBe("input { border: 0px; }")
    expect(global).toBe(".legacy { color: gray; }")
    void el
  })

  it("recurses into @media but leaves @keyframes alone", () => {
    const el = (
      <div>
        <Style>{`
          .a { color: red }
          @media (max-width: 600px) {
            .b { color: blue }
          }
          @keyframes spin {
            from { transform: rotate(0deg) }
            to { transform: rotate(360deg) }
          }
        `}</Style>
      </div>
    ) as HTMLElement
    const [a, media, keyframes] = adoptedRules()
    expect(a).toMatch(/\[data-kiko-v\d+\] \.a/)
    expect(media).toMatch(/@media \(max-width: 600px\)/)
    expect(media).toMatch(/\[data-kiko-v\d+\] \.b/)
    expect(keyframes).toMatch(/@keyframes spin/)
    expect(keyframes).not.toMatch(/data-kiko/)
    void el
  })

  it("re-renders when the css is a signal, keeping the sheet", async () => {
    const css = createSignal(".a { color: red }")
    const el = (
      <div>
        <Style>{css}</Style>
      </div>
    ) as HTMLElement
    const sheet = Array.from(document.adoptedStyleSheets)[0]!
    expect(sheet.cssRules[0]!.cssText).toMatch(/\[data-kiko-v\d+\] \.a/)
    css.set(".b { color: blue }")
    await flush()
    expect(sheet.cssRules[0]!.cssText).toMatch(/\[data-kiko-v\d+\] \.b/)
    expect(document.adoptedStyleSheets.length).toBe(1)
    expect(el.hasAttribute(scopeAttrIn(sheet.cssRules[0]!.cssText))).toBe(true)
  })

  it("un-adopts the sheet when the tree is disposed", () => {
    const container = document.createElement("div")
    const dispose = render(
      <div>
        <Style>{`.a { color: red }`}</Style>
      </div>,
      container,
    )
    expect(document.adoptedStyleSheets.length).toBe(1)
    dispose()
    expect(document.adoptedStyleSheets.length).toBe(0)
  })

  it("re-adopts the sheet when Show remounts the subtree", async () => {
    const show = createSignal(true)
    const { value: el, warnings } = captureConsoleWarn(
      () =>
        (
          <div>
            <Show when={show}>
              <Style>{`.item { color: red }`}</Style>
            </Show>
            <p class="item">x</p>
          </div>
        ) as HTMLElement,
    )
    // The Show branch is a temporary fragment, not a fragment root: no warning.
    expect(warnings).toEqual([])
    const first = scopeAttrIn(adoptedRules()[0]!)
    expect(el.hasAttribute(first)).toBe(true)
    show.set(false)
    await flush()
    // 保留式分支:隐藏分支的 watcher/sheet 保持存活(换回后样式直接可用),
    // 不再在切换时 un-adopt
    expect(document.adoptedStyleSheets.length).toBe(1)
    show.set(true)
    await flush()
    expect(document.adoptedStyleSheets.length).toBe(1)
    // same anchor, same scope attr, same sheet — kept alive across toggles
    expect(scopeAttrIn(adoptedRules()[0]!)).toBe(first)
    expect(el.hasAttribute(first)).toBe(true)
  })

  it("keeps scoping content re-rendered by a keyed For", async () => {
    const items = createSignal([
      { id: 1, name: "a" },
      { id: 2, name: "b" },
    ])
    const el = (
      <div>
        <Style>{`.row { color: red }`}</Style>
        <For each={items} getKey={item => item.id}>
          {item => <p class="row">{item().name}</p>}
        </For>
      </div>
    ) as HTMLElement
    const attr = scopeAttrIn(adoptedRules()[0]!)
    expect(el.hasAttribute(attr)).toBe(true)
    items.set([
      { id: 1, name: "a" },
      { id: 3, name: "c" },
    ])
    await flush()
    expect(el.hasAttribute(attr)).toBe(true)
    expect(el.querySelectorAll(".row").length).toBe(2)
  })
})

describe("Style — fallback", () => {
  it("renders a <style> element when constructable sheets are unavailable", () => {
    const view = document.defaultView as unknown as { CSSStyleSheet?: unknown }
    const saved = view.CSSStyleSheet
    try {
      view.CSSStyleSheet = undefined
      const el = (
        <div>
          <Style>{`.a { color: red }`}</Style>
        </div>
      ) as HTMLElement
      const styleEl = el.querySelector("style")!
      expect(styleEl.textContent).toMatch(/\[data-kiko-v\d+\] \.a/)
      expect(el.hasAttribute(scopeAttrIn(styleEl.textContent!))).toBe(true)
      expect(document.adoptedStyleSheets.length).toBe(0)
    } finally {
      view.CSSStyleSheet = saved
    }
  })

  it("passes nonce to fallback <style> element", () => {
    const view = document.defaultView as unknown as { CSSStyleSheet?: unknown }
    const saved = view.CSSStyleSheet
    try {
      view.CSSStyleSheet = undefined
      const el = (
        <div>
          <Style nonce="client-nonce">{`.a { color: red }`}</Style>
        </div>
      ) as HTMLElement
      const styleEl = el.querySelector("style")!
      expect(styleEl.getAttribute("nonce")).toBe("client-nonce")
      expect(styleEl.textContent).toMatch(/\[data-kiko-v\d+\] \.a/)
    } finally {
      view.CSSStyleSheet = saved
    }
  })
})

describe("regression — intrinsic <style global>", () => {
  it("adopts global css unscoped", () => {
    const el = (
      <div>
        <style global>{`body { margin: 0 }`}</style>
      </div>
    ) as HTMLElement
    // intercepted — no <style> element in the DOM, only the adopted sheet
    expect(el.querySelector("style")).toBeNull()
    expect(adoptedRules()).toEqual(["body { margin: 0px; }"])
    expect(el.getAttributeNames()).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// rewriteScopedCss — pure selector/CSS-string parser behavior
// ---------------------------------------------------------------------------

const ATTR = "data-kiko-v42"

/** Scope every selector in `css` the way rewriteScopedCss does for a single rule. */
function scoped(selector: string): string {
  return `[${ATTR}] ${selector}, [${ATTR}]${selector}`
}

describe("rewriteScopedCss — selector lists and piercing", () => {
  it("scopes every selector in a comma list, including functional pseudos", () => {
    // Commas inside :is()/:not() must NOT split the selector list.
    expect(
      rewriteScopedCss(".a, .b > .c, :is(.d, .e), input:not([type='a,b']) { color: red }", ATTR),
    ).toBe(
      `${scoped(".a")}, ${scoped(".b > .c")}, ${scoped(":is(.d, .e)")}, ` +
        `${scoped("input:not([type='a,b'])")}{ color: red }`,
    )
  })

  it("keeps & anchored to the scope root itself", () => {
    expect(rewriteScopedCss("&:hover, & .x { color: red }", ATTR)).toBe(
      `[${ATTR}]:hover, [${ATTR}] .x{ color: red }`,
    )
  })

  it("pierces :deep()/:global() only for selectors that start with the pseudo", () => {
    expect(rewriteScopedCss(":deep(input) { border: 0 }", ATTR)).toBe("input{ border: 0 }")
    expect(rewriteScopedCss(":global(.legacy) { color: gray }", ATTR)).toBe(
      ".legacy{ color: gray }",
    )
    // :deep() nested inside a scoped selector only unwraps the inner part; the
    // outer selector is still scoped.
    expect(rewriteScopedCss(".wrap :deep(ul > li) { margin: 0 }", ATTR)).toBe(
      `${scoped(".wrap ul > li")}{ margin: 0 }`,
    )
    // Parenthesized content may contain parens/commas and is preserved.
    expect(rewriteScopedCss(":global(.a:is(.b, .c)) { color: red }", ATTR)).toBe(
      ".a:is(.b, .c){ color: red }",
    )
  })

  it("drops empty selectors from a list instead of emitting a broken rule", () => {
    expect(rewriteScopedCss(", .a, , .b , { color: red }", ATTR)).toBe(
      `${scoped(".a")}, ${scoped(".b")}{ color: red }`,
    )
    // A list with only empty selectors leaves an empty prelude (never matches,
    // but must not throw or scope to "all elements").
    expect(rewriteScopedCss("  ,  { color: red }", ATTR)).toBe("{ color: red }")
  })

  it("does not split a selector list on commas inside comments or quoted attributes", () => {
    expect(rewriteScopedCss('.a[data-x="a,b"], .c { color: red }', ATTR)).toBe(
      `${scoped('.a[data-x="a,b"]')}, ${scoped(".c")}{ color: red }`,
    )
    expect(rewriteScopedCss(".a /* x, y */, .b { color: red }", ATTR)).toBe(
      `${scoped(".a /* x, y */")}, ${scoped(".b")}{ color: red }`,
    )
    // Escaped quote inside an attribute value must not terminate the string.
    expect(rewriteScopedCss('.a[title="a\\"b,c"] { color: red }', ATTR)).toBe(
      `${scoped('.a[title="a\\"b,c"]')}{ color: red }`,
    )
  })
})

describe("rewriteScopedCss — quoted strings in rule bodies (regression)", () => {
  // Before the fix, findMatchingBrace treated a closing quote as still inside
  // the string, ran past the real closing brace to EOF, and returned the CSS
  // *unscoped* (a global CSS leak). Every rule after the quoted value was lost
  // from scoping too.
  it("still scopes a rule whose body contains a quoted string", () => {
    const css = `.a { font-family: "Inter", sans-serif }`
    const out = rewriteScopedCss(css, ATTR)
    expect(out).toBe(`[${ATTR}] .a, [${ATTR}].a{ font-family: "Inter", sans-serif }`)
  })

  it("scopes every subsequent rule after a quoted value", () => {
    const out = rewriteScopedCss(
      `.a::before { content: "→" } .b { color: red } .c { background: url("bg.png") }`,
      ATTR,
    )
    expect(out).toBe(
      `[${ATTR}] .a::before, [${ATTR}].a::before{ content: "→" }` +
        `[${ATTR}] .b, [${ATTR}].b{ color: red }` +
        `[${ATTR}] .c, [${ATTR}].c{ background: url("bg.png") }`,
    )
  })

  it("handles a brace inside a quoted value without ending the rule early", () => {
    // A literal `}` inside a string is content, not a block boundary.
    const out = rewriteScopedCss(`.a { content: "}" } .b { content: "{" } .c { color: red }`, ATTR)
    expect(out).toBe(
      `[${ATTR}] .a, [${ATTR}].a{ content: "}" }` +
        `[${ATTR}] .b, [${ATTR}].b{ content: "{" }` +
        `[${ATTR}] .c, [${ATTR}].c{ color: red }`,
    )
  })

  it("handles escaped quotes and single-quoted values", () => {
    expect(rewriteScopedCss(`.a { content: "\\"" } .b { color: red }`, ATTR)).toBe(
      `[${ATTR}] .a, [${ATTR}].a{ content: "\\"" }[${ATTR}] .b, [${ATTR}].b{ color: red }`,
    )
    expect(rewriteScopedCss(`.a { content: '}' } .b { color: red }`, ATTR)).toBe(
      `[${ATTR}] .a, [${ATTR}].a{ content: '}' }[${ATTR}] .b, [${ATTR}].b{ color: red }`,
    )
  })

  it("scopes quoted rules nested inside @media / @supports", () => {
    const out = rewriteScopedCss(
      `@media screen { .a { font-family: "Inter" } .b { content: "}" } }`,
      ATTR,
    )
    expect(out).toContain(`[${ATTR}] .a, [${ATTR}].a{ font-family: "Inter" }`)
    expect(out).toContain(`[${ATTR}] .b, [${ATTR}].b{ content: "}" }`)
    expect(out.startsWith("@media screen {")).toBe(true)
  })
})

describe("rewriteScopedCss — comments, at-rules, malformed input", () => {
  it("copies top-level comments verbatim and scopes the rule after them", () => {
    const out = rewriteScopedCss("/* a { } comment */ .a { color: red }", ATTR)
    expect(out).toBe(`/* a { } comment */[${ATTR}] .a, [${ATTR}].a{ color: red }`)
  })

  it("ignores braces inside comments when finding the rule end", () => {
    const out = rewriteScopedCss(".a { /* } not the end */ color: red } .b { color: blue }", ATTR)
    expect(out).toBe(
      `[${ATTR}] .a, [${ATTR}].a{ /* } not the end */ color: red }` +
        `[${ATTR}] .b, [${ATTR}].b{ color: blue }`,
    )
  })

  it("recurses into @media, @supports, @layer, @container and @document blocks", () => {
    const out = rewriteScopedCss(
      `@media screen { @supports (display: grid) { @layer base { @container (min-width: 1px) { .a { color: red } } } } }`,
      ATTR,
    )
    expect(out).toContain("@media screen {")
    expect(out).toContain("@supports (display: grid) {")
    expect(out).toContain("@layer base {")
    expect(out).toContain("@container (min-width: 1px) {")
    expect(out).toContain(`[${ATTR}] .a, [${ATTR}].a{ color: red }`)
  })

  it("leaves non-selector at-rule blocks untouched", () => {
    for (const rule of [
      "@keyframes spin { from { color: red } to { color: blue } }",
      '@font-face { font-family: "X"; src: url(x) }',
      "@page { margin: 1cm }",
      '@property --x { syntax: "<color>"; inherits: false }',
    ]) {
      expect(rewriteScopedCss(`${rule} .a { color: red }`, ATTR)).toBe(
        `${rule}[${ATTR}] .a, [${ATTR}].a{ color: red }`,
      )
    }
  })

  it("passes statement at-rules through and scopes following rules", () => {
    expect(
      rewriteScopedCss(
        '@import url("x.css"); @layer base; @charset "utf-8"; .a { color: red }',
        ATTR,
      ),
    ).toBe(
      `@import url("x.css"); @layer base; @charset "utf-8";` +
        `[${ATTR}] .a, [${ATTR}].a{ color: red }`,
    )
  })

  it("leaves @keyframes nested inside @media untouched", () => {
    const out = rewriteScopedCss(
      "@media screen { @keyframes k { from { transform: none } } .a { color: red } }",
      ATTR,
    )
    expect(out).toContain("@keyframes k { from { transform: none } }")
    expect(out).toContain(`[${ATTR}] .a, [${ATTR}].a{ color: red }`)
  })

  it("does not throw or hang on malformed / truncated CSS", () => {
    const malformed = [
      ".a { color: red", // unclosed block
      ".a { color: red } }", // stray closing brace
      "@media screen { .a { color: red }", // unclosed at-rule
      ":deep(.a { color: red }", // unbalanced pierce
      ".a { content: 'x }", // unterminated string
      '.a { content: "x } .b { color: red }', // unbalanced quote
      "/* unterminated comment", // unterminated comment
      "/* { */ .a { color: red }", // brace in leading comment
      "{ color: red }", // no selector
      "; ; ;", // stray semicolons
      "", // empty
    ]
    for (const css of malformed) {
      // No throw, and the output stays a string (parser terminates).
      const out = rewriteScopedCss(css, ATTR)
      expect(typeof out).toBe("string")
    }
    // A truncated block is copied verbatim rather than silently rewritten to
    // a broken selector.
    expect(rewriteScopedCss(".a { color: red", ATTR)).toBe(".a { color: red")
    expect(rewriteScopedCss("@media screen { .a { color: red }", ATTR)).toBe(
      "@media screen { .a { color: red }",
    )
    // A stray `}` after a complete rule is passed through; the complete rule
    // before it is still scoped.
    expect(rewriteScopedCss(".a { color: red } }", ATTR)).toBe(
      `[${ATTR}] .a, [${ATTR}].a{ color: red } }`,
    )
  })

  it("malformed CSS fed through <Style> is applied without throwing and keeps other rules scoped", () => {
    // A user paste error (missing brace) must not make the whole sheet throw or
    // leave a valid rule before it unscoped.
    const el = (
      <div>
        <Style>{`.ok { color: red } .broken { color: blue`}</Style>
      </div>
    ) as HTMLElement
    const [rule] = adoptedRules()
    expect(rule).toMatch(/\[data-kiko-v\d+\] \.ok/)
    expect(el.hasAttribute(scopeAttrIn(rule!))).toBe(true)
  })

  it("applies a quoted-value rule scoped in the real Style component (regression)", () => {
    // Regression at the integration level: a quoted value must not leave the
    // rule (or the sheet) unscoped. CSSOM re-serializes font-family without
    // quotes, so assert the value survives and the selector is scoped.
    const el = (
      <div>
        <Style>{`.card { font-family: "Inter", sans-serif; content: "→" }`}</Style>
        <p class="card">x</p>
      </div>
    ) as HTMLElement
    const [rule] = adoptedRules()
    expect(rule).toMatch(
      /\[data-kiko-v\d+\] \.card, \[data-kiko-v\d+\]\.card \{ font-family: Inter, sans-serif/,
    )
    expect(rule).toContain('content: "→"')
    expect(el.hasAttribute(scopeAttrIn(rule!))).toBe(true)
  })
})

describe("scope attribute allocation", () => {
  it("createScopeAttr returns unique, incrementing data-kiko-vN names", () => {
    const first = Number(createScopeAttr().slice("data-kiko-v".length))
    const second = Number(createScopeAttr().slice("data-kiko-v".length))
    expect(second).toBe(first + 1)
  })
})
