import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { buildPackage, rewriteDeclarationExtensions } from "./build-lib"
import { makeTempDir, removeTempDir, runProcess, withCwd } from "./test-helpers"

const REPO_ROOT = resolve(import.meta.dirname, "..")
const TSC_BIN = resolve(REPO_ROOT, "node_modules/typescript/bin/tsc")
const BUILD_LIB_URL = new URL("./build-lib.ts", import.meta.url).href

/** A minimal package + build config matching the repo's per-package build setup. */
async function createFixturePackage(root: string): Promise<string> {
  const pkg = join(root, "pkg")
  await mkdir(join(pkg, "src/dir"), { recursive: true })
  await writeFile(
    join(pkg, "package.json"),
    JSON.stringify({ name: "fixture-pkg", version: "1.0.0", type: "module" }),
  )
  await writeFile(
    join(pkg, "tsconfig.build.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ESNext",
        module: "Preserve",
        moduleResolution: "bundler",
        strict: true,
        noEmit: false,
        emitDeclarationOnly: true,
        declaration: true,
        rootDir: "src",
        outDir: "dist",
        skipLibCheck: true,
      },
      include: ["src"],
    }),
  )
  // `process` is a global in Bun/Node; declare it so tsc's `strict` check passes
  // without pulling @types/node into the temp package.
  await writeFile(
    join(pkg, "src/env.d.ts"),
    "declare const process: { env: Record<string, string | undefined> }\n",
  )
  await writeFile(
    join(pkg, "src/side.ts"),
    "declare global {\n  interface Window {\n    __side?: number\n  }\n}\nexport {}\n",
  )
  await writeFile(join(pkg, "src/dir/index.ts"), 'export const dirValue = "from-dir"\n')
  await writeFile(
    join(pkg, "src/util.ts"),
    [
      "export interface Shape {",
      "  value: number",
      "}",
      "export const shared: Shape = { value: 0 }",
      "export function bump(): number {",
      "  shared.value += 1",
      "  return shared.value",
      "}",
      "",
    ].join("\n"),
  )
  await writeFile(
    join(pkg, "src/index.ts"),
    [
      'import "./side"',
      'import { shared, bump } from "./util"',
      'import type { Shape } from "./util"',
      'import { dirValue } from "./dir"',
      "export type { Shape }",
      'export type DynamicShape = import("./util").Shape',
      "export { shared, bump, dirValue }",
      "export const env = process.env.NODE_ENV",
      'export const isDev = process.env.NODE_ENV !== "production"',
      "",
    ].join("\n"),
  )
  await writeFile(
    join(pkg, "src/other.ts"),
    [
      'import { bump } from "./util"',
      "export function other(): number {",
      "  return bump()",
      "}",
      "",
    ].join("\n"),
  )
  return pkg
}

/** Write a `build.ts` that calls `buildPackage` with the given options. */
async function writeBuildScript(pkg: string, options: Record<string, unknown>): Promise<void> {
  await writeFile(
    join(pkg, "build.ts"),
    `import { buildPackage } from ${JSON.stringify(BUILD_LIB_URL)}\n` +
      `await buildPackage(${JSON.stringify(options)})\n`,
  )
}

