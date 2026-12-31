import { buildPackage } from "../../scripts/build-lib"

await buildPackage({
  entrypoints: ["src/index.ts", "src/setup.ts"],
  external: [
    "@kikojs/dom",
    "@kikojs/dom/*",
    "@kikojs/signal",
    "@kikojs/signal/*",
    "@kikojs/router",
    "happy-dom",
    "signal-polyfill",
  ],
})
