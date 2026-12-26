import { describe, it, expect } from "bun:test"
import { readFileSync } from "node:fs"

interface Pkg {
  exports?: Record<string, unknown>
  files?: string[]
  type?: string
  version?: string
}

function pkg(name: string): Pkg {
  return JSON.parse(
    readFileSync(new URL(`../../${name}/package.json`, import.meta.url), "utf8"),
  ) as Pkg
}

const PACKAGES = ["signal", "dom", "router", "hmr"]

describe("package exports condition maps", () => {
  it("declares import/default/types conditions and ./package.json for every package", () => {
    for (const name of PACKAGES) {
      const exports = pkg(name).exports ?? {}
      expect(exports["./package.json"]).toBe("./package.json")
      for (const [key, value] of Object.entries(exports)) {
        if (key === "./package.json") continue
        expect(typeof value).toBe("object")
        const conditions = value as Record<string, string>
        expect(conditions.types, `${name} ${key} types`).toMatch(/\.d\.ts$/)
        expect(conditions.import, `${name} ${key} import`).toMatch(/\.js$/)
        expect(conditions.default, `${name} ${key} default`).toMatch(/\.js$/)
      }
    }
  })
})

describe("declaration extension rewrite", () => {
  it("adds .js to extensionless relative specifiers in emitted .d.ts", async () => {
    const { mkdtemp, rm, writeFile, readFile } = await import("node:fs/promises")
    const { tmpdir } = await import("node:os")
    const { join } = await import("node:path")
    const { rewriteDeclarationExtensions } = await import("../../../scripts/build-lib")
    const dir = await mkdtemp(join(tmpdir(), "kiko-dts-"))
    try {
      await writeFile(join(dir, "index.d.ts"), 'export { x } from "./signal";\nimport "./side\n')
      await writeFile(join(dir, "signal.d.ts"), 'export { y } from "./nested/mod.js";\n')
      await rewriteDeclarationExtensions(dir)
      expect(await readFile(join(dir, "index.d.ts"), "utf8")).toBe(
        'export { x } from "./signal.js";\nimport "./side\n',
      )
      expect(await readFile(join(dir, "signal.d.ts"), "utf8")).toBe(
        'export { y } from "./nested/mod.js";\n',
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
