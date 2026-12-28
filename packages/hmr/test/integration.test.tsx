import { describe, it, expect, beforeAll, afterAll } from "bun:test"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import { transformForHmr } from "../src/transform"
import { createBunHmr } from "../src/bun/serve"
import { ensureHmrClient, resetHmrClient } from "../src/client"
import { installHmr } from "@kikojs/dom/hmr"
import { render } from "@kikojs/dom"
import { jsx } from "@kikojs/dom/jsx-runtime"

/**
 * 端到端热更新：真实改写产物 → 真实 Bun HMR 端点（WS）→ 真实客户端 →
 * 注册表 → DOM 原位换入。不 mock 任何传输或改写步骤，只把模块文件放在
 * 临时目录里模拟用户的源码文件。
 */

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout")
    await wait(10)
  }
}

/** 宿主配置全局（`__KIKO_HMR__`）按字符串键读写，避免 lint 的 dangling 规则。 */
function hostConfig(): Record<string, unknown> {
  return globalThis as unknown as Record<string, unknown>
}

let dir = ""

beforeAll(async () => {
  process.env.NODE_ENV = "test"
  await import("./setup")
  installHmr()
  dir = await mkdtemp(join(import.meta.dir, "..", ".tmp-integration-"))
})

afterAll(async () => {
  try {
    ensureHmrClient().close()
  } catch {
    // 客户端可能尚未创建
  }
  resetHmrClient()
  delete hostConfig()["__KIKO_HMR__"]
  await rm(dir, { recursive: true, force: true })
})

describe("HMR end-to-end (real transform + real WS server + real client)", () => {
  it("hot-updates a transformed component module in the DOM", async () => {
    const hmr = createBunHmr({ heartbeatMs: 0 })
    const server = Bun.serve({
      port: 0,
      fetch: (request, srv) => hmr.fetch(request, srv) ?? new Response("nope", { status: 404 }),
      websocket: hmr.websocket,
    })
    // Bun 的 file:// URL 动态 import 会忽略 query（缓存命中旧模块）；把 URL 转回
    // 绝对路径并保留 query 才能触发真实重求值。浏览器里默认 import() 已足够。
    hostConfig()["__KIKO_HMR__"] = {
      url: `ws://127.0.0.1:${server.port}/hmr`,
      transport: "ws",
      cacheBust: false,
      minReconnectDelayMs: 10,
      maxReconnectDelayMs: 20,
      loadModule: (url: string) => {
        const parsed = new URL(url)
        return import(fileURLToPath(parsed) + parsed.search)
      },
    }
    try {
      const file = join(dir, "e2e-counter.tsx")
      const v1 = `import { createSignal } from "@kikojs/dom"
import { jsx } from "@kikojs/dom/jsx-runtime"

export function Counter() {
  const count = createSignal(5)
  return jsx("p", { children: ["v1: ", count] })
}
`
      const out1 = transformForHmr(file, v1, "e2e-counter.tsx", {
        runtimeModule: "@kikojs/dom/hmr",
        clientModule: "@kikojs/hmr/client",
      })
      expect(out1).not.toBeNull()
      await writeFile(file, out1!.code)
      const mod = await import(file)
      const container = document.createElement("div")
      document.body.appendChild(container)
      render(jsx(mod.Counter as never, {}), container)
      expect(container.textContent).toBe("v1: 5")

      await waitFor(() => ensureHmrClient().client.status === "connected")

      const v2 = v1.replace("v1: ", "v2: ").replace("createSignal(5)", "createSignal(0)")
      const out2 = transformForHmr(file, v2, "e2e-counter.tsx", {
        runtimeModule: "@kikojs/dom/hmr",
        clientModule: "@kikojs/hmr/client",
      })
      await writeFile(file, out2!.code)
      hmr.publish("e2e-counter.tsx")
      await waitFor(() => container.textContent === "v2: 5")
      // 初始值从 5 变成 0，但实例状态被恢复为 5。
      expect(container.textContent).toBe("v2: 5")
      expect(container.querySelector("p")).not.toBeNull()
    } finally {
      ensureHmrClient().close()
      resetHmrClient()
      delete hostConfig()["__KIKO_HMR__"]
      server.stop(true)
      hmr.close()
    }
  })

  it("reloads the page when an update targets a module that was never registered", async () => {
    const hmr = createBunHmr({ heartbeatMs: 0 })
    const server = Bun.serve({
      port: 0,
      fetch: (request, srv) => hmr.fetch(request, srv) ?? new Response("nope", { status: 404 }),
      websocket: hmr.websocket,
    })
    const g = globalThis as { location?: { reload?: () => void } }
    const savedLocation = g.location
    let reloads = 0
    g.location = { reload: () => reloads++ }
    resetHmrClient()
    hostConfig()["__KIKO_HMR__"] = {
      url: `ws://127.0.0.1:${server.port}/hmr`,
      transport: "ws",
      cacheBust: false,
      minReconnectDelayMs: 10,
      maxReconnectDelayMs: 20,
    }
    try {
      // 触发客户端单例创建并连上端点。
      const applied = ensureHmrClient()
      await waitFor(() => applied.client.status === "connected")
      // 纯工具模块没有登记：端点通知无法热替换，客户端兜底整页刷新。
      hmr.publish("e2e-util.ts")
      await waitFor(() => reloads === 1)
      expect(reloads).toBe(1)
    } finally {
      ensureHmrClient().close()
      resetHmrClient()
      delete hostConfig()["__KIKO_HMR__"]
      server.stop(true)
      hmr.close()
      if (savedLocation === undefined) delete g.location
      else g.location = savedLocation
    }
  })
})
