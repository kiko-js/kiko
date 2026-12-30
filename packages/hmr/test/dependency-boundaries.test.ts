import { describe, it, expect } from "bun:test"
import { readFileSync } from "node:fs"

interface Manifest {
  name?: string
  version?: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
}

function manifest(relativePath: string): Manifest {
  const url = new URL(relativePath, import.meta.url)
  return JSON.parse(readFileSync(url, "utf8")) as Manifest
}

const pkg = (relativePath: string): Manifest => manifest(`../../${relativePath}/package.json`)

describe("dependency boundaries", () => {
  it("declares signal-polyfill as a peer, never a runtime dependency", () => {
    for (const name of ["signal", "dom", "router", "hmr"]) {
      const p = pkg(name)
      expect(p.dependencies?.["signal-polyfill"]).toBeUndefined()
      expect(p.peerDependencies?.["signal-polyfill"]).toBe("^0.2.0")
    }
  })

  it("keeps @kikojs/dom's HMR wiring optional", () => {
    const dom = pkg("dom")
    const { version } = pkg("hmr")
    if (!version) throw new Error("@kikojs/hmr package.json is missing version")
    // Derive the range from the workspace version: release bumps @kikojs/hmr
    // and this peer/dev range together, so a hardcoded caret range goes stale.
    const hmrRange = `^${version}`
    expect(dom.dependencies?.["@kikojs/hmr"]).toBeUndefined()
    expect(dom.peerDependencies?.["@kikojs/hmr"]).toBe(hmrRange)
    expect(dom.peerDependenciesMeta?.["@kikojs/hmr"]?.optional).toBe(true)
    expect(dom.devDependencies?.["@kikojs/hmr"]).toBe(hmrRange)
  })

  it("keeps oxc-parser optional for @kikojs/hmr", () => {
    const hmr = pkg("hmr")
    expect(hmr.dependencies?.["oxc-parser"]).toBeUndefined()
    expect(hmr.peerDependencies?.["oxc-parser"]).toBe("^0.148.0")
    expect(hmr.peerDependenciesMeta?.["oxc-parser"]?.optional).toBe(true)
    expect(hmr.devDependencies?.["oxc-parser"]).toBe("^0.148.0")
  })

  it("keeps vite optional for @kikojs/hmr", () => {
    const hmr = pkg("hmr")
    expect(hmr.dependencies?.["vite"]).toBeUndefined()
    expect(hmr.peerDependencies?.["vite"]).toBe(">=5")
    expect(hmr.peerDependenciesMeta?.["vite"]?.optional).toBe(true)
    expect(hmr.devDependencies?.["vite"]).toBeDefined()
  })

  it("installs oxc-parser in the examples that run the bundler plugin", () => {
    for (const example of ["hmr-spa", "hmr-fullstack"]) {
      expect(
        manifest(`../../../examples/${example}/package.json`).devDependencies?.["oxc-parser"],
      ).toBe("^0.148.0")
    }
  })

  it("keeps @kikojs/hmr out of the DOM core sources", () => {
    for (const file of ["index.ts", "signal.ts", "render.ts"]) {
      const source = readFileSync(new URL(`../../dom/src/${file}`, import.meta.url), "utf8")
      expect(source).not.toMatch(/from\s+["']@kikojs\/hmr["']/)
      expect(source).not.toMatch(/require\(\s*["']@kikojs\/hmr["']\s*\)/)
    }
  })
})