describe("rewriteDeclarationExtensions", () => {
  let dir: string

  beforeAll(async () => {
    dir = await makeTempDir("dts")
  })

  afterAll(async () => {
    await removeTempDir(dir)
  })

  it("adds .js to extensionless relative imports and exports, including import()", async () => {
    const out = join(dir, "basic")
    await mkdir(out, { recursive: true })
    await writeFile(
      join(out, "index.d.ts"),
      [
        'export { x } from "./signal";',
        'import type { T } from "./types";',
        'export type Dynamic = import("./lazy").Thing;',
        'export * from "../shared";',
        "",
      ].join("\n"),
    )
    await rewriteDeclarationExtensions(out)
    expect(await readFile(join(out, "index.d.ts"), "utf8")).toBe(
      [
        'export { x } from "./signal.js";',
        'import type { T } from "./types.js";',
        'export type Dynamic = import("./lazy.js").Thing;',
        'export * from "../shared.js";',
        "",
      ].join("\n"),
    )
  })

  it("rewrites side-effect imports (regression: TS2834 for bare relative imports)", async () => {
    const out = join(dir, "side-effect")
    await mkdir(out, { recursive: true })
    await writeFile(
      join(out, "index.d.ts"),
      ['import "./side";', 'import "./other"', 'export { x } from "./x";', ""].join("\n"),
    )
    await rewriteDeclarationExtensions(out)
    expect(await readFile(join(out, "index.d.ts"), "utf8")).toBe(
      ['import "./side.js";', 'import "./other.js"', 'export { x } from "./x.js";', ""].join("\n"),
    )
  })

  it("maps TypeScript source extensions to their emitted runtime extensions", async () => {
    const out = join(dir, "ts-ext")
    await mkdir(out, { recursive: true })
    await writeFile(
      join(out, "index.d.ts"),
      [
        'export { a } from "./a.ts";',
        'export { b } from "./b.tsx";',
        'export { c } from "./c.mts";',
        'export { d } from "./d.cts";',
        "",
      ].join("\n"),
    )
    await rewriteDeclarationExtensions(out)
    expect(await readFile(join(out, "index.d.ts"), "utf8")).toBe(
      [
        'export { a } from "./a.js";',
        'export { b } from "./b.js";',
        'export { c } from "./c.mjs";',
        'export { d } from "./d.cjs";',
        "",
      ].join("\n"),
    )
  })

  it("leaves already-extensioned, declaration, JSON and bare package specifiers untouched", async () => {
    const out = join(dir, "untouched")
    await mkdir(out, { recursive: true })
    const source = [
      'export { a } from "./a.js";',
      'export { b } from "./b.mjs";',
      'export { c } from "./c.cjs";',
      'export { d } from "./data.json";',
      'export { e } from "./types.d.ts";',
      'export { f } from "./types.d.mts";',
      'export { g } from "./types.d.cts";',
      'export { h } from "some-package";',
      'export { i } from "some-package/sub";',
      'export type J = import("some-package").J;',
      "",
    ].join("\n")
    await writeFile(join(out, "index.d.ts"), source)
    await rewriteDeclarationExtensions(out)
    expect(await readFile(join(out, "index.d.ts"), "utf8")).toBe(source)
  })

  it("resolves directory imports to ./dir/index.js, with or without a trailing slash", async () => {
    const out = join(dir, "directory")
    await mkdir(join(out, "sub"), { recursive: true })
    await mkdir(join(out, "slash"), { recursive: true })
    await writeFile(join(out, "sub/index.d.ts"), "export declare const a: number\n")
    await writeFile(join(out, "slash/index.d.ts"), "export declare const b: number\n")
    await writeFile(
      join(out, "index.d.ts"),
      [
        'import { a } from "./sub";',
        'export { b } from "./slash/";',
        'export { c } from "./plain";',
        "",
      ].join("\n"),
    )
    await writeFile(join(out, "plain.d.ts"), "export declare const c: number\n")
    await rewriteDeclarationExtensions(out)
    expect(await readFile(join(out, "index.d.ts"), "utf8")).toBe(
      [
        'import { a } from "./sub/index.js";',
        'export { b } from "./slash/index.js";',
        'export { c } from "./plain.js";',
        "",
      ].join("\n"),
    )
  })

  it("recurses into nested directories and handles .d.mts files", async () => {
    const out = join(dir, "nested")
    await mkdir(join(out, "deep/er"), { recursive: true })
    await writeFile(
      join(out, "deep/er/mod.d.mts"),
      'import { x } from "../../top";\nexport { x };\n',
    )
    await writeFile(join(out, "top.d.ts"), "export declare const x: number\n")
    await writeFile(join(out, "deep/er/index.d.ts"), 'export { x } from "./mod";\n')
    await rewriteDeclarationExtensions(out)
    expect(await readFile(join(out, "deep/er/mod.d.mts"), "utf8")).toBe(
      'import { x } from "../../top.js";\nexport { x };\n',
    )
    expect(await readFile(join(out, "deep/er/index.d.ts"), "utf8")).toBe(
      'export { x } from "./mod.js";\n',
    )
  })

  it("leaves non-declaration files untouched", async () => {
    const out = join(dir, "non-dts")
    await mkdir(out, { recursive: true })
    await writeFile(join(out, "index.js"), 'import { x } from "./x"\nexport { x }\n')
    await writeFile(join(out, "notes.txt"), 'export { x } from "./x";\n')
    await rewriteDeclarationExtensions(out)
    expect(await readFile(join(out, "index.js"), "utf8")).toBe(
      'import { x } from "./x"\nexport { x }\n',
    )
    expect(await readFile(join(out, "notes.txt"), "utf8")).toBe('export { x } from "./x";\n')
  })
})

