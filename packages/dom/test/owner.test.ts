/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll } from "bun:test"
import {
  attachOwnerCleanup,
  createOwner,
  getCurrentOwner,
  runInOwner,
  runWithOwner,
} from "../src/owner"
import { cleanupWatchers } from "../src/cleanup-registry"
import { jsx, Fragment, Style } from "../src/jsx-runtime"

beforeAll(async () => {
  await import("./setup")
})

describe("createOwner", () => {
  it("runs cleanups in reverse registration order", () => {
    const order: string[] = []
    const owner = createOwner()
    owner.add(() => order.push("first"))
    owner.add(() => order.push("second"))
    owner.add(() => order.push("third"))
    owner.dispose()
    expect(order).toEqual(["third", "second", "first"])
  })

  it("is idempotent — a second dispose does not re-run cleanups", () => {
    let runs = 0
    const owner = createOwner()
    owner.add(() => runs++)
    owner.dispose()
    owner.dispose()
    expect(runs).toBe(1)
  })

  it("a throwing cleanup does not stop the remaining cleanups", () => {
    const ran: string[] = []
    const owner = createOwner()
    owner.add(() => ran.push("before"))
    owner.add(() => {
      ran.push("throws")
      throw new Error("cleanup failed")
    })
    owner.add(() => ran.push("after"))
    expect(() => owner.dispose()).not.toThrow()
    // Reverse order: after, throws, before — all three run.
    expect(ran).toEqual(["after", "throws", "before"])
  })

  it("add() after dispose runs the cleanup immediately (late async effect)", () => {
    let late = 0
    const owner = createOwner()
    owner.dispose()
    owner.add(() => late++)
    expect(late).toBe(1)
    // And it is not retained: another dispose does not run it again.
    owner.dispose()
    expect(late).toBe(1)
  })

  it("add() after dispose swallows a throwing cleanup and keeps working", () => {
    const owner = createOwner()
    owner.dispose()
    expect(() =>
      owner.add(() => {
        throw new Error("late failure")
      }),
    ).not.toThrow()
    let later = 0
    owner.add(() => later++)
    expect(later).toBe(1)
  })
})

describe("runWithOwner", () => {
  it("exposes the owner as current during fn and restores the previous owner after", () => {
    const outer = createOwner()
    const seen: Array<ReturnType<typeof getCurrentOwner>> = []
    runInOwner(outer, () => {
      seen.push(getCurrentOwner())
      runWithOwner(() => {
        seen.push(getCurrentOwner())
      })
      seen.push(getCurrentOwner())
    })
    expect(seen[0]).toBe(outer)
    expect(seen[1]).not.toBeNull()
    expect(seen[1]).not.toBe(outer)
    expect(seen[2]).toBe(outer)
    expect(getCurrentOwner()).toBeNull()
  })

  it("disposes the owner and rethrows when fn throws", () => {
    let cleaned = 0
    expect(() =>
      runWithOwner(() => {
        getCurrentOwner()!.add(() => cleaned++)
        throw new Error("render failed")
      }),
    ).toThrow("render failed")
    expect(cleaned).toBe(1)
    // The failed owner is popped even on the throw path.
    expect(getCurrentOwner()).toBeNull()
  })

  it("returns the value and a dispose that releases cleanups", () => {
    let cleaned = 0
    const { value, dispose } = runWithOwner(() => {
      getCurrentOwner()!.add(() => cleaned++)
      return 42
    })
    expect(value).toBe(42)
    expect(cleaned).toBe(0)
    dispose()
    expect(cleaned).toBe(1)
  })
})

describe("attachOwnerCleanup", () => {
  it("attaches to the first top-level node and returns true", () => {
    let cleaned = 0
    const el = jsx("div", { children: "x" }) as HTMLElement
    expect(
      attachOwnerCleanup(el, () => {
        cleaned++
      }),
    ).toBe(true)
    expect(cleaned).toBe(0)
    cleanupWatchers(el)
    expect(cleaned).toBe(1)
  })

  it("finds the first node through nested arrays", () => {
    let cleaned = 0
    const el = jsx("span", { children: "x" }) as HTMLElement
    const nested = [[null, [el]], "text"]
    expect(
      attachOwnerCleanup(nested, () => {
        cleaned++
      }),
    ).toBe(true)
    cleanupWatchers(el)
    expect(cleaned).toBe(1)
  })

  it("flattens a fragment's children and attaches to the first one", () => {
    let cleaned = 0
    const frag = Fragment({
      children: [jsx("span", { children: "a" }), jsx("b", { children: "b" })],
    })
    const first = frag.childNodes[0]!
    expect(
      attachOwnerCleanup(frag, () => {
        cleaned++
      }),
    ).toBe(true)
    cleanupWatchers(first)
    expect(cleaned).toBe(1)
  })

  it("falls back to the current owner for null/text/empty output and returns false", () => {
    const owner = createOwner()
    let cleaned = 0
    runInOwner(owner, () => {
      expect(
        attachOwnerCleanup(null, () => {
          cleaned++
        }),
      ).toBe(false)
      expect(
        attachOwnerCleanup("text", () => {
          cleaned++
        }),
      ).toBe(false)
      expect(attachOwnerCleanup([], () => cleaned++)).toBe(false)
    })
    // None attached to a node, so all three are held by the fallback owner.
    expect(cleaned).toBe(0)
    owner.dispose()
    expect(cleaned).toBe(3)
  })

  it("returns false without a fallback and without running the cleanup", () => {
    let cleaned = 0
    expect(attachOwnerCleanup(null, () => cleaned++, null)).toBe(false)
    expect(cleaned).toBe(0)
  })

  it("a Style fragment (anchor + fallback style) attaches to the anchor", () => {
    const view = document.defaultView as unknown as { CSSStyleSheet?: unknown }
    const saved = view.CSSStyleSheet
    view.CSSStyleSheet = undefined
    try {
      let cleaned = 0
      const frag = Style({ children: "div{color:red}" }) as DocumentFragment
      expect(
        attachOwnerCleanup(frag, () => {
          cleaned++
        }),
      ).toBe(true)
      cleanupWatchers(frag.childNodes[0]!)
      expect(cleaned).toBe(1)
    } finally {
      view.CSSStyleSheet = saved
    }
  })
})
