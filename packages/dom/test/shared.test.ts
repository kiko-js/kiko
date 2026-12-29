import { describe, it, expect } from "bun:test"
import {
  cssPropertyName,
  datasetAttrName,
  datasetObjectEntries,
  extractCssText,
  isTruthy,
  styleObjectEntries,
  unwrap,
} from "../src/shared"
import { createSignal } from "../src/signal"
import { createReactiveAccessor } from "../src/reactive"
import { createStore } from "../../signal/src/store"

describe("isTruthy", () => {
  it("uses JS truthiness (false, nullish, empty string, 0, -0, 0n, NaN are falsy)", () => {
    for (const value of [false, null, undefined, "", 0, -0, 0n, NaN]) {
      expect(isTruthy(value), String(value)).toBe(false)
    }
    for (const value of [true, 1, -1, "x", "0", 1n, Infinity, [], {}]) {
      expect(isTruthy(value), String(value)).toBe(true)
    }
  })
})

describe("unwrap", () => {
  it("passes plain values through", () => {
    expect(unwrap("plain")).toBe("plain")
    expect(unwrap(0)).toBe(0)
    expect(unwrap(null)).toBeNull()
  })

  it("reads real signals, reactive accessors and store nodes", () => {
    const sig = createSignal(1)
    expect(unwrap(sig)).toBe(1)
    const accessor = createReactiveAccessor(() => sig.get(), sig)
    expect(unwrap(accessor)).toBe(1)
    const store = createStore({ name: "Alice" })
    expect(unwrap(store.name)).toBe("Alice")
  })
})

describe("style/dataset key normalization", () => {
  it("maps style keys to CSS property names", () => {
    expect(cssPropertyName("fontSize")).toBe("font-size")
    expect(cssPropertyName("WebkitTransform")).toBe("-webkit-transform")
    expect(cssPropertyName("msTransform")).toBe("-ms-transform")
    expect(cssPropertyName("MozTransition")).toBe("-moz-transition")
    expect(cssPropertyName("--custom-prop")).toBe("--custom-prop")
    expect(cssPropertyName("color")).toBe("color")
  })

  it("maps dataset keys to data-* attribute names", () => {
    expect(datasetAttrName("userId")).toBe("data-user-id")
    expect(datasetAttrName("UserId")).toBe("data-user-id")
    expect(datasetAttrName("foo")).toBe("data-foo")
    expect(datasetAttrName("data-x")).toBe("data-x")
  })

  it("normalizes style objects, skipping nullish/false values", () => {
    expect(
      styleObjectEntries({
        fontSize: "12px",
        WebkitTransform: "scale(1)",
        msTransform: "none",
        "--x": "1",
        color: null,
        background: false,
        margin: undefined,
      }),
    ).toEqual([
      ["font-size", "12px"],
      ["-webkit-transform", "scale(1)"],
      ["-ms-transform", "none"],
      ["--x", "1"],
    ])
  })

  it("normalizes dataset objects, skipping nullish/false values", () => {
    expect(
      datasetObjectEntries({
        userId: 42,
        isActive: true,
        off: false,
        nil: null,
        missing: undefined,
        "data-x": "y",
      }),
    ).toEqual([
      ["data-user-id", "42"],
      ["data-is-active", "true"],
      ["data-x", "y"],
    ])
  })
})

describe("extractCssText", () => {
  it("flattens arrays/signals and skips nullish/boolean entries", () => {
    const color = createSignal("red")
    expect(extractCssText(["a{", [color, null, false, true], "}"])).toBe("a{\nred\n}")
  })

  it("rejects plain function children instead of stringifying them", () => {
    expect(() => extractCssText(() => "x")).toThrow(TypeError)
    expect(() => extractCssText(["a{color:red}", () => "x"])).toThrow(/plain function/)
  })
})