describe("buildPackage", () => {
  let root: string
  let pkg: string

  beforeAll(async () => {
    root = await makeTempDir("build")
    pkg = await createFixturePackage(root)
  })

  afterAll(async () => {
    await removeTempDir(root)
  })

  it("builds ESM bundles, declarations, shared chunk and a path-less dist tsconfig", async () => {
    await writeBuildScript(pkg, {
      entrypoints: ["src/index.ts", "src/other.ts"],
      external: [],
    })

    // A stale file from an earlier build must not survive: `dist` is cleaned.
    await mkdir(join(pkg, "dist"), { recursive: true })
    await writeFile(join(pkg, "dist/stale.js"), "stale")

    const result = runProcess(process.execPath, ["build.ts"], { cwd: pkg })
    expect(result.status, result.stderr || result.stdout).toBe(0)
    expect(existsSync(join(pkg, "dist/stale.js"))).toBe(false)

    const files = (await readdir(join(pkg, "dist"), { recursive: true })).sort()
    expect(files).toContain("index.js")
    expect(files).toContain("other.js")
    expect(files).toContain("index.d.ts")
    expect(files).toContain("other.d.ts")
    expect(files).toContain("util.d.ts")
    expect(files).toContain("tsconfig.json")

    // Two entries share `util.ts`, so splitting must extract a shared chunk.
    const chunks = files.filter(name => name.startsWith("chunk-") && name.endsWith(".js"))
    expect(chunks.length).toBeGreaterThan(0)

    const distTsconfig = JSON.parse(await readFile(join(pkg, "dist/tsconfig.json"), "utf8"))
    expect(distTsconfig).toEqual({ compilerOptions: { paths: {} } })

    // NODE_ENV must survive for the consumer's bundler to fold, not be baked in.
    // (esbuild's browser platform + minify would otherwise replace it with the
    // literal "production", permanently folding dev-only gates to false.)
    const indexJs = await readFile(join(pkg, "dist/index.js"), "utf8")
    expect(indexJs.match(/process\.env\.NODE_ENV/g)).toHaveLength(2)
  })

  it("emits NodeNext-compatible declarations (side-effect, directory and extensionless specifiers)", async () => {
    const indexDts = await readFile(join(pkg, "dist/index.d.ts"), "utf8")
    expect(indexDts).toContain('import "./side.js";')
    expect(indexDts).toContain('from "./util.js"')
    expect(indexDts).toContain('from "./dir/index.js"')
    expect(indexDts).toContain('import("./util.js")')

    // The real consumer contract: a NodeNext consumer must typecheck the
    // emitted declarations without TS2834/TS2307.
    await writeFile(
      join(pkg, "tsconfig.check.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ESNext",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
          skipLibCheck: false,
        },
        files: ["dist/index.d.ts", "dist/other.d.ts"],
      }),
    )
    const result = runProcess(process.execPath, [TSC_BIN, "-p", "tsconfig.check.json"], {
      cwd: pkg,
    })
    expect(result.status, result.stdout + result.stderr).toBe(0)
  })

  it("produces a single shared module instance across split entries", async () => {
    // Both entries import `./util`; if the build duplicated it, bump() from
    // `other` would not be visible through `index`'s `shared` object.
    const result = runProcess(
      process.execPath,
      [
        "-e",
        [
          "const index = await import('./dist/index.js')",
          "const other = await import('./dist/other.js')",
          "const before = index.shared.value",
          "const after = other.other()",
          "console.log(JSON.stringify({ before, after, sharedAfter: index.shared.value }))",
        ].join("; "),
      ],
      { cwd: pkg },
    )
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout.trim())).toEqual({ before: 0, after: 1, sharedAfter: 1 })
  })

  it("leaves NODE_ENV runtime-selectable for consumers", async () => {
    const result = runProcess(
      process.execPath,
      [
        "-e",
        [
          "process.env.NODE_ENV = 'production'",
          "const prod = await import('./dist/index.js?env=prod')",
          "process.env.NODE_ENV = 'development'",
          "const dev = await import('./dist/index.js?env=dev')",
          "console.log(JSON.stringify({ prod: [prod.env, prod.isDev], dev: [dev.env, dev.isDev] }))",
        ].join("; "),
      ],
      { cwd: pkg },
    )
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout.trim())).toEqual({
      prod: ["production", false],
      dev: ["development", true],
    })
  })

  it("keeps external dependencies out of the bundle and resolves them from node_modules, not root paths", async () => {
    // A root tsconfig alias maps `virtual-dep` to a source file; the built dist
    // must resolve the real node_modules package instead (the reason dist gets
    // its own path-less tsconfig.json).
    const aliasRoot = join(root, "alias-workspace")
    const aliasPkg = join(aliasRoot, "pkg")
    await mkdir(join(aliasRoot, "src"), { recursive: true })
    await mkdir(join(aliasPkg, "src"), { recursive: true })
    await mkdir(join(aliasPkg, "node_modules/virtual-dep"), { recursive: true })
    await writeFile(
      join(aliasRoot, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { paths: { "virtual-dep": ["./src/virtual-dep.ts"] } } }),
    )
    await writeFile(
      join(aliasRoot, "src/virtual-dep.ts"),
      'export const externalValue = "SOURCE_ALIAS_MARKER"\n',
    )
    await writeFile(
      join(aliasPkg, "node_modules/virtual-dep/package.json"),
      JSON.stringify({
        name: "virtual-dep",
        version: "1.0.0",
        type: "module",
        exports: { ".": { types: "./index.d.ts", import: "./index.js", default: "./index.js" } },
      }),
    )
    await writeFile(
      join(aliasPkg, "node_modules/virtual-dep/index.d.ts"),
      "export declare const externalValue: string\n",
    )
    await writeFile(
      join(aliasPkg, "node_modules/virtual-dep/index.js"),
      'export const externalValue = "NODE_MODULES_MARKER"\n',
    )
    await writeFile(
      join(aliasPkg, "package.json"),
      JSON.stringify({ name: "alias-pkg", version: "1.0.0", type: "module" }),
    )
    await writeFile(
      join(aliasPkg, "tsconfig.build.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ESNext",
          module: "Preserve",
          moduleResolution: "bundler",
          strict: true,
          noEmit: false,
          emitDeclarationOnly: true,
          declaration: true,
          rootDir: "src",
          outDir: "dist",
          skipLibCheck: true,
        },
        include: ["src"],
      }),
    )
    await writeFile(
      join(aliasPkg, "src/external.ts"),
      'import { externalValue } from "virtual-dep"\nexport const external = externalValue\n',
    )
    await writeBuildScript(aliasPkg, {
      entrypoints: ["src/external.ts"],
      external: ["virtual-dep"],
    })

    const build = runProcess(process.execPath, ["build.ts"], { cwd: aliasPkg })
    expect(build.status, build.stderr || build.stdout).toBe(0)

    const externalJs = await readFile(join(aliasPkg, "dist/external.js"), "utf8")
    expect(externalJs).toContain('from"virtual-dep"')
    expect(externalJs).not.toContain("SOURCE_ALIAS_MARKER")

    const runtime = runProcess(
      process.execPath,
      ["-e", "const m = await import('./dist/external.js'); console.log(m.external)"],
      { cwd: aliasPkg },
    )
    expect(runtime.status, runtime.stderr).toBe(0)
    expect(runtime.stdout.trim()).toBe("NODE_MODULES_MARKER")
  })

  it("exits non-zero and reports the esbuild error when an entrypoint is missing", async () => {
    const missingRoot = await makeTempDir("missing-entry")
    try {
      const missingPkg = await createFixturePackage(missingRoot)
      await writeBuildScript(missingPkg, { entrypoints: ["src/index.ts", "src/nope.ts"] })
      const result = runProcess(process.execPath, ["build.ts"], { cwd: missingPkg })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain("Could not resolve")
      expect(result.stderr).toContain("src/nope.ts")
    } finally {
      await removeTempDir(missingRoot)
    }
  })

  it("exits with tsc's status before declaration rewriting when typechecking fails", async () => {
    const failRoot = await makeTempDir("tsc-fail")
    try {
      const failPkg = await createFixturePackage(failRoot)
      await writeFile(
        join(failPkg, "src/index.ts"),
        [
          'import { shared } from "./util"',
          'export const bad: number = "not a number"',
          "export { shared }",
          "",
        ].join("\n"),
      )
      await writeBuildScript(failPkg, { entrypoints: ["src/index.ts"] })
      const result = runProcess(process.execPath, ["build.ts"], { cwd: failPkg })
      expect(result.status).not.toBe(0)
      expect(result.stdout + result.stderr).toContain("TS2322")
      // tsc still emits on type errors (noEmitOnError is off), but buildPackage
      // exits at the tsc step, so the declaration-extension rewrite never runs:
      // the partial dist keeps the raw extensionless specifier.
      const dts = await readFile(join(failPkg, "dist/index.d.ts"), "utf8")
      expect(dts).toContain('from "./util"')
      expect(dts).not.toContain("./util.js")
    } finally {
      await removeTempDir(failRoot)
    }
  })

  it("supports disabling code splitting via the splitting option", async () => {
    const splitRoot = await makeTempDir("no-split")
    try {
      const splitPkg = await createFixturePackage(splitRoot)
      await writeBuildScript(splitPkg, {
        entrypoints: ["src/index.ts", "src/other.ts"],
        splitting: false,
      })
      const result = runProcess(process.execPath, ["build.ts"], { cwd: splitPkg })
      expect(result.status, result.stderr || result.stdout).toBe(0)
      const files = await readdir(join(splitPkg, "dist"))
      expect(files.some(name => name.startsWith("chunk-"))).toBe(false)
    } finally {
      await removeTempDir(splitRoot)
    }
  })

  it("runs tsc through the current binary when node is not on PATH", async () => {
    // build-lib's tscHost() falls back to process.execPath when `node` is
    // unavailable; the build must still emit and rewrite declarations.
    const noNodeRoot = await makeTempDir("no-node")
    try {
      const noNodePkg = await createFixturePackage(noNodeRoot)
      await writeBuildScript(noNodePkg, { entrypoints: ["src/index.ts"] })
      const emptyBin = join(noNodeRoot, "empty-bin")
      await mkdir(emptyBin, { recursive: true })
      const result = runProcess(process.execPath, ["build.ts"], {
        cwd: noNodePkg,
        env: { ...process.env, PATH: emptyBin },
      })
      expect(result.status, result.stderr || result.stdout).toBe(0)
      const dts = await readFile(join(noNodePkg, "dist/index.d.ts"), "utf8")
      expect(dts).toContain("./util.js")
    } finally {
      await removeTempDir(noNodeRoot)
    }
  })
})

