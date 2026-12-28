import { describe, it, expect } from "bun:test"
import { clampV0MajorReleases } from "./v0-release-policy"

describe("clampV0MajorReleases", () => {
  it("clamps a 0.x major release to minor and recomputes newVersion", () => {
    const releases = [
      { name: "@kikojs/dom", type: "major", oldVersion: "0.4.5", newVersion: "1.0.0" },
    ]
    const clamped = clampV0MajorReleases(releases)
    expect(clamped).toEqual(releases)
    expect(releases[0]).toMatchObject({ type: "minor", newVersion: "0.5.0" })
  })

  it("leaves 0.x minor and patch releases alone", () => {
    const releases = [
      { name: "@kikojs/hmr", type: "minor", oldVersion: "0.2.1", newVersion: "0.3.0" },
      { name: "@kikojs/signal", type: "patch", oldVersion: "0.1.1", newVersion: "0.1.2" },
    ]
    const copy = releases.map(r => ({ ...r }))
    expect(clampV0MajorReleases(releases)).toEqual([])
    expect(releases).toEqual(copy)
  })

  it("does not clamp a major release once a package is 1.x", () => {
    const releases = [
      { name: "@kikojs/dom", type: "major", oldVersion: "1.2.0", newVersion: "2.0.0" },
    ]
    expect(clampV0MajorReleases(releases)).toEqual([])
    expect(releases[0]).toMatchObject({ type: "major", newVersion: "2.0.0" })
  })

  it("handles a 0.9.x major clamp to 0.10.0", () => {
    const releases = [
      { name: "@kikojs/dom", type: "major", oldVersion: "0.9.9", newVersion: "1.0.0" },
    ]
    clampV0MajorReleases(releases)
    expect(releases[0]).toMatchObject({ type: "minor", newVersion: "0.10.0" })
  })

  it("clamps only 0.x majors in a mixed plan and mutates the plan's own release objects", () => {
    // A changesets release plan mixes major bumps triggered by peer range
    // changes (dom/hmr here) with ordinary minor/patch releases. version-packages
    // logs the returned releases and applyReleasePlan reads the same objects, so
    // the policy must clamp exactly the 0.x majors in place and return references
    // to those plan entries — not clones.
    const releases = [
      { name: "@kikojs/dom", type: "major", oldVersion: "0.5.1", newVersion: "1.0.0" },
      { name: "@kikojs/hmr", type: "major", oldVersion: "0.3.1", newVersion: "1.0.0" },
      { name: "@kikojs/signal", type: "patch", oldVersion: "0.1.3", newVersion: "0.1.4" },
      { name: "@kikojs/router", type: "major", oldVersion: "1.2.0", newVersion: "2.0.0" },
    ]

    const clamped = clampV0MajorReleases(releases)

    expect(clamped).toHaveLength(2)
    expect(clamped[0]).toBe(releases[0])
    expect(clamped[1]).toBe(releases[1])
    expect(releases[0]).toMatchObject({ type: "minor", newVersion: "0.6.0" })
    expect(releases[1]).toMatchObject({ type: "minor", newVersion: "0.4.0" })
    expect(releases[2]).toMatchObject({ type: "patch", newVersion: "0.1.4" })
    expect(releases[3]).toMatchObject({ type: "major", newVersion: "2.0.0" })
  })

  it("handles the 0.0.x boundary and preserves non-release fields", () => {
    const release = {
      name: "@kikojs/dom",
      type: "major",
      oldVersion: "0.0.0",
      newVersion: "1.0.0",
      changesets: ["some-changeset"],
    }

    expect(clampV0MajorReleases([release])).toEqual([release])
    expect(release).toMatchObject({
      type: "minor",
      newVersion: "0.1.0",
      changesets: ["some-changeset"],
    })
  })

  it("returns an empty list for an empty plan", () => {
    expect(clampV0MajorReleases([])).toEqual([])
  })
})
