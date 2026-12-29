/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll, afterAll } from "bun:test"
import { jsx, Style } from "../src/jsx-runtime"
import { renderToFragment, ssrRuntime, toRawText } from "../src/ssr"
import { setSSRRuntime } from "../src/ssr-mode"
import { createSignal } from "../src/signal"

beforeAll(async () => {
  await import("./setup")
  setSSRRuntime(ssrRuntime)
})

afterAll(() => {
  setSSRRuntime(null)
})

describe("SSR props — style/dataset/checked", () => {
  it("serializes style object keys as CSS property names (camelCase, vendor, --custom)", async () => {
    const html = await renderToFragment(() =>
      jsx("div", {
        style: {
          fontSize: "12px",
          WebkitTransform: "scale(1)",
          msTransform: "none",
          "--accent": "red",
          color: "blue",
        },
      }),
    )
    expect(html).toBe(
      `<div style="font-size: 12px; -webkit-transform: scale(1); -ms-transform: none; --accent: red; color: blue"></div>`,
    )
  })

  it("skips nullish/false style values and keeps string styles verbatim", async () => {
    expect(
      await renderToFragment(() =>
        jsx("div", { style: { color: null, background: false, margin: "0" } }),
      ),
    ).toBe(`<div style="margin: 0"></div>`)
    expect(await renderToFragment(() => jsx("div", { style: "color: blue" }))).toBe(
      `<div style="color: blue"></div>`,
    )
  })

  it("serializes dataset objects to data-* attributes", async () => {
    const html = await renderToFragment(() =>
      jsx("div", {
        dataset: { userId: 42, isActive: true, off: false, nil: null, "data-x": "y" },
      }),
    )
    expect(html).toBe(`<div data-user-id="42" data-is-active="true" data-x="y"></div>`)
  })

  it("serializes checked/selected with boolean truthiness as bare attrs", async () => {
    expect(await renderToFragment(() => jsx("input", { checked: true }))).toBe(`<input checked>`)
    expect(await renderToFragment(() => jsx("input", { checked: false }))).toBe(`<input>`)
    expect(await renderToFragment(() => jsx("input", { checked: 0 }))).toBe(`<input>`)
    expect(await renderToFragment(() => jsx("input", { checked: "yes" }))).toBe(`<input checked>`)
    expect(await renderToFragment(() => jsx("option", { selected: true }))).toBe(
      `<option selected></option>`,
    )
    expect(await renderToFragment(() => jsx("option", { selected: false }))).toBe(
      `<option></option>`,
    )
  })

  it("resolves signal-valued style/dataset/checked props", async () => {
    const style = createSignal<Record<string, string>>({ fontSize: "12px" })
    const dataset = createSignal<Record<string, string>>({ userId: "7" })
    const checked = createSignal(true)
    const html = await renderToFragment(() => jsx("input", { style, dataset, checked }))
    expect(html).toBe(`<input style="font-size: 12px" data-user-id="7" checked>`)
  })

  it("matches client attribute/property semantics for style, dataset and checked", async () => {
    setSSRRuntime(null)
    let client: HTMLInputElement
    let server: HTMLInputElement
    try {
      client = jsx("input", {
        style: { fontSize: "12px", color: "red", background: null },
        dataset: { userId: 42, off: false },
        checked: true,
      }) as HTMLInputElement
    } finally {
      setSSRRuntime(ssrRuntime)
    }
    const html = await renderToFragment(() =>
      jsx("input", {
        style: { fontSize: "12px", color: "red", background: null },
        dataset: { userId: 42, off: false },
        checked: true,
      }),
    )
    const host = document.createElement("div")
    host.innerHTML = html
    server = host.querySelector("input") as HTMLInputElement

    expect(client.style.fontSize).toBe("12px")
    expect(server.style.fontSize).toBe("12px")
    expect(client.style.color).toBe("red")
    expect(server.style.color).toBe("red")
    expect(client.style.background).toBe("")
    expect(server.style.background).toBe("")
    expect(client.dataset.userId).toBe("42")
    expect(server.dataset.userId).toBe("42")
    expect(client.hasAttribute("data-off")).toBe(false)
    expect(server.hasAttribute("data-off")).toBe(false)
    expect(client.checked).toBe(true)
    expect(server.checked).toBe(true)
    expect(client.hasAttribute("checked")).toBe(true)
    expect(server.hasAttribute("checked")).toBe(true)
  })
})

describe("SSR raw-text and Style value slots reject plain functions", () => {
  it("toRawText throws a TypeError for plain function values", () => {
    expect(() => toRawText(() => "x")).toThrow(TypeError)
    expect(() => toRawText(["ok", () => "x"])).toThrow(/plain function/)
  })

  it("raw-text element children reject a plain function instead of stringifying it", async () => {
    await expect(
      renderToFragment(() => jsx("script", { children: () => "alert(1)" })),
    ).rejects.toThrow(/plain function/)
  })

  it("Style children reject a plain function (extractCssText)", async () => {
    await expect(
      renderToFragment(() => Style({ global: true, children: () => ".x{color:red}" })),
    ).rejects.toThrow(/plain function/)
  })
})