describe("buildPackage in-process", () => {
  it("runs the full success path when cwd is the package directory", async () => {
    // The subprocess tests above assert process-level behavior; this one runs
    // buildPackage directly to cover the function body (cleaning, bundling,
    // metafile logging, tsconfig write, tsc emit, declaration rewrite).
    const root = await makeTempDir("build-inproc")
    try {
      const pkg = await createFixturePackage(root)
      await mkdir(join(pkg, "dist"), { recursive: true })
      await writeFile(join(pkg, "dist/stale.js"), "stale")
      await withCwd(pkg, () => buildPackage({ entrypoints: ["src/index.ts", "src/other.ts"] }))
      expect(existsSync(join(pkg, "dist/stale.js"))).toBe(false)
      expect(existsSync(join(pkg, "dist/index.js"))).toBe(true)
      expect(await readFile(join(pkg, "dist/index.d.ts"), "utf8")).toContain('from "./util.js"')
    } finally {
      await removeTempDir(root)
    }
  })
})

describe("buildPackage export surface", () => {
  it("is importable without executing a build", async () => {
    // Guards the package build scripts' `import { buildPackage } from
    // "../../scripts/build-lib"` contract: importing must not run anything.
    const mod = await import("./build-lib")
    expect(typeof mod.buildPackage).toBe("function")
    expect(typeof mod.rewriteDeclarationExtensions).toBe("function")
  })
})
