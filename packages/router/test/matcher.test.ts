import { describe, expect, it } from "bun:test"
import { createMatcher } from "../src/matcher"
import type { RouteRecord } from "../src/types"

const route = (path: string, extra: Partial<RouteRecord> = {}): RouteRecord => ({ path, ...extra })

function matchPaths(routes: RouteRecord[], path: string): string[] {
  return createMatcher(routes)
    .matchAll(path)
    .map(match => match.route.path)
}

describe("matcher specificity", () => {
  it("prefers static segments over params regardless of declaration order", () => {
    expect(matchPaths([route("/:slug"), route("/about")], "/about")).toEqual(["/about"])
    expect(matchPaths([route("/about"), route("/:slug")], "/about")).toEqual(["/about"])
    expect(matchPaths([route("/users/:id"), route("/users/new")], "/users/new")).toEqual([
      "/users/new",
    ])
  })

  it("keeps the declared order for equally specific routes", () => {
    expect(matchPaths([route("/:a"), route("/:b")], "/x")).toEqual(["/:a"])
    expect(matchPaths([route("/:b"), route("/:a")], "/x")).toEqual(["/:b"])
  })

  it("puts wildcards last even when declared first", () => {
    const routes = [route("*"), route("/about"), route("/:slug")]
    expect(matchPaths(routes, "/about")).toEqual(["/about"])
    // 单段 `/:slug` 仍然比 `*` 更具体；通配只兜底完全无匹配的路径。
    expect(matchPaths(routes, "/missing")).toEqual(["/:slug"])
    expect(matchPaths([route("*"), route("/about")], "/missing")).toEqual(["*"])
  })

  it("sorts nested route layers by specificity", () => {
    const routes = [
      route("/users", {
        children: [route(":id"), route("new")],
      }),
    ]
    expect(matchPaths(routes, "/users/new")).toEqual(["/users", "new"])
    expect(matchPaths(routes, "/users/42")).toEqual(["/users", ":id"])
  })

  it("matches optional params with and without the segment", () => {
    const matcher = createMatcher([route("/u/:id?")])
    expect(matcher.matchAll("/u").map(match => match.params)).toEqual([{}])
    expect(matcher.matchAll("/u/").map(match => match.params)).toEqual([{}])
    expect(matcher.matchAll("/u/42").map(match => match.params)).toEqual([{ id: "42" }])
  })

  it("supports optional params in the middle of a route", () => {
    const matcher = createMatcher([route("/a/:x?/b")])
    expect(matcher.matchAll("/a/b").length).toBe(1)
    expect(matcher.matchAll("/a/1/b").map(match => match.params)).toEqual([{ x: "1" }])
  })

  it("prefers an exact static route over an optional param route", () => {
    expect(matchPaths([route("/u/:id?"), route("/u/new")], "/u/new")).toEqual(["/u/new"])
    expect(matchPaths([route("/u/:id?"), route("/u")], "/u")).toEqual(["/u"])
    expect(matchPaths([route("/:id?"), route("/")], "/")).toEqual(["/"])
  })

  it("handles root and trailing slashes", () => {
    expect(matchPaths([route("/")], "/")).toEqual(["/"])
    expect(matchPaths([route("/about")], "/about/")).toEqual(["/about"])
  })
})
