import { buildPackage } from "../../scripts/build-lib"

await buildPackage({
  entrypoints: ["src/index.ts", "src/cli.ts"],
  external: [
    "@kikojs/app",
    "@kikojs/check",
    "@kikojs/devtools",
    "@kikojs/dom",
    "@kikojs/hmr",
    "@kikojs/hmr/watcher",
    "@kikojs/router",
    "@kikojs/router/server",
    "@kikojs/signal",
    "signal-polyfill",
    "bun",
    "node:fs",
    "node:fs/promises",
    "node:path",
    "node:url",
    "node:process",
    "node:child_process",
    "node:async_hooks",
  ],
})
