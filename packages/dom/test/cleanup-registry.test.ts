import { describe, it, expect, beforeAll } from "bun:test"
import { Signal } from "signal-polyfill"
import {
  cleanupWatchers,
  registerWatcherDispose,
  trackCleanup,
  trackWatcher,
} from "../src/cleanup-registry"

beforeAll(async () => {
  await import("./setup")
})

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

describe("cleanupWatchers", () => {
  it("disposes a raw (unregistered) watcher by introspecting its sources", async () => {
    // A watcher that was not created by watchSignals has no permanent-dispose
    // registration; cleanup must still unwatch it (unwatch() with no args is a
    // no-op in signal-polyfill v0.2).
    const s = new Signal.State(0)
    let notified = 0
    const watcher = new Signal.subtle.Watcher(() => {
      notified++
      queueMicrotask(() => watcher.watch(s))
    })
    watcher.watch(s)
    const host = document.createElement("div")
    trackWatcher(host, watcher)

    cleanupWatchers(host)
    s.set(1)
    await flush()
    expect(notified).toBe(0)
  })

  it("a raw watcher that watched no sources is cleaned up without throwing", () => {
    const watcher = new Signal.subtle.Watcher(() => {})
    const host = document.createElement("div")
    trackWatcher(host, watcher)
    expect(() => cleanupWatchers(host)).not.toThrow()
  })

  it("prefers the registered permanent-dispose over source introspection", () => {
    const watcher = new Signal.subtle.Watcher(() => {})
    const host = document.createElement("div")
    let disposed = 0
    registerWatcherDispose(watcher, () => disposed++)
    trackWatcher(host, watcher)

    cleanupWatchers(host)
    expect(disposed).toBe(1)
    // The registration is consumed so a later pass does not re-run it.
    cleanupWatchers(host)
    expect(disposed).toBe(1)
  })

  it("a cleanup callback that removes child nodes still reaches their cleanups", () => {
    const host = document.createElement("div")
    const child = document.createElement("div")
    const grandchild = document.createElement("div")
    host.appendChild(child)
    child.appendChild(grandchild)
    const ran: string[] = []
    trackCleanup(host, () => {
      ran.push("host")
      child.remove()
    })
    trackCleanup(grandchild, () => ran.push("grandchild"))

    cleanupWatchers(host)
    expect(ran).toEqual(["host", "grandchild"])
  })

  it("a throwing cleanup does not abort sibling cleanups or watcher disposal", () => {
    const host = document.createElement("div")
    const ran: string[] = []
    trackCleanup(host, () => {
      ran.push("throws")
      throw new Error("boom")
    })
    trackCleanup(host, () => ran.push("sibling"))
    const watcher = new Signal.subtle.Watcher(() => {})
    registerWatcherDispose(watcher, () => ran.push("watcher"))
    trackWatcher(host, watcher)

    expect(() => cleanupWatchers(host)).not.toThrow()
    expect(ran).toEqual(["throws", "sibling", "watcher"])
  })

  it("cleanup registered on a node during its own cleanup pass still runs in that pass", () => {
    const host = document.createElement("div")
    const ran: string[] = []
    trackCleanup(host, () => {
      ran.push("first")
      trackCleanup(host, () => ran.push("second"))
    })
    cleanupWatchers(host)
    // JS Set iteration visits entries added during iteration, so the late
    // cleanup is picked up by the same pass rather than leaked.
    expect(ran).toEqual(["first", "second"])
    cleanupWatchers(host)
    expect(ran).toEqual(["first", "second"])
  })
})
