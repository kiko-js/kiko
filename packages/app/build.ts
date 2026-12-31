import { buildPackage } from "../../scripts/build-lib"

await buildPackage({
  entrypoints: ["src/index.ts"],
  external: [
    "@kikojs/devtools",
    "@kikojs/dom",
    "@kikojs/dom/server",
    "@kikojs/router",
    "@kikojs/router/server",
    "@kikojs/signal",
    "signal-polyfill",
    "node:async_hooks",
    "node:fs/promises",
    "node:path",
  ],
})
