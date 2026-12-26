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

  it("does not let a parent prefix route shadow a more specific sibling", () => {
    const routes = [
      route("/users", {
        children: [route("new")],
      }),
      route("/users/:id"),
    ]
    expect(matchPaths(routes, "/users/new")).toEqual(["/users", "new"])
    expect(matchPaths(routes, "/users/42")).toEqual(["/users/:id"])
  })

  it("backtracks when a parent's children cannot consume the path", () => {
    const routes = [
      route("/users", {
        children: [route("new")],
      }),
      route("/users/:id"),
    ]
    // /users/42 matches the parent prefix, but its children can't consume
    // "42" — the match must fall back to the sibling /users/:id.
    expect(matchPaths(routes, "/users/42")).toEqual(["/users/:id"])
    // /users/new still goes through the parent's child route.
    expect(matchPaths(routes, "/users/new")).toEqual(["/users", "new"])
  })

  it("prefers a parent with a matching child over a sibling wildcard", () => {
    const routes = [route("/users", { children: [route("*")] }), route("/users/:id")]
    // The parent chain fully consumes the path, so it wins over the
    // lower-specificity sibling parameter route.
    expect(matchPaths(routes, "/users/42")).toEqual(["/users", "*"])
  })

  it("backtracks through nested parent chains", () => {
    const routes = [
      route("/a", {
        children: [
          route("b", {
            children: [route("c")],
          }),
        ],
      }),
      route("/a/b/d"),
    ]
    expect(matchPaths(routes, "/a/b/d")).toEqual(["/a/b/d"])
    expect(matchPaths(routes, "/a/b/c")).toEqual(["/a", "b", "c"])
  })

  it("keeps catch-all fallback when no chain fully consumes the path", () => {
    const routes = [route("/users", { children: [route("new")] }), route("*")]
    expect(matchPaths(routes, "/users/42")).toEqual(["/users", "*"])
    expect(matchPaths(routes, "/users/new")).toEqual(["/users", "new"])
  })

  it("decodes percent-encoded params (space, slash, unicode)", () => {
    const matcher = createMatcher([route("/users/:id")])
    expect(matcher.matchAll("/users/a%20b")[0]?.params).toEqual({ id: "a b" })
    expect(matcher.matchAll("/users/a%2Fb")[0]?.params).toEqual({ id: "a/b" })
    expect(matcher.matchAll("/users/%E7%94%A8%E6%88%B7")[0]?.params).toEqual({ id: "用户" })
  })

  it("falls back to the raw value on malformed percent encoding", () => {
    const matcher = createMatcher([route("/users/:id")])
    expect(matcher.matchAll("/users/100%")[0]?.params).toEqual({ id: "100%" })
    expect(matcher.matchAll("/users/%E0%A4%A")[0]?.params).toEqual({ id: "%E0%A4%A" })
  })
})
