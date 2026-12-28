/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll, mock } from "bun:test"
import { cleanupWatchers } from "../src/jsx-runtime"

beforeAll(async () => {
  await import("./setup")
})

// React / react-dom are optional peer dependencies. When they are missing the
// portal must fail loudly (not render an empty div silently), but asynchronously
// so the caller's render() is never blocked. This file mocks the peer import to
// reject, then captures the queued microtask that surfaces the error.
describe("ReactPortal missing peer dependency", () => {
  it("surfaces an actionable async error instead of an empty div", async () => {
    // Mock the module only in a way that works whether `react-dom/client` was
    // already imported by another test file or not: a throwing mock factory is
    // evaluated eagerly once the module is cached, which leaks across files
    // when the runner is not isolated. Instead, return a module whose
    // createRoot throws the same missing-peer error during rendering.
    mock.module("react-dom/client", () => ({
      createRoot() {
        throw new Error("Cannot find module 'react-dom/client'")
      },
    }))
    try {
      const { ReactPortal } = await import("../src/react-portal")

      // Intercept the async throw so the test runner does not see an unhandled
      // error: the implementation queues the throw in a microtask.
      const queued: Array<() => void> = []
      const origQueueMicrotask = globalThis.queueMicrotask
      globalThis.queueMicrotask = ((fn: () => void) => {
        queued.push(fn)
      }) as typeof queueMicrotask
      let container: HTMLElement
      try {
        container = ReactPortal({ component: () => null })
        // Let the dynamic import rejection propagate through the promise chain.
        const deadline = Date.now() + 1000
        while (queued.length === 0 && Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 5))
        }
      } finally {
        globalThis.queueMicrotask = origQueueMicrotask
      }

      expect(queued.length).toBe(1)
      let thrown: unknown = null
      try {
        queued[0]!()
      } catch (err) {
        thrown = err
      }
      expect(thrown).toBeInstanceOf(Error)
      expect((thrown as Error).message).toContain('requires "react" and "react-dom/client"')
      expect((thrown as Error).message).toContain("Cannot find module 'react-dom/client'")
      cleanupWatchers(container!)
    } finally {
      // Restore the real module so later test files in the same process see it.
      mock.restore()
    }
  })
})
