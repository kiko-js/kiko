import { describe, it, expect } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join } from "node:path"

interface Pkg {
  name?: string
  exports?: Record<string, unknown>
  files?: string[]
  type?: string
  version?: string
  sideEffects?: boolean | string[]
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

const PACKAGES = ["signal", "dom", "router", "hmr"]
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url))

function pkgPath(name: string): string {
  return join(REPO_ROOT, "packages", name, "package.json")
}

function pkg(name: string): Pkg {
  return JSON.parse(readFileSync(pkgPath(name), "utf8")) as Pkg
}

function conditionsOf(value: unknown): Record<string, string> {
  return value as Record<string, string>
}

describe("package exports condition maps", () => {
  it("declares import/default/types conditions and ./package.json for every package", () => {
    for (const name of PACKAGES) {
      const exports = pkg(name).exports ?? {}
      expect(exports["./package.json"]).toBe("./package.json")
      for (const [key, value] of Object.entries(exports)) {
        if (key === "./package.json") continue
        expect(typeof value, `${name} ${key}`).toBe("object")
        const conditions = conditionsOf(value)
        expect(conditions.types, `${name} ${key} types`).toMatch(/\.d\.ts$/)
        expect(conditions.import, `${name} ${key} import`).toMatch(/\.js$/)
        expect(conditions.default, `${name} ${key} default`).toMatch(/\.js$/)
      }
    }
  })

  it("points every condition at the same dist file per export (no types/runtime drift)", () => {
    for (const name of PACKAGES) {
      const exports = pkg(name).exports ?? {}
      for (const [key, value] of Object.entries(exports)) {
        if (key === "./package.json") continue
        const conditions = conditionsOf(value)
        const base = (p: string) =>
          p
            .replace(/^\.\/dist\//, "")
            .replace(/\.d\.ts$/, "")
            .replace(/\.js$/, "")
        expect(base(conditions.import!), `${name} ${key} default`).toBe(base(conditions.default!))
        // Declaration file name mirrors the emitted JS module name.
        expect(base(conditions.types!), `${name} ${key} types`).toBe(base(conditions.import!))
        expect(conditions.import!.startsWith("./dist/"), `${name} ${key} dist`).toBe(true)
      }
    }
  })

  it("maps every export subpath to a source entry that the package build emits", () => {
    // The exports map is the consumer contract: a subpath pointing at a dist
    // file whose source entry isn't built would 404 on publish. Derive the
    // source module from the export subpath and verify it exists; aliases
    // (jsx-dev-runtime -> jsx-runtime) are allowed explicitly.
    const ALIASES: Record<string, string> = { "jsx-dev-runtime": "jsx-runtime" }
    for (const name of PACKAGES) {
      const exports = pkg(name).exports ?? {}
      for (const key of Object.keys(exports)) {
        if (key === "./package.json") continue
        // `.` is the package root (src/index.ts); subpaths strip the `./`.
        const subpath = key === "." ? "index" : key.replace(/^\.\//, "")
        const sourceName = ALIASES[subpath] ?? subpath
        const base = join(REPO_ROOT, "packages", name, "src", sourceName)
        // Entries are either `src/<name>.ts` or directory entries `src/<name>/index.ts`.
        expect(
          existsSync(`${base}.ts`) || existsSync(join(base, "index.ts")),
          `${name} exports ${key} -> ${base}.ts | ${base}/index.ts`,
        ).toBe(true)
      }
    }
  })
})

describe("package metadata invariants", () => {
  it("ships dist/ and declares ESM for every package", () => {
    for (const name of PACKAGES) {
      const manifest = pkg(name)
      expect(manifest.files, `${name} files`).toContain("dist")
      expect(manifest.type, `${name} type`).toBe("module")
    }
  })

  it("marks the DOM server entry side-effectful so SSR runtime registration survives tree-shaking", () => {
    // `@kikojs/dom/server` calls setSSRRuntime() at module scope: if a bundler
    // tree-shakes that module (sideEffects: false), components would silently
    // fall back to the DOM branch on the server.
    const dom = pkg("dom")
    expect(Array.isArray(dom.sideEffects)).toBe(true)
    expect(dom.sideEffects).toContain("./dist/server.js")
    // The other packages' entries are pure modules (no import-time side effects).
    for (const name of ["signal", "router", "hmr"]) {
      expect(pkg(name).sideEffects, `${name} sideEffects`).toBe(false)
    }
  })

  it("uses plain semver ranges in runtime dependency fields (no workspace: leak)", () => {
    // npm ships package.json verbatim; `workspace:` ranges make the published
    // package uninstallable. scripts/check-publish.ts enforces this at publish
    // time; enforce it in CI too.
    for (const name of PACKAGES) {
      const manifest = pkg(name)
      for (const field of ["dependencies", "peerDependencies", "optionalDependencies"] as const) {
        for (const [dep, range] of Object.entries(manifest[field] ?? {})) {
          expect(range.includes("workspace:"), `${name} ${field}.${dep}`).toBe(false)
          expect(range.length, `${name} ${field}.${dep}`).toBeGreaterThan(0)
        }
      }
    }
  })

  it("declares a valid package name and matches the package directory", () => {
    for (const name of PACKAGES) {
      const manifest = pkg(name)
      expect(manifest.name).toBe(`@kikojs/${name}`)
      expect(manifest.version).toMatch(/^\d+\.\d+\.\d+/)
    }
  })
})

describe("declaration extension rewrite", () => {
  it("adds .js to extensionless relative specifiers in emitted .d.ts", async () => {
    const { mkdtemp, rm, writeFile, readFile } = await import("node:fs/promises")
    const { tmpdir } = await import("node:os")
    const { join: pathJoin } = await import("node:path")
    const { rewriteDeclarationExtensions } = await import("../../../scripts/build-lib")
    const dir = await mkdtemp(pathJoin(tmpdir(), "kiko-dts-"))
    try {
      await writeFile(
        pathJoin(dir, "index.d.ts"),
        'export { x } from "./signal";\nimport "./side\n',
      )
      await writeFile(pathJoin(dir, "signal.d.ts"), 'export { y } from "./nested/mod.js";\n')
      await rewriteDeclarationExtensions(dir)
      expect(await readFile(pathJoin(dir, "index.d.ts"), "utf8")).toBe(
        'export { x } from "./signal.js";\nimport "./side\n',
      )
      expect(await readFile(pathJoin(dir, "signal.d.ts"), "utf8")).toBe(
        'export { y } from "./nested/mod.js";\n',
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("rewrites directories, dynamic imports, single quotes and .d.mts; leaves bare specifiers and existing extensions", async () => {
    const { mkdtemp, rm, mkdir, writeFile, readFile } = await import("node:fs/promises")
    const { tmpdir } = await import("node:os")
    const { join: pathJoin } = await import("node:path")
    const { rewriteDeclarationExtensions } = await import("../../../scripts/build-lib")
    const dir = await mkdtemp(pathJoin(tmpdir(), "kiko-dts-"))
    try {
      await mkdir(pathJoin(dir, "nested"), { recursive: true })
      await writeFile(
        pathJoin(dir, "index.d.ts"),
        [
          'export { x } from "./signal";',
          "export { y } from './nested/mod';",
          'export * from "./dir/";',
          'export type { T } from "./types.d.ts";',
          'export * from "./data.json";',
          'import type { A } from "./a.mjs";',
          'import { B } from "./b.cjs";',
          'import { C } from "pkg/sub";',
          'export { D } from "../up";',
          'export { E } from "./already.js";',
          'type Lazy = import("./lazy").Thing;',
          'export { F } from "./foo";',
        ].join("\n"),
      )
      await writeFile(pathJoin(dir, "nested", "mod.d.ts"), 'export { z } from "./deep";\n')
      await writeFile(pathJoin(dir, "extra.d.mts"), 'export { m } from "./mod";\n')
      await rewriteDeclarationExtensions(dir)
      expect(await readFile(pathJoin(dir, "index.d.ts"), "utf8")).toBe(
        [
          'export { x } from "./signal.js";',
          "export { y } from './nested/mod.js';",
          'export * from "./dir/index.js";',
          'export type { T } from "./types.d.ts";',
          'export * from "./data.json";',
          'import type { A } from "./a.mjs";',
          'import { B } from "./b.cjs";',
          'import { C } from "pkg/sub";',
          'export { D } from "../up.js";',
          'export { E } from "./already.js";',
          'type Lazy = import("./lazy.js").Thing;',
          'export { F } from "./foo.js";',
        ].join("\n"),
      )
      // Nested declarations are rewritten too.
      expect(await readFile(pathJoin(dir, "nested", "mod.d.ts"), "utf8")).toBe(
        'export { z } from "./deep.js";\n',
      )
      // `.d.mts` files are handled as well.
      expect(await readFile(pathJoin(dir, "extra.d.mts"), "utf8")).toBe(
        'export { m } from "./mod.js";\n',
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
