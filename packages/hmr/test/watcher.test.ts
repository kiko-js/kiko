import { describe, it, expect } from "bun:test"
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createPathWatcher,
  DEFAULT_HMR_INCLUDE,
  resolveWatchRoots,
  toModuleId,
} from "../src/watcher"

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout")
    await delay(10)
  }
}

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix))
}

describe("toModuleId", () => {
  it("normalizes relative paths with forward slashes", () => {
    expect(toModuleId("/app", "/app/src/counter.tsx")).toBe("src/counter.tsx")
    // 反斜杠也要归一化（Windows 上 path.relative 产出反斜杠），模块 id 才能在
    // 客户端/服务端 / watcher 之间保持一致。
    expect(toModuleId("/app", "/app/src\\nested\\counter.tsx")).toBe("src/nested/counter.tsx")
  })
})

describe("resolveWatchRoots", () => {
  it("maps the boolean and string forms onto root lists", () => {
    expect(resolveWatchRoots(true, "/cwd")).toEqual(["/cwd"])
    expect(resolveWatchRoots(false, "/cwd")).toEqual([])
    expect(resolveWatchRoots("/src", "/cwd")).toEqual(["/src"])
    expect(resolveWatchRoots(["/a", "/b"], "/cwd")).toEqual(["/a", "/b"])
  })
})

describe("DEFAULT_HMR_INCLUDE", () => {
  it("includes ts/tsx/jsx sources but not plain javascript or styles", () => {
    for (const file of ["a.ts", "a.tsx", "a.jsx"]) expect(DEFAULT_HMR_INCLUDE.test(file)).toBe(true)
    for (const file of ["a.js", "a.css", "a.json", "a.html"]) {
      expect(DEFAULT_HMR_INCLUDE.test(file)).toBe(false)
    }
  })
})

describe("createPathWatcher", () => {
  it("publishes a debounced batch of changed source modules", async () => {
    const root = await tempDir("kiko-watch-batch-")
    const changed: string[][] = []
    const stop = createPathWatcher({
      roots: [root],
      cwd: root,
      debounceMs: 30,
      onChange: modules => changed.push(modules),
    })
    try {
      // 同一批保存多个文件：一次 onChange 收到合并后的模块列表。
      await writeFile(join(root, "a.tsx"), "export const a = 1\n")
      await writeFile(join(root, "b.ts"), "export const b = 1\n")
      await writeFile(join(root, "nested.tsx"), "export const n = 1\n")
      await waitFor(() => changed.length > 0)
      expect(changed.length).toBe(1)
      expect([...changed[0]!].sort()).toEqual(["a.tsx", "b.ts", "nested.tsx"])
    } finally {
      stop()
      await rm(root, { recursive: true, force: true })
    }
  })

  it("ignores files that are not HMR targets (deps, declarations, tests, non-source)", async () => {
    const root = await tempDir("kiko-watch-ignore-")
    await mkdir(join(root, "node_modules", "pkg"), { recursive: true })
    const changed: string[][] = []
    const stop = createPathWatcher({
      roots: [root],
      cwd: root,
      debounceMs: 5,
      onChange: modules => changed.push(modules),
    })
    try {
      await writeFile(join(root, "node_modules", "pkg", "dep.tsx"), "x")
      await writeFile(join(root, "types.d.ts"), "x")
      await writeFile(join(root, "a.test.ts"), "x")
      await writeFile(join(root, "b.spec.tsx"), "x")
      await writeFile(join(root, "style.css"), "x")
      await delay(80)
      expect(changed).toEqual([])

      // 真正的业务源码改动仍然会被发布。
      await writeFile(join(root, "real.tsx"), "x")
      await waitFor(() => changed.length > 0)
      expect(changed).toEqual([["real.tsx"]])
    } finally {
      stop()
      await rm(root, { recursive: true, force: true })
    }
  })

  it("watches a single file root without doubling its basename", async () => {
    const root = await tempDir("kiko-watch-file-")
    const file = join(root, "counter.tsx")
    await writeFile(file, "export const x = 1\n")
    const changed: string[][] = []
    const stop = createPathWatcher({
      roots: [file],
      cwd: root,
      debounceMs: 5,
      onChange: modules => changed.push(modules),
    })
    try {
      await writeFile(file, "export const x = 2\n")
      await waitFor(() => changed.length > 0)
      expect(changed.flat()).toEqual(["counter.tsx"])
    } finally {
      stop()
      await rm(root, { recursive: true, force: true })
    }
  })

  it("reports a missing root through onError instead of throwing", async () => {
    const errors: unknown[] = []
    const stop = createPathWatcher({
      roots: ["/definitely/not/a/real/directory/kiko"],
      cwd: "/",
      onChange: () => {},
      onError: error => errors.push(error),
    })
    try {
      expect(errors.length).toBe(1)
      expect(errors[0]).toBeInstanceOf(Error)
    } finally {
      stop()
    }
  })

  it("stop() cancels a pending debounce and stops delivering later changes", async () => {
    const root = await tempDir("kiko-watch-stop-")
    const changed: string[][] = []
    const stop = createPathWatcher({
      roots: [root],
      cwd: root,
      debounceMs: 60,
      onChange: modules => changed.push(modules),
    })
    try {
      await writeFile(join(root, "x.tsx"), "x")
      // 等文件事件进入 debounce 窗口，再在 flush 之前关闭。
      await delay(15)
      stop()
      await delay(120)
      expect(changed).toEqual([])

      // 关闭后继续写文件也不应再回调。
      await writeFile(join(root, "y.tsx"), "y")
      await delay(120)
      expect(changed).toEqual([])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("honors a custom include pattern", async () => {
    const root = await tempDir("kiko-watch-include-")
    const changed: string[][] = []
    const stop = createPathWatcher({
      roots: [root],
      cwd: root,
      include: /\.vue$/,
      debounceMs: 5,
      onChange: modules => changed.push(modules),
    })
    try {
      await writeFile(join(root, "ignored.tsx"), "x")
      await writeFile(join(root, "widget.vue"), "x")
      await waitFor(() => changed.length > 0)
      expect(changed).toEqual([["widget.vue"]])
    } finally {
      stop()
      await rm(root, { recursive: true, force: true })
    }
  })
})
