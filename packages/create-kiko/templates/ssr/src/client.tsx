/** @jsxImportSource @kikojs/dom */
import { hydrate } from "@kikojs/dom"
import { createRouter } from "@kikojs/router"
import { render, routes } from "./app"

// The server embeds #kiko-router-data and #kiko-state scripts; createRouter
// adopts loader/head data for this location and hydrate() restores signal state.
const router = createRouter({ mode: "path", routes })
const root = document.getElementById("root")
if (root) {
  hydrate(() => render(router), root, {
    // Dev-only: forward hydration mismatches to the @kikojs/devtools overlay
    // when the dev server injected window.__kikoReportMismatch. No-op in prod.
    onMismatch: mismatch => {
      const report = (globalThis as { __kikoReportMismatch?: (value: unknown) => void })
        .__kikoReportMismatch
      report?.(mismatch)
    },
  })
}
