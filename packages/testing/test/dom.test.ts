import { describe, it, expect, afterAll } from "bun:test"
import {
  cleanupTestDOM,
  createTestDOM,
  ensureTestDOM,
  installTestDOM,
  isTestDOMInstalled,
} from "../src/index"

afterAll(() => {
  cleanupTestDOM()
})

describe("test DOM installation", () => {
  it("installs happy-dom globals and restores them on cleanup", () => {
    cleanupTestDOM()
    const before = typeof document
    const handle = installTestDOM()
    try {
      expect(handle.owned).toBe(true)
      expect(document).toBe(handle.document)
      expect(window.document).toBe(handle.document)
      expect(typeof document.createElement).toBe("function")
      expect(typeof Node).toBe("function")
      expect(typeof HTMLElement).toBe("function")
      expect(typeof DocumentFragment).toBe("function")
      expect(typeof Event).toBe("function")
      expect(typeof MouseEvent).toBe("function")
      expect(typeof KeyboardEvent).toBe("function")
      expect(typeof InputEvent).toBe("function")
      expect(typeof CustomEvent).toBe("function")
      const el = document.createElement("div")
      expect(el instanceof HTMLElement).toBe(true)
      expect(el instanceof Node).toBe(true)
      expect(document.createDocumentFragment() instanceof DocumentFragment).toBe(true)
      expect(isTestDOMInstalled()).toBe(true)
    } finally {
      handle.cleanup()
    }
    expect(isTestDOMInstalled()).toBe(false)
    if (before === "undefined") expect(typeof document).toBe("undefined")
    else expect(typeof document).toBe("object")
  })

  it("is idempotent: createTestDOM reuses an existing installation", () => {
    cleanupTestDOM()
    const first = createTestDOM()
    const second = installTestDOM()
    const third = createTestDOM()
    try {
      expect(second.window).toBe(first.window)
      expect(third.document).toBe(first.document)
      expect(ensureTestDOM().window).toBe(first.window)
    } finally {
      cleanupTestDOM()
      cleanupTestDOM()
    }
  })

  it("force creates a fresh window and replaces the globals", () => {
    cleanupTestDOM()
    const first = installTestDOM()
    const second = installTestDOM({ force: true })
    try {
      expect(second.window).not.toBe(first.window)
      expect(document).toBe(second.document)
      expect(isTestDOMInstalled()).toBe(true)
    } finally {
      cleanupTestDOM()
    }
  })

  it("auto-installs on first ensureTestDOM call", () => {
    cleanupTestDOM()
    const handle = ensureTestDOM()
    try {
      expect(typeof document).toBe("object")
      expect(handle.document).toBe(document)
    } finally {
      cleanupTestDOM()
    }
  })
})
