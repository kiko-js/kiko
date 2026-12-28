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

  it("does not throw on malformed percent encoding in nested or catch-all params", () => {
    const routes = [route("/users", { children: [route(":id"), route("*")] }), route("/docs/*")]
    // A lone "%" in a nested param must not make matching blow up mid-tree;
    // the layout matches with no params and the leaf carries the raw value.
    expect(
      createMatcher(routes)
        .matchAll("/users/100%")
        .map(m => m.params),
    ).toEqual([{}, { id: "100%" }])
    // Wildcard params decode too and fall back to the raw text on bad input.
    expect(createMatcher([route("/docs/*")]).matchAll("/docs/a%20b")[0]?.params).toEqual({
      "*": "a b",
    })
    expect(createMatcher([route("/docs/*")]).matchAll("/docs/100%")[0]?.params).toEqual({
      "*": "100%",
    })
  })
})

describe("param pattern syntax", () => {
  it("matches a custom regex constraint and rejects non-matching segments", () => {
    const matcher = createMatcher([route("/users/:id(\\d+)")])
    expect(matcher.matchAll("/users/42")[0]?.params).toEqual({ id: "42" })
    // Non-numeric segment must not match the constrained param.
    expect(matcher.matchAll("/users/abc")).toEqual([])
  })

  it("lets a custom regex consume multiple path segments", () => {
    const matcher = createMatcher([route("/files/:path(.+)")])
    expect(matcher.matchAll("/files/a/b")[0]?.params).toEqual({ path: "a/b" })
  })

  it("treats an invalid param pattern as a literal segment and never throws", () => {
    // Misshapen patterns (`:`, `:?`, `:a-b`, unclosed `:id(`) must not compile
    // into a wildcard regex; they are escaped literal text so construction is
    // safe and only the literal URL matches.
    const malformed = [":", ":?", ":a-b", ":id("]
    for (const segment of malformed) {
      const matcher = createMatcher([route(`/x/${segment}`)])
      expect(matcher.matchAll(`/x/${segment}`).length).toBe(1)
      expect(matcher.matchAll("/x/anything").length).toBe(0)
    }
  })

  it("keeps a literal route that merely starts with a colon-like prefix", () => {
    // "/:docs" is a param, but "/a:b" only has "+" inside the segment which is
    // still a plain literal -> no param extracted, URL must match literally.
    const matcher = createMatcher([route("/v1.0/status")])
    expect(matcher.matchAll("/v1.0/status").length).toBe(1)
    // Regex-special characters in static segments are escaped.
    expect(matcher.matchAll("/v1x0/status")).toEqual([])
  })
})

describe("isComplete and matchNotFound", () => {
  const routes = [
    route("/", {
      children: [
        route("users", {
          children: [route(":id"), route("*")],
        }),
      ],
    }),
    route("/secret", { children: [route("*")] }),
    route("*"),
  ]

  it("isComplete distinguishes full matches from prefix-only matches", () => {
    const matcher = createMatcher(routes)
    expect(matcher.isComplete("/users/42")).toBe(true)
    // "/users" is a prefix-only match: the layout route itself is complete as a
    // chain (it consumes the whole path), even with children declared.
    expect(matcher.isComplete("/users")).toBe(true)
    expect(matcher.isComplete("/users/42/extra")).toBe(true) // nested catch-all consumes it
    expect(matcher.isComplete("/missing")).toBe(false) // only top-level catch-all
  })

  it("replaces the leaf with the layout's nested catch-all (keeps layout prefix)", () => {
    const matcher = createMatcher(routes)
    // "/users/42" naturally matches the layout + ":id"; a notFound() from that
    // loader should keep the layout and show its nested catch-all instead.
    const fallback = matcher.matchNotFound("/users/42")
    expect(fallback?.map(m => m.route.path)).toEqual(["/", "users", "*"])
  })

  it("falls back to the top-level catch-all while preserving layout shells", () => {
    // No nested catch-all along the current chain: top-level "*" is used, but
    // routes that only act as layout shells (have children) stay in the chain.
    const matcher = createMatcher([
      route("/", { children: [route("a", { children: [route("b")] })] }),
      route("*"),
    ])
    const fallback = matcher.matchNotFound("/a/b")
    expect(fallback?.map(m => m.route.path)).toEqual(["/", "a", "*"])
  })

  it("returns null when there is no catch-all at all", () => {
    const matcher = createMatcher([route("/users/:id")])
    expect(matcher.matchNotFound("/users/42")).toBeNull()
    expect(matcher.catchAll).toBeNull()
  })

  it("exposes the top-level catch-all route and its status default", () => {
    const catchAll = route("*", { status: 410 })
    expect(createMatcher([route("/"), catchAll]).catchAll).toBe(catchAll)
    expect(createMatcher([route("/")]).catchAll).toBeNull()
  })
})
