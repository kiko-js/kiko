/**
 * `changeset version` with the v0 release policy enforced.
 *
 * The stock CLI applies changesets' peerDependency rule verbatim, which
 * promotes a 0.x dependent to 1.0.0 when its peer leaves range. Assemble the
 * release plan ourselves, clamp 0.x major bumps to minor (see
 * ./v0-release-policy.ts), then apply it exactly like the CLI does.
 *
 * Usage: bun run scripts/version-packages.ts [--dry-run]
 */
import { createRequire } from "node:module"
import { clampV0MajorReleases } from "./v0-release-policy"

const requireFromCli = createRequire(import.meta.resolve("@changesets/cli"))
const { default: assembleReleasePlan } = requireFromCli("@changesets/assemble-release-plan")
const { default: applyReleasePlan } = requireFromCli("@changesets/apply-release-plan")
const { default: readChangesets } = requireFromCli("@changesets/read")
const { read: readConfig } = requireFromCli("@changesets/config")
const { readPreState } = requireFromCli("@changesets/pre")
const { getPackages } = requireFromCli("@manypkg/get-packages")

const cwd = process.cwd()
const packages = await getPackages(cwd)
const config = await readConfig(cwd, packages)
const changesets = await readChangesets(cwd)
const preState = await readPreState(cwd)

if (changesets.length === 0 && preState?.mode !== "exit") {
  console.log("No unreleased changesets found, exiting.")
  process.exit(0)
}

const releasePlan = assembleReleasePlan(changesets, packages, config, preState)
for (const release of clampV0MajorReleases(releasePlan.releases)) {
  console.log(
    `[kiko] v0 policy: ${release.name} ${release.oldVersion} clamped to ${release.newVersion} (minor)`,
  )
}

if (process.argv.includes("--dry-run")) {
  for (const release of releasePlan.releases) {
    if (release.type === "none") continue
    console.log(`${release.name}: ${release.oldVersion} -> ${release.newVersion} (${release.type})`)
  }
  process.exit(0)
}

await applyReleasePlan(releasePlan, packages, config)
console.log("All files have been updated. Review them and commit at your leisure")
