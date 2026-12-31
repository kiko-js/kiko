import { describe, it, expect, afterAll } from "bun:test"
import { Window } from "happy-dom"
import { cleanupTestDOM, ensureTestDOM, installTestDOM } from "../src/index"

afterAll(() => {
  cleanupTestDOM()
})

describe("coexistence with externally installed DOM", () => {
  it("adopts a DOM installed after import and never tears it down", async () => {
    // Importing @kikojs/testing already installed a Window; simulate a later
    // external setup (e.g. packages/dom/test/setup.ts) overwriting globals.
    const externalWindow = new Window({
      settings: {
        enableJavaScriptEvaluation: true,
        suppressInsecureJavaScriptEnvironmentWarning: true,
      },
    })
    const g = globalThis as unknown as Record<string, unknown>
    g.window = externalWindow
    g.document = externalWindow.document
    try {
      const adopted = ensureTestDOM()
      expect(adopted.owned).toBe(false)
      expect(document).toBe(externalWindow.document as unknown as Document)
      expect(installTestDOM().window).toBe(adopted.window)
      cleanupTestDOM()
      // Cleanup of an adopted external DOM must not remove its globals.
      expect(g.document).toBe(externalWindow.document)
      expect(g.window).toBe(externalWindow)
    } finally {
      await externalWindow.happyDOM.close()
      delete g.document
      delete g.window
    }
  })
})
