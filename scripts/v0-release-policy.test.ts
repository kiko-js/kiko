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
})
