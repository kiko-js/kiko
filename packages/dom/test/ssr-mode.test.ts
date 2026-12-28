import { describe, it, expect, afterAll } from "bun:test"
import {
  beginSSRRealizeCache,
  getSSRRuntime,
  getSSRRealizeCache,
  setSSRRuntime,
  useSSRRuntime,
} from "../src/ssr-mode"
import { ssrRuntime, renderToFragment } from "../src/ssr"
import { withSSRScope } from "../src/ssr-scope"
import { jsx } from "../src/jsx-runtime"
import { createSignal } from "../src/signal"
import { startSignalCapture, stopSignalCapture, serializeSignals } from "../src/signal-serialize"
import type { SSRRuntime } from "../src/ssr-mode"

/**
 * SSR 运行时桥必须是「双包加载单例」：Bun 的 monorepo `paths` 别名会让
 * `@kikojs/dom` 的源码副本与 dist 副本同时进入同一进程/bundle（`@kikojs/router`
 * 的 dist 从消费方解析到源码别名时就是如此）。两份副本的 `getSSRRuntime()`
 * 必须读到同一槽位，否则 Router/Link 会误走客户端分支（`document is not
 * defined`）。查询串让 Bun 把同一文件当作独立 ESM 实例加载——正是第二份副本
 * 的等价物。
 */
async function secondCopy(): Promise<typeof import("../src/ssr-mode")> {
  // 非字面量 specifier：避免 tsc 静态解析带查询串的路径
  const spec = "../src/ssr-mode.ts?dual-package"
  return (await import(spec)) as typeof import("../src/ssr-mode")
}

afterAll(() => {
  // Leave the global fallback slot clean for other test files sharing the
  // process registry. (The request-scope registration from ssr-scope stays
  // installed: it is the module's own singleton wiring.)
  setSSRRuntime(null)
})

describe("ssr-mode — 双包加载单例", () => {
  it("运行时注册跨副本可见", async () => {
    const copy = await secondCopy()
    expect(copy.getSSRRuntime).not.toBe(getSSRRuntime)

    setSSRRuntime(ssrRuntime)
    try {
      expect(copy.getSSRRuntime()).toBe(ssrRuntime)
      expect(getSSRRuntime()).toBe(ssrRuntime)
    } finally {
      setSSRRuntime(null)
    }
    expect(copy.getSSRRuntime()).toBeNull()
  })

  it("useSSRRuntime 的换入/恢复跨副本生效（流式 reenterRuntime）", async () => {
    const copy = await secondCopy()
    const streamRuntime: SSRRuntime = { ...ssrRuntime }

    setSSRRuntime(ssrRuntime)
    const restore = copy.useSSRRuntime(streamRuntime)
    try {
      expect(getSSRRuntime()).toBe(streamRuntime)
    } finally {
      restore()
    }
    expect(copy.getSSRRuntime()).toBe(ssrRuntime)
    setSSRRuntime(null)
  })
})

