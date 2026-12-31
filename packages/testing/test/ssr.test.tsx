/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, afterAll } from "bun:test"
import { For, Show, createSignal } from "@kikojs/dom"
import { cleanupTestDOM, installTestDOM, mount, normalizeMarkers, renderHTML } from "../src/index"

installTestDOM()

afterAll(() => {
  cleanupTestDOM()
})

describe("renderHTML", () => {
  it("renders a page with signal state and preserves markers by default", async () => {
    const page = await renderHTML(() => {
      const count = createSignal(2)
      return (
        <div>
          <p>count: {count}</p>
          <span data-n="1">x</span>
        </div>
      )
    })
    expect(page.html).toBe('<div><p>count: <!---->2</p><span data-n="1">x</span></div>')
    expect(page.html).toContain("<!---->")
    expect(page.stateScript).toContain('<script id="kiko-state"')
    expect(page.stateScript).toContain('"s":[2]')
  })

  it("normalizes kiko markers when requested without touching user comments", async () => {
    const page = await renderHTML(() => {
      const on = createSignal(true)
      const items = createSignal(["a", "b"])
      return (
        <div>
          <Show when={on} fallback="off">
            <b>on</b>
          </Show>
          <ul>
            <For each={items}>{item => <li>{item}</li>}</For>
          </ul>
        </div>
      )
    })
    expect(page.html).toContain("<!--show-->")
    expect(page.html).toContain("<!--for-->")
    const normalized = normalizeMarkers(page.html)
    expect(normalized).not.toContain("<!--")
    expect(normalized).toBe("<div><b>on</b><ul><li>a</li><li>b</li></ul></div>")
    expect(normalizeMarkers("<div><!-- keep --><!--show--></div>")).toBe("<div><!-- keep --></div>")
    const markers =
      "<!--show-->a<!--for-->b<!---->c<!--error-boundary-->d<!--suspend-->e<!--/suspend-->f" +
      "<!--suspend-fallback:1-->g<!--/suspend-fallback-->h<!--nossr-->i<!--portal-->j" +
      "<!--kiko-scope:v1-->k<!--kiko-style-->l"
    expect(normalizeMarkers(markers)).toBe("abcdefghijkl")
    expect(normalizeMarkers("<!-- show -->")).toBe("<!-- show -->")
    const opt = await renderHTML(() => <p>plain</p>, { normalizeMarkers: true })
    expect(opt.html).toBe("<p>plain</p>")
  })

  it("supports fragment mode without a state script", async () => {
    const result = await renderHTML(() => <p>frag</p>, { mode: "fragment" })
    expect(result).toEqual({ html: "<p>frag</p>", stateScript: "" })
  })

  it("restores the SSR runtime so client mount still produces real DOM afterwards", async () => {
    await renderHTML(() => <p>server</p>)
    const handle = mount(<p>client</p>)
    try {
      const p = handle.query("p")
      expect(p).not.toBeNull()
      expect(p?.nodeType).toBe(Node.ELEMENT_NODE)
      expect(p?.textContent).toBe("client")
      expect(handle.html()).toBe("<p>client</p>")
    } finally {
      handle.dispose()
    }
  })

  it("rejects an eagerly built DOM node with a helpful error", async () => {
    const handle = mount(<span>eager</span>)
    const node = handle.query("span")!
    try {
      await expect(renderHTML(node as never)).rejects.toThrow(/DOM node/)
    } finally {
      handle.dispose()
    }
  })
})
