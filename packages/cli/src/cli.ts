#!/usr/bin/env bun
import { runCli } from "./index"

if (import.meta.main) {
  void runCli(process.argv.slice(2)).then(code => {
    process.exit(code)
  })
}
