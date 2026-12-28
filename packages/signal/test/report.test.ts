import { describe, it, expect } from "bun:test"
import { reportError } from "../src/report"

describe("reportError", () => {
  it("uses the host reportError hook when present", () => {
    const seen: unknown[] = []
    const original = globalThis.reportError
    globalThis.reportError = (err: unknown) => {
      seen.push(err)
    }
    try {
      const err = new Error("host")
      reportError(err)
      expect(seen).toEqual([err])
    } finally {
      globalThis.reportError = original
    }
  })

  it("falls back to console.error when no host hook exists", () => {
    const original = globalThis.reportError
    const originalError = console.error
    const logged: unknown[][] = []
    // Simulate an old/embedded host that has no reportError.
    delete (globalThis as { reportError?: unknown }).reportError
    console.error = (...args: unknown[]) => {
      logged.push(args)
    }
    try {
      const err = new Error("fallback")
      reportError(err)
      expect(logged).toEqual([[err]])
    } finally {
      console.error = originalError
      if (original === undefined) delete (globalThis as { reportError?: unknown }).reportError
      else globalThis.reportError = original
    }
  })

  it("swallows a throwing host hook so callers keep running", () => {
    const original = globalThis.reportError
    const originalError = console.error
    let consoleCalls = 0
    globalThis.reportError = () => {
      throw new Error("reporter exploded")
    }
    console.error = () => {
      consoleCalls++
    }
    try {
      expect(() => reportError(new Error("ignored"))).not.toThrow()
      // The failure is swallowed entirely — no second reporting attempt.
      expect(consoleCalls).toBe(0)
    } finally {
      globalThis.reportError = original
      console.error = originalError
    }
  })
})
