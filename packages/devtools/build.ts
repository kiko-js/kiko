import { buildPackage } from "../../scripts/build-lib"

await buildPackage({
  entrypoints: ["src/index.ts"],
  external: ["@kikojs/dom", "@kikojs/router", "@kikojs/signal", "signal-polyfill"],
})
