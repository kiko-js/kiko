/**
 * Enforce the repo's v0 release policy on a changesets release plan.
 *
 * changesets escalates a dependent to `major` whenever one of its
 * peerDependencies leaves the declared range. In a 0.x workspace a peer's
 * minor bump is enough to trigger that: @kikojs/dom's peer range on
 * @kikojs/hmr (`^0.2.1`) is left behind by hmr 0.3.0, so `changeset version`
 * would jump @kikojs/dom from 0.4.5 straight to 1.0.0 — bypassing the
 * BREAKING CHANGE → minor clamp in auto-changeset. Policy: 0.x packages never
 * take a major bump; clamp to minor and recompute the new version.
 */
import { createRequire } from "node:module"

type Release = {
  type: string
  oldVersion: string
  newVersion: string
}

const requireFromCli = createRequire(import.meta.resolve("@changesets/cli"))
const inc = requireFromCli("semver/functions/inc") as (version: string, release: string) => string

export function clampV0MajorReleases<T extends Release>(releases: T[]): T[] {
  const clamped: T[] = []
  for (const release of releases) {
    if (release.type !== "major" || !release.oldVersion.startsWith("0.")) continue
    release.type = "minor"
    release.newVersion = inc(release.oldVersion, "minor")
    clamped.push(release)
  }
  return clamped
}
