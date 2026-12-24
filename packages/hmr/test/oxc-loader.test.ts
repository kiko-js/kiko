import { describe, it, expect } from "bun:test"
import { createParseSyncLoader, loadParseSync } from "../src/oxc-loader"

describe("oxc-parser lazy loader", () => {
  it("loads only on first use and caches the result", () => {
    let loads = 0
    const parseSync = (() => ({ errors: [], program: {} })) as never
    const load = createParseSyncLoader(() => {
      loads++
      return { parseSync }
    })
    expect(loads).toBe(0)
    const first = load()
    const second = load()
    expect(loads).toBe(1)
    expect(first).toBe(second)
    expect(first).toBe(parseSync)
  })

  it("explains how to install oxc-parser when it is missing", () => {
    let attempts = 0
    const load = createParseSyncLoader(() => {
      attempts++
      throw new Error("Cannot find module 'oxc-parser'")
    })
    expect(() => load()).toThrow(/optional peer dependency `oxc-parser`/)
    expect(() => load()).toThrow(/bun add -d oxc-parser/)
    // 未缓存失败结果：装上依赖前每次调用都会重试并给出同样提示。
    expect(() => load()).toThrow()
    expect(attempts).toBe(3)
    try {
      load()
    } catch (error) {
      expect((error as Error).cause).toBeInstanceOf(Error)
    }
  })

  it("rejects a module that does not expose parseSync", () => {
    const load = createParseSyncLoader(() => ({}))
    expect(() => load()).toThrow(/does not expose parseSync/)
  })

  it("loads the real parser through the default loader", () => {
    const parseSync = loadParseSync()
    const parsed = parseSync("src/app.tsx", "export const App = () => <p />\n")
    expect(parsed.errors).toEqual([])
    expect(parsed.program).toBeTruthy()
  })

  it("keeps the root entry free of oxc-parser and node:module", async () => {
    const result = await Bun.build({
      entrypoints: [new URL("../src/index.ts", import.meta.url).pathname],
      target: "browser",
      minify: true,
      metafile: true,
    })
    expect(result.success).toBe(true)
    const code = await result.outputs[0]!.text()
    expect(code).not.toContain("oxc-parser")
    expect(code).not.toContain("createRequire")
    expect(code).not.toContain("node:module")
    const inputs = Object.keys(result.metafile?.inputs ?? {})
    expect(inputs.some(path => path.includes("oxc"))).toBe(false)
  })
})
