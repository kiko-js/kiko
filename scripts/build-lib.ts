/**
 * Cross-platform package build helper.
 *
 * Bundling uses **esbuild** (not bun's bundler) and declarations use the
 * TypeScript compiler (tsc). We deliberately avoid bun's bundler for the
 * split build: bun 1.4 emits a broken re-export facade for barrel entries
 * under "splitting: true" (references undeclared identifiers), which already
 * shipped broken dists (e.g. @kikojs/router). esbuild's code splitting
 * emits proper re-export chunk facades, so entries like @kikojs/dom and
 * @kikojs/dom/jsx-runtime share ONE runtime chunk - no duplicated module
 * state, so delegated events fire and render()'s dispose cleans up watchers.
 *
 * Uses only Node APIs - no shell commands (rm -rf, cp, ...) - so the same
 * script runs on Linux, macOS and Windows. Run via a per-package build.ts
 * (cwd = package directory). bun stays the runner/package-manager; only the
 * compile step is esbuild + tsc, so bun's own bundler bug never applies.
 *
 *   bun run build   # == bun build.ts -> buildPackage(...)
 *
 * Steps: clean dist/, bundle all entry points to ESM with esbuild, then emit
 * .d.ts declarations with tsc.
 */

import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { execFileSync } from "node:child_process"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"
import { build } from "esbuild"

const require = createRequire(import.meta.url)

export interface BuildOptions {
  /** Entry points, relative to the package dir (e.g. src/index.ts). */
  entrypoints: string[]
  /** Packages left unbundled (peer/runtime deps). */
  external?: string[]
  /** Code-splitting into chunks; defaults to "true" (shared deps extracted). */
  splitting?: boolean
}

/** A Node host to run tsc under: prefer node, fall back to the current binary. */
function tscHost(): string {
  try {
    execFileSync("node", ["--version"], { stdio: "ignore" })
    return "node"
  } catch {
    return process.execPath
  }
}

export async function buildPackage(opts: BuildOptions): Promise<void> {
  await rm("dist", { recursive: true, force: true })

  let result
  try {
    result = await build({
      // esbuild's service resolves relative entryPoints against the working
      // directory captured when the service started, not the current
      // `process.cwd()`. Pin it explicitly so an in-process build (tests, or a
      // host that chdir'd after importing this module) resolves entry points
      // against the package directory it is building now.
      absWorkingDir: process.cwd(),
      entryPoints: opts.entrypoints,
      outdir: "dist",
      bundle: true,
      format: "esm",
      platform: "browser",
      target: ["es2020"],
      // Extract modules shared between entry points into chunks instead of
      // duplicating them per entry (e.g. dom's jsx core is used by 3 entries).
      // esbuild emits proper re-export facades, so this is single-instance.
      splitting: opts.splitting ?? true,
      minify: true,
      // Ship external source maps so runtime stack traces (including the
      // component/error paths surfaced by @kikojs/devtools) can be mapped back
      // to source in consumers. Kept external so the JS payload is unchanged.
      sourcemap: "external",
      // Preserve function/class names through minification: component and error
      // diagnostics rely on readable names, and it costs little in a DOM lib.
      keepNames: true,
      external: opts.external,
      // Library builds must NOT bake in a NODE_ENV value. esbuild's browser
      // platform defines `process.env.NODE_ENV` to "production" whenever
      // minify is on, which would permanently fold dev-only gates (e.g.
      // @kikojs/dom's HMR hook) to `false` in the published dist — HMR could
      // then never turn on for consumers. Self-defining leaves the expression
      // for the *consumer's* bundler to replace (dev bundlers -> development).
      define: { "process.env.NODE_ENV": "process.env.NODE_ENV" },
      // Automatic JSX runtime for @kikojs/router's components.tsx; inert for
      // the other packages (no .tsx). The runtime import stays external.
      jsx: "automatic",
      jsxImportSource: "@kikojs/dom",
      metafile: true,
    })
  } catch (err) {
    const errors = (err as { errors?: { text: string }[] }).errors
    if (errors && errors.length) for (const e of errors) console.error(e.text)
    else console.error(err)
    process.exit(1)
  }

  const outputs = result.metafile ? result.metafile.outputs : {}
  for (const path of Object.keys(outputs).sort()) {
    const output = outputs[path]
    if (!output) continue
    console.log("  " + path + "  " + (output.bytes / 1024).toFixed(2) + " KB")
  }

  // Runtime-safe tsconfig for the built output. Bun resolves a module's bare
  // imports against the NEAREST tsconfig.json walking up from the importing
  // file, so a `dist/*.js` under this monorepo inherits the root `paths`
  // aliases and remaps e.g. `@kikojs/dom` to `packages/dom/src` — a SECOND
  // module instance whose module-level state (SSR runtime slot, hydration
  // cursor, watcher registries) is disjoint from the package copy the app
  // imported. A path-less tsconfig in `dist` stops that walk, so a built
  // package always resolves its runtime deps through package `exports` (the
  // same instance as the consumer), while the source `paths` stay intact for
  // `tsc` typechecking.
  await writeFile(
    resolve("dist", "tsconfig.json"),
    // `paths: {}` overrides the inherited alias table; compilation options
    // never apply here (dist holds no TS/JSX input).
    JSON.stringify({ compilerOptions: { paths: {} } }, null, 2) + "\n",
  )

  // Emit .d.ts per source file. TypeScript 7 has an `exports` map that blocks
  // `require.resolve("typescript/bin/tsc")`, so resolve the physical path from
  // the package root (`require.resolve("typescript")` -> lib/, then ../bin/tsc).
  const tscBin = resolve(dirname(require.resolve("typescript")), "..", "bin", "tsc")
  const host = tscHost()
  try {
    execFileSync(host, [tscBin, "-p", "tsconfig.build.json"], { stdio: "inherit" })
  } catch (err) {
    process.exit((err as { status?: number }).status || 1)
  }

  // NodeNext consumers require explicit file extensions in relative declaration
  // specifiers (TS2834/TS2835). The repo itself compiles with
  // `moduleResolution: bundler`, so tsc emits `./signal` instead of `./signal.js`.
  // Rewrite them after emit — only relative specifiers, only when no extension
  // (or a directory import) is already present.
  await rewriteDeclarationExtensions(resolve("dist"))
}

