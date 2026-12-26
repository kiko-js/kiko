import { describe, it, expect } from "bun:test"
import type { RouteComponentProps } from "../src/index"
import {
  defineRoutes,
  useIsActive,
  useMatch,
  type NavPath,
  type PathParams,
  type ResolveNavPath,
  type RouteGuard,
  type RoutePaths,
  type RouteRecord,
} from "../src/index"

// Route table with literal paths — the shape `defineRoutes` preserves.
// NOTE: TS checks component arrow params against the RouteRecord constraint
// (permissive RouteParams) — literal param extraction requires an explicit
// record generic (see `typedRecord` below).
const routes = defineRoutes([
  { path: "/", component: () => document.createTextNode("home") },
  { path: "/about", component: () => document.createTextNode("about") },
  {
    path: "/users/:id",
    component: p => document.createTextNode(p.params.id ?? ""),
    children: [
      { path: "profile", component: () => document.createTextNode("profile") },
      { path: "settings/:tab", component: () => document.createTextNode("settings") },
    ],
  },
] as const)

type Paths = RoutePaths<typeof routes>

// Explicit record generic: params are extracted from the path pattern.
const typedRecord: RouteRecord<"/users/:id/settings/:tab"> = {
  path: "/users/:id/settings/:tab",
  component: p => document.createTextNode(`${p.params.id}/${p.params.tab}`),
}

describe("typed route paths", () => {
  it("defineRoutes returns the routes unchanged", () => {
    expect(routes.length).toBe(3)
    expect(routes[1].path).toBe("/about")
  })

  it("RoutePaths flattens nested children with prefixes", () => {
    const valid: Paths = "/users/:id/settings/:tab"
    expect(valid).toBe("/users/:id/settings/:tab")
  })

  it("PathParams extracts param names from a pattern", () => {
    const params: PathParams<"/users/:id/settings/:tab"> = { id: "42", tab: "profile" }
    expect(params.id).toBe("42")
    expect(params.tab).toBe("profile")
  })

  it("NavPath degrades to string without module augmentation", () => {
    const target: NavPath = "/anything/at/all"
    expect(target).toBe("/anything/at/all")
  })

  it("re-exports useIsActive and useMatch from the barrel", () => {
    expect(typeof useIsActive).toBe("function")
    expect(typeof useMatch).toBe("function")
  })

  it("PathParams strips the optional marker from `:id?`", () => {
    const params: PathParams<"/users/:id?"> = { id: "42" }
    expect(params.id).toBe("42")
    expect("id?" in params).toBe(false)
  })

  it("RoutePaths joins a root route with its children without a double slash", () => {
    const routes = defineRoutes([
      {
        path: "/",
        component: () => document.createTextNode("layout"),
        children: [{ path: "users", component: () => document.createTextNode("users") }],
      },
    ] as const)
    type RootPaths = RoutePaths<typeof routes>
    const users: RootPaths = "/users"
    expect(users).toBe("/users")
  })

  it("ResolveNavPath accepts instantiated paths for param routes", () => {
    type Target = ResolveNavPath<"/users/:id" | "/about">
    const pattern: Target = "/users/:id"
    const instance: Target = "/users/42"
    const plain: Target = "/about"
    expect([pattern, instance, plain]).toEqual(["/users/:id", "/users/42", "/about"])
  })

  it("ResolveNavPath accepts query/hash suffixes and optional segments", () => {
    type Target = ResolveNavPath<"/users/:id" | "/u/:id?">
    const withQuery: Target = "/users/42?tab=x"
    const withHash: Target = "/users/42#top"
    const omitted: Target = "/u"
    const present: Target = "/u/9"
    expect([withQuery, withHash, omitted, present]).toEqual([
      "/users/42?tab=x",
      "/users/42#top",
      "/u",
      "/u/9",
    ])
  })
})

// Compile-time guards: each @ts-expect-error proves the type rejects real misuse.

// Unknown param name on a literal path.
const wrongParamGuard: PathParams<"/users/:id"> = { id: "1" }
// @ts-expect-error "idd" is not a param of /users/:id
wrongParamGuard.idd = "2"

// Explicit-generic record rejects unknown params in the component.
const goodComponentGuard: RouteRecord<"/users/:id/settings/:tab">["component"] = p =>
  document.createTextNode(`${p.params.id}/${p.params.tab}`)
function badComponent(p: RouteComponentProps<{ idd: string }>): Node {
  return document.createTextNode(p.params.idd)
}
// @ts-expect-error component params must match the record's path pattern
const badComponentGuard: RouteRecord<"/users/:id/settings/:tab">["component"] = badComponent

// RoutePaths rejects paths that are not in the table.
const knownPathGuard: Paths = "/about"
// @ts-expect-error "/abot" is not a configured route
const typoPathGuard: Paths = "/abot"

// PathParams on an optional segment must not produce an "id?" key.
const optionalParamsGuard: PathParams<"/users/:id?"> = { id: "1" }
// @ts-expect-error optional marker is stripped from the param key
optionalParamsGuard["id?"] = "2"

// A root route + child must join to "/users", never "//users".
const rootRoutes = defineRoutes([
  {
    path: "/",
    component: () => document.createTextNode("layout"),
    children: [{ path: "users", component: () => document.createTextNode("users") }],
  },
] as const)
const joinedGuard: RoutePaths<typeof rootRoutes> = "/users"
// @ts-expect-error double-slash path is not a valid RoutePaths member
const doubleSlashGuard: RoutePaths<typeof rootRoutes> = "//users"

// Instantiating a typed pattern is allowed; unrelated paths are rejected.
const navPatternGuard: ResolveNavPath<"/users/:id"> = "/users/:id"
const navInstanceGuard: ResolveNavPath<"/users/:id"> = "/users/42"
// @ts-expect-error "/abot" does not match the configured pattern
const navTypoGuard: ResolveNavPath<"/about"> = "/abot"

// Guard results keep accepting runtime-built strings (even when RouterPaths
// narrows NavPath, guards may redirect to a dynamic return URL).
const guardStringGuard: RouteGuard = () => "/login?next=%2Fusers%2F42"
const guardDescriptorGuard: RouteGuard = () => ({ path: "/login" as NavPath })

export {
  typedRecord,
  goodComponentGuard,
  badComponentGuard,
  wrongParamGuard,
  knownPathGuard,
  typoPathGuard,
  optionalParamsGuard,
  joinedGuard,
  doubleSlashGuard,
  navPatternGuard,
  navInstanceGuard,
  navTypoGuard,
  guardStringGuard,
  guardDescriptorGuard,
}
