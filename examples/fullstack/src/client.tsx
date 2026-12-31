/** @jsxImportSource @kikojs/dom */
import { hydrate } from "@kikojs/dom"
import { createRouter } from "@kikojs/router"
import { render, routes } from "./app"

// The server embeds #kiko-router-data (loader/head) and #kiko-state (signals);
// createRouter adopts the data for this location and hydrate() reuses the markup.
const router = createRouter({ mode: "path", routes })
const root = document.getElementById("root")
if (root) {
  hydrate(() => render(router), root, {
    // In dev, the CLI-injected overlay exposes window.__kikoReportMismatch, which
    // posts hydration mismatches to /__kiko/mismatches. No-op in production.
    onMismatch: mismatch => {
      const report = (globalThis as { __kikoReportMismatch?: (value: unknown) => void })
        .__kikoReportMismatch
      report?.(mismatch)
    },
  })
}
