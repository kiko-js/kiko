import { describe, it, expect } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BunPlugin } from "bun"
import { isHmrTransformTarget, kikoHmr } from "../src/bun/index"

/**
 * 插件只改写项目根内的源码。monorepo 里 workspace 包经 tsconfig `paths` 解析到
 * `packages` 下的 `src`，位于项目根之外；若被改写，注入的 `@kikojs/dom/hmr` 会与
 * 框架内部模块形成循环依赖（jsx-runtime ↔ dom/hmr），客户端直接崩溃。
 */

type OnLoad = (args: {
  path: string
}) => Promise<{ contents: unknown; loader?: string } | undefined>

/** 用一个最小 build 对象捕获插件的 onLoad 回调，避免起真实打包。 */
function captureOnLoad(plugin: BunPlugin): OnLoad {
  let onLoad: OnLoad | null = null
  const build = {
    onLoad(_filter: RegExp, callback: OnLoad) {
      onLoad = callback
    },
  } as unknown as Parameters<BunPlugin["setup"]>[0]
  plugin.setup(build)
  expect(onLoad).not.toBeNull()
  return onLoad as unknown as OnLoad
}

async function captureConsoleWarn<T>(
  run: () => Promise<T>,
): Promise<{ result: T; warnings: string[] }> {
  const warnings: string[] = []
  const original = console.warn
  console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "))
  try {
    return { result: await run(), warnings }
  } finally {
    console.warn = original
  }
}

describe("isHmrTransformTarget", () => {
  it("accepts project-root sources", () => {
    expect(isHmrTransformTarget("/app", "/app/src/App.tsx")).toBe(true)
  })

  it("rejects node_modules", () => {
    expect(isHmrTransformTarget("/app", "/app/node_modules/pkg/App.tsx")).toBe(false)
  })

  it("rejects sources outside the project root", () => {
    expect(isHmrTransformTarget("/app", "/repo/packages/dom/src/jsx-runtime.ts")).toBe(false)
  })

  it("rejects the root itself", () => {
    expect(isHmrTransformTarget("/app", "/app")).toBe(false)
  })
})

