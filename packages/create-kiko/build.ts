import { buildPackage } from "../../scripts/build-lib"

await buildPackage({
  entrypoints: ["src/index.ts", "src/cli.ts"],
  external: ["node:fs", "node:fs/promises", "node:path", "node:url", "node:process"],
})
