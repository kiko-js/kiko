import { describe, it, expect, beforeAll, afterAll } from "bun:test"
import { cleanupTestDOM, isTestDOMInstalled } from "../src/index"

beforeAll(async () => {
  await import("../src/setup")
})

afterAll(() => {
  cleanupTestDOM()
})

describe("setup preload entry", () => {
  it("installs the test DOM on import", () => {
    expect(isTestDOMInstalled()).toBe(true)
    expect(typeof document).toBe("object")
    expect(document.body).toBeTruthy()
    const el = document.createElement("p")
    el.textContent = "preloaded"
    document.body.appendChild(el)
    expect(document.querySelector("p")?.textContent).toBe("preloaded")
    el.remove()
  })
})