describe("kikoHmr plugin scope", () => {
  it("leaves framework sources outside the root untouched", async () => {
    const base = await mkdtemp(join(tmpdir(), "kiko-hmr-root-"))
    const root = join(base, "app")
    const framework = join(base, "packages", "dom", "src")
    await mkdir(root, { recursive: true })
    await mkdir(framework, { recursive: true })
    const file = join(framework, "jsx-runtime.ts")
    await writeFile(file, "export function Style() {\n  return null\n}\n")

    const onLoad = captureOnLoad(kikoHmr({ root }))
    const result = await onLoad({ path: file })
    // 返回 undefined = 交回默认加载器，插件不接管这些模块。
    expect(result).toBeUndefined()
  })

  it("rewrites project sources inside the root", async () => {
    const root = await mkdtemp(join(tmpdir(), "kiko-hmr-root-"))
    const file = join(root, "counter.tsx")
    await writeFile(file, "export function Counter() {\n  return <p />\n}\n")

    const onLoad = captureOnLoad(kikoHmr({ root }))
    const result = await onLoad({ path: file })
    expect(result).toBeDefined()
    expect(String(result?.contents)).toContain("__kiko_hmr.ref")
  })

  it("maps loaders by extension and returns undefined for non-HMR files", async () => {
    const root = await mkdtemp(join(tmpdir(), "kiko-hmr-loader-"))
    await writeFile(join(root, "a.jsx"), "export function A() {\n  return <p />\n}\n")
    await writeFile(join(root, "b.ts"), "export function B() {\n  return 1\n}\n")
    await writeFile(join(root, "c.tsx"), "export function C() {\n  return <p />\n}\n")
    await writeFile(join(root, "style.css"), "a {}\n")
    await writeFile(join(root, "plain.js"), "export const x = 1\n")

    const onLoad = captureOnLoad(kikoHmr({ root }))
    expect((await onLoad({ path: join(root, "a.jsx") }))?.loader).toBe("jsx")
    expect((await onLoad({ path: join(root, "b.ts") }))?.loader).toBe("ts")
    expect((await onLoad({ path: join(root, "c.tsx") }))?.loader).toBe("tsx")
    // 不参与改写的文件交回默认加载器。
    expect(await onLoad({ path: join(root, "style.css") })).toBeUndefined()
    expect(await onLoad({ path: join(root, "plain.js") })).toBeUndefined()
  })

  it("serves a module with syntax errors unchanged and warns", async () => {
    const root = await mkdtemp(join(tmpdir(), "kiko-hmr-broken-"))
    const file = join(root, "broken.tsx")
    const source = "export const = broken\n"
    await writeFile(file, source)

    const onLoad = captureOnLoad(kikoHmr({ root }))
    const { result, warnings } = await captureConsoleWarn(() => onLoad({ path: file }))
    // 解析失败不能当成「无需改写」静默通过：宿主必须看到告警，源码原样交给
    // 默认转译器（由它报告真正的语法错误）。
    expect(result?.loader).toBe("tsx")
    expect(String(result?.contents)).toBe(source)
    expect(warnings.length).toBe(1)
    expect(warnings[0]).toContain("[kiko hmr] could not parse")
    expect(warnings[0]).toContain(file)
  })

  it("honors custom runtimeModule / clientModule and include patterns", async () => {
    const root = await mkdtemp(join(tmpdir(), "kiko-hmr-custom-"))
    const file = join(root, "widget.tsx")
    await writeFile(file, "export function Widget() {\n  return <p />\n}\n")
    const onLoad = captureOnLoad(
      kikoHmr({
        root,
        include: /\.tsx$/,
        runtimeModule: "@custom/dom-hmr",
        clientModule: "@custom/hmr-client",
      }),
    )
    const result = await onLoad({ path: file })
    const code = String(result?.contents)
    expect(code).toContain('from "@custom/dom-hmr"')
    expect(code).toContain('from "@custom/hmr-client"')
    expect(code).toContain("__kiko_hmr.ref")

    // include 不匹配的 .ts 不参与改写。
    const ts = join(root, "store.ts")
    await writeFile(ts, "export const x = 1\n")
    expect(await onLoad({ path: ts })).toBeUndefined()
  })
})

describe("kikoHmr real Bun.build integration", () => {
  it("rewrites project components while leaving outside-root framework code untouched", async () => {
    const base = await mkdtemp(join(tmpdir(), "kiko-build-scope-"))
    const root = join(base, "app")
    const framework = join(base, "framework")
    await mkdir(join(root, "src"), { recursive: true })
    await mkdir(framework, { recursive: true })
    await writeFile(
      join(framework, "widget.tsx"),
      "export function Widget() {\n  return <span>widget</span>\n}\n",
    )
    await writeFile(
      join(root, "src", "main.tsx"),
      'import { Widget } from "../../framework/widget"\n\nexport function App() {\n  return <main><Widget /></main>\n}\n',
    )

    const result = await Bun.build({
      entrypoints: [join(root, "src", "main.tsx")],
      plugins: [kikoHmr({ root })],
      target: "browser",
      external: [
        "@kikojs/dom",
        "@kikojs/dom/hmr",
        "@kikojs/hmr/client",
        "@kikojs/dom/jsx-dev-runtime",
        "@kikojs/dom/jsx-runtime",
      ],
      jsx: { runtime: "automatic", importSource: "@kikojs/dom" },
    })
    expect(result.success).toBe(true)
    const code = await result.outputs[0]!.text()

    // 应用源码被改写：注册 App 与模块作用域。
    expect(code).toContain('__kiko_hmr.beginModule("src/main.tsx")')
    expect(code).toContain('__kiko_hmr.ref("src/main.tsx", "App"')
    expect(code).toContain('__kiko_hmr.endModule("src/main.tsx")')
    // 根之外的框架组件没有被注入 HMR 胶水（只有应用模块一个 beginModule）。
    expect((code.match(/beginModule\(/g) ?? []).length).toBe(1)
    expect(code).not.toContain('beginModule("framework/widget.tsx")')
    // 插件只在带 bundler HMR 时注入 import.meta.hot.accept；Bun.build 下
    // import.meta.hot 不存在，粘合代码会被常量折叠掉。
    expect(code).toContain("__kiko_acceptHmrModule")
  })
})
