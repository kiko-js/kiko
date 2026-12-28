import { describe, it, expect } from "bun:test"
import {
  defineRoutes,
  useIsActive,
  useMatch,
  type NavPath,
  type PathParams,
  type ResolveNavPath,
  type RouteComponentProps,
  type RouteGuard,
  type RoutePaths,
  type RouteRecord,
} from "../src/index"
import { createRouter } from "../src/router"
import { createMemoryHistory } from "../src/history"
import { withFrame } from "../src/context"
import { isActivePath } from "../src/components"

// Route table with literal paths — the shape `defineRoutes` preserves.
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
  it("defineRoutes preserves the declared route table at runtime (order + paths)", () => {
    expect(routes.map(r => r.path)).toEqual(["/", "/about", "/users/:id"])
    expect(routes[2]!.children?.map(r => r.path)).toEqual(["profile", "settings/:tab"])
  })

  it("RoutePaths flattens nested children with prefixes", () => {
    // The compile-time assignment is the assertion. The same flattened pattern
    // is then resolved against a live router to prove type and runtime agree.
    const target: Paths = "/users/:id/settings/:tab"
    const router = createRouter({
      history: createMemoryHistory("/users/42/settings/billing"),
      routes: [...routes],
    })
    expect(router.matched.get().map(m => m.route.path)).toEqual(["/users/:id", "settings/:tab"])
    // The flattened union member ends in the child route's own path.
    expect(target.endsWith(router.currentRoute.get()?.path ?? "")).toBe(true)
    router.dispose()
  })

  it("PathParams extracts param names from a pattern and matches a real navigation", async () => {
    const params: PathParams<"/users/:id/settings/:tab"> = { id: "42", tab: "profile" }
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [...routes],
    })
    await router.ready
    await router.navigate(`/users/${params.id}/settings/${params.tab}`)
    expect(router.params.get()).toEqual({ id: "42", tab: "profile" })
    expect(router.currentRoute.get()?.path).toBe("settings/:tab")
    router.dispose()
  })

  it("NavPath degrades to string without module augmentation and still navigates", async () => {
    const target: NavPath = "/anything/at/all"
    const router = createRouter({
      history: createMemoryHistory("/"),
      routes: [{ path: "*", component: () => document.createTextNode("404") }],
    })
    await router.ready
    await router.navigate(target)
    expect(router.location.get().path).toBe("/anything/at/all")
    expect(router.currentRoute.get()?.path).toBe("*")
    router.dispose()
  })

  it("barrel exports useIsActive/useMatch and they observe a live router", () => {
    const router = createRouter({
      history: createMemoryHistory("/users/42"),
      routes: [...routes],
    })
    const active = withFrame({ router, depth: 0 }, () => useIsActive("/users"))
    const match = withFrame({ router, depth: 0 }, () => useMatch("/users/:id"))
    expect(active.get()).toBe(true)
    expect(match.get()).toEqual({ id: "42" })
    router.dispose()
  })

  it("PathParams strips the optional marker from `:id?` and the route accepts both forms", async () => {
    // `{ id: "42" }` type-checks while `{ "id?": ... }` does not (see guard
    // below); at runtime the optional segment can be present or omitted.
    const params: PathParams<"/users/:id?"> = { id: "42" }
    const router = createRouter({
      history: createMemoryHistory("/users/42"),
      routes: [{ path: "/users/:id?", component: () => document.createTextNode("u") }],
    })
    await router.ready
    expect(router.params.get()).toEqual({ id: params.id })
    await router.navigate("/users")
    expect(router.location.get().path).toBe("/users")
    expect(router.params.get()).toEqual({})
    router.dispose()
  })

  it("RoutePaths joins a root route with its children without a double slash", async () => {
    const rootRoutes = defineRoutes([
      {
        path: "/",
        component: () => document.createTextNode("layout"),
        children: [{ path: "users", component: () => document.createTextNode("users") }],
      },
    ] as const)
    type RootPaths = RoutePaths<typeof rootRoutes>
    const users: RootPaths = "/users"
    const router = createRouter({
      history: createMemoryHistory("/users"),
      routes: [...rootRoutes],
    })
    expect(router.matched.get().map(m => m.route.path)).toEqual(["/", "users"])
    expect(users).toBe("/users")
    router.dispose()
  })

  it("ResolveNavPath accepts instantiated paths, query/hash suffixes and optional segments", async () => {
    type Target = ResolveNavPath<"/users/:id" | "/u/:id?">
    const pattern: Target = "/users/:id"
    const instance: Target = "/users/42"
    const withQuery: Target = "/users/42?tab=x"
    const withHash: Target = "/users/42#top"
    const omitted: Target = "/u"
    const present: Target = "/u/9"

    const router = createRouter({
      history: createMemoryHistory("/users/42"),
      routes: [
        { path: "/users/:id", component: () => document.createTextNode("user") },
        { path: "/u/:id?", component: () => document.createTextNode("opt") },
      ],
    })
    // Real navigation accepts each concrete target and resolves the right chain.
    await router.navigate(instance as NavPath)
    expect(router.currentRoute.get()?.path).toBe("/users/:id")
    await router.navigate(withQuery as NavPath)
    expect(router.query.get().tab).toBe("x")
    await router.navigate(withHash as NavPath)
    expect(router.location.get().hash).toBe("top")
    await router.navigate(omitted as NavPath)
    expect(router.currentRoute.get()?.path).toBe("/u/:id?")
    expect(router.params.get()).toEqual({})
    await router.navigate(present as NavPath)
    expect(router.params.get()).toEqual({ id: "9" })
    // The pattern literal itself resolves as the dynamic-route identity.
    await router.navigate(pattern as NavPath)
    expect(router.currentRoute.get()?.path).toBe("/users/:id")
    router.dispose()
  })

  it("isActivePath matches segments, not string prefixes", () => {
    // The typed `to="/users"` link must not light up on "/users-archive" or
    // "/usersettings": a user-visible bug class, not just a helper detail.
    expect(isActivePath("/users/42", "/users", false)).toBe(true)
    expect(isActivePath("/users", "/users", false)).toBe(true)
    expect(isActivePath("/users-archive", "/users", false)).toBe(false)
    expect(isActivePath("/usersettings", "/users", false)).toBe(false)
    expect(isActivePath("/users/archive", "/users", true)).toBe(false)
    expect(isActivePath("/", "/", false)).toBe(true)
    expect(isActivePath("/anything", "/", false)).toBe(true)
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