const DTS_SPECIFIER = /(from\s+|import\s*\(\s*|import\s+)(["'])(\.{1,2}\/[^"']+)(["'])/g

/** Map a TypeScript source extension to the emitted runtime file extension. */
function runtimeExtension(spec: string): string | null {
  if (spec.endsWith(".d.ts")) return null
  if (spec.endsWith(".d.mts")) return null
  if (spec.endsWith(".d.cts")) return null
  if (spec.endsWith(".ts") || spec.endsWith(".tsx")) return spec.replace(/\.tsx?$/, ".js")
  if (spec.endsWith(".mts")) return spec.replace(/\.mts$/, ".mjs")
  if (spec.endsWith(".cts")) return spec.replace(/\.cts$/, ".cjs")
  return null
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** Recursively add `.js` to extensionless relative specifiers in emitted .d.ts/.d.mts files. */
export async function rewriteDeclarationExtensions(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      await rewriteDeclarationExtensions(full)
      continue
    }
    if (!entry.name.endsWith(".d.ts") && !entry.name.endsWith(".d.mts")) continue
    const source = await readFile(full, "utf8")
    // Collect replacements first: the rewrite is async (directory imports need
    // a filesystem check), so `String.replace` cannot await the resolver.
    const replacements: { start: number; end: number; text: string }[] = []
    for (const match of source.matchAll(DTS_SPECIFIER)) {
      const [whole, prefix, quote, spec, endQuote] = match
      if (prefix === undefined || quote === undefined || spec === undefined) continue
      if (endQuote === undefined) continue
      if (/\.(?:[cm]?js|json)$/.test(spec)) continue
      if (/\.d\.[cm]?ts$/.test(spec)) continue
      let withExt: string | null = null
      if (spec.endsWith("/")) {
        withExt = `${spec}index.js`
      } else {
        const mapped = runtimeExtension(spec)
        if (mapped !== null) {
          withExt = mapped
        } else if (await isDirectory(resolve(dirname(full), spec))) {
          // Directory import without a trailing slash (`./dir`): NodeNext needs
          // the explicit index file, and `./dir.js` does not resolve.
          withExt = `${spec}/index.js`
        } else {
          withExt = `${spec}.js`
        }
      }
      const at = match.index ?? 0
      const prefixEnd = at + prefix.length
      const specStart = prefixEnd + quote.length
      replacements.push({
        start: specStart,
        end: specStart + spec.length,
        text: withExt,
      })
      void whole
    }
    if (replacements.length === 0) continue
    let next = source
    for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
      next = next.slice(0, replacement.start) + replacement.text + next.slice(replacement.end)
    }
    if (next !== source) await writeFile(full, next)
  }
}
