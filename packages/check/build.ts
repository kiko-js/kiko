import { buildPackage } from "../../scripts/build-lib"

await buildPackage({
  entrypoints: ["src/index.ts", "src/cli.ts"],
  external: ["oxc-parser", "node:fs", "node:path", "node:url"],
})
