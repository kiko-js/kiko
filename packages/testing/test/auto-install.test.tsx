/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, afterAll } from "bun:test"
import { createSignal } from "@kikojs/dom"
import { cleanupTestDOM, hydrateStrict, mount, renderHTML, tick } from "../src/index"

afterAll(() => {
  cleanupTestDOM()
})

describe("automatic test DOM installation", () => {
  it("installs DOM when the package entry is imported", () => {
    expect(typeof document).toBe("object")
    expect(typeof window).toBe("object")
    expect(document.body).toBeTruthy()
  })

  it("mount installs DOM on first use when JSX is evaluated lazily in a thunk", async () => {
    cleanupTestDOM()
    const handle = mount(() => {
      const label = createSignal("auto")
      return <b>{label}</b>
    })
    try {
      expect(typeof document).toBe("object")
      expect(handle.query("b")?.nodeType).toBe(Node.ELEMENT_NODE)
      expect(handle.text()).toBe("auto")
      await tick()
    } finally {
      handle.dispose()
    }
  })

  it("hydrateStrict installs DOM on first use", async () => {
    cleanupTestDOM()
    const page = await renderHTML(() => <div>auto</div>)
    const result = await hydrateStrict(page.html, () => <div>auto</div>)
    try {
      expect(result.mismatches).toEqual([])
      expect(result.query("div")?.textContent).toBe("auto")
    } finally {
      result.dispose()
    }
  })
})