describe("ssr-mode — 渲染批次物化缓存", () => {
  it("beginSSRRealizeCache is re-entrant and restores the previous cache", () => {
    expect(getSSRRealizeCache()).toBeNull()
    const restoreOuter = beginSSRRealizeCache()
    const outer = getSSRRealizeCache()
    expect(outer).not.toBeNull()
    const restoreInner = beginSSRRealizeCache()
    const inner = getSSRRealizeCache()
    expect(inner).not.toBeNull()
    expect(inner).not.toBe(outer)
    restoreInner()
    // Restoring the inner batch brings back the outer batch's cache.
    expect(getSSRRealizeCache()).toBe(outer)
    restoreOuter()
    expect(getSSRRealizeCache()).toBeNull()
  })

  it("restore is idempotent (double restore does not clobber a newer batch)", () => {
    const restoreFirst = beginSSRRealizeCache()
    restoreFirst()
    const second = beginSSRRealizeCache()
    try {
      restoreFirst()
      // The stale restore must not clear the currently active batch.
      expect(getSSRRealizeCache()).not.toBeNull()
    } finally {
      second()
    }
    expect(getSSRRealizeCache()).toBeNull()
  })

  it("overlapping batches invalidate the earlier cache instead of restoring stale state", () => {
    // Two overlapping render batches (unscoped direct calls): the first to
    // finish must not install its cache over the other batch, and the later
    // finish must not resurrect the earlier batch.
    const restoreA = beginSSRRealizeCache()
    const cacheA = getSSRRealizeCache()
    const restoreB = beginSSRRealizeCache()
    const cacheB = getSSRRealizeCache()
    expect(cacheB).not.toBe(cacheA)
    // A finishes first while B is still active → A's cache is marked inactive
    // (it must not be restored over B).
    restoreA()
    expect(getSSRRealizeCache()).toBe(cacheB)
    // Once B finishes, the earlier cache is not resurrected.
    restoreB()
    expect(getSSRRealizeCache()).toBeNull()
  })

  it("each SSR render gets a fresh realize cache (module-level JSX runs once per render)", async () => {
    setSSRRuntime(ssrRuntime)
    try {
      // Same JSX placeholder rendered twice: the component body must run once
      // per render (the cache is per batch), not reuse a cross-request result.
      let runs = 0
      const Card = (): Node => {
        runs++
        return jsx("span", { children: "x" })
      }
      const shared = jsx(Card, null)
      expect(await renderToFragment(() => jsx("div", { children: shared }))).toBe(
        "<div><span>x</span></div>",
      )
      expect(runs).toBe(1)
      expect(await renderToFragment(() => jsx("div", { children: shared }))).toBe(
        "<div><span>x</span></div>",
      )
      expect(runs).toBe(2)
    } finally {
      setSSRRuntime(null)
    }
  })
})

describe("ssr-mode — 请求作用域槽位", () => {
  it("runtime/capture are per-scope: one scope's swap does not affect another", async () => {
    setSSRRuntime(ssrRuntime)
    try {
      const custom: SSRRuntime = { ...ssrRuntime }
      await withSSRScope(async () => {
        startSignalCapture()
        createSignal("outer-scope")
        // A nested scope inherits the current runtime & capture slot.
        await withSSRScope(async () => {
          expect(getSSRRuntime()).toBe(ssrRuntime)
          const restore = useSSRRuntime(custom)
          try {
            expect(getSSRRuntime()).toBe(custom)
          } finally {
            restore()
          }
          expect(getSSRRuntime()).toBe(ssrRuntime)
          // Signal creation in the nested scope still lands in the outer
          // request's capture slot (same request).
          createSignal("inner-scope")
        })
        expect(serializeSignals()).toBe('{"v":1,"s":["outer-scope","inner-scope"]}')
        stopSignalCapture()
      })
      // Nothing leaks into the fallback slot after the request finishes.
      expect(serializeSignals()).toBe('{"v":1,"s":[]}')
      expect(getSSRRuntime()).toBe(ssrRuntime)
    } finally {
      setSSRRuntime(null)
    }
  })

  it("an unscoped render does not see another scope's capture state", async () => {
    setSSRRuntime(ssrRuntime)
    try {
      const gate = Promise.withResolvers<void>()
      const scopedRender = withSSRScope(async () => {
        startSignalCapture()
        try {
          createSignal("scoped-secret")
          await gate.promise
          createSignal("scoped-late")
          return serializeSignals()
        } finally {
          stopSignalCapture()
        }
      })
      // Unscoped capture while the scoped request is parked: separate slots.
      startSignalCapture()
      try {
        createSignal("fallback-only")
        const fallbackJson = serializeSignals()
        expect(fallbackJson).toBe('{"v":1,"s":["fallback-only"]}')
      } finally {
        stopSignalCapture()
      }
      gate.resolve()
      expect(await scopedRender).toBe('{"v":1,"s":["scoped-secret","scoped-late"]}')
    } finally {
      setSSRRuntime(null)
    }
  })
})
