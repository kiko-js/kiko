import { describe, expect, it } from "bun:test"
import { createDevtools, DEVTOOLS_BASE_PATH, DEVTOOLS_NAME, MCP_PATH } from "../src/index"
import type { Devtools, DevtoolsState, RouteRecord } from "../src/index"

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://localhost${path}`, init)
}

async function call(devtools: Devtools, path: string, init?: RequestInit): Promise<Response> {
  const response = await devtools.handle(request(path, init))
  if (response === null) throw new Error(`expected devtools to handle ${path}`)
  return response
}

async function getJson(
  devtools: Devtools,
  path: string,
): Promise<{ status: number; headers: Headers; body: any }> {
  const response = await call(devtools, path)
  return { status: response.status, headers: response.headers, body: await response.json() }
}

describe("devtools dispatch and HTTP surface", () => {
  it("returns null for non-__kiko requests and near-prefix lookalikes", async () => {
    const devtools = createDevtools()
    expect(await devtools.handle(request("/"))).toBeNull()
    expect(await devtools.handle(request("/about"))).toBeNull()
    expect(await devtools.handle(request("/__kiko-other"))).toBeNull()
    expect(await devtools.handle(request("/__kiko-extra/inspect"))).toBeNull()
    expect(await devtools.handle(request("/api/__kiko/inspect"))).toBeNull()
    expect(await devtools.handle(request("/__kiko/inspect", { method: "POST" }))).not.toBeNull()
  })

  it("returns 404 for the bare prefix and unknown endpoints", async () => {
    const devtools = createDevtools()
    const bare = await call(devtools, DEVTOOLS_BASE_PATH)
    expect(bare.status).toBe(404)
    expect(bare.headers.get("access-control-allow-origin")).toBe("*")
    expect(await bare.json()).toMatchObject({ error: "not_found", path: "/__kiko" })
    const unknown = await call(devtools, "/__kiko/nope")
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toMatchObject({ error: "not_found", path: "/__kiko/nope" })
    const unknownPost = await call(devtools, "/__kiko/nope", { method: "POST" })
    expect(unknownPost.status).toBe(404)
  })

  it("serves GET endpoints with JSON, CORS and no-store headers", async () => {
    const devtools = createDevtools()
    for (const path of [
      "/__kiko/inspect",
      "/__kiko/routes",
      "/__kiko/errors",
      "/__kiko/mismatches",
      "/__kiko/state",
      "/__kiko/health",
    ]) {
      const response = await call(devtools, path)
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toContain("application/json")
      expect(response.headers.get("access-control-allow-origin")).toBe("*")
      expect(response.headers.get("cache-control")).toBe("no-store")
    }
  })

  it("answers OPTIONS preflight, 405 method errors and trailing slashes", async () => {
    const devtools = createDevtools()
    const preflight = await call(devtools, "/__kiko/inspect", { method: "OPTIONS" })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*")
    expect(preflight.headers.get("access-control-allow-methods")).toContain("GET")
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST")
    expect(preflight.headers.get("access-control-allow-headers")).toContain("content-type")
    expect(await preflight.text()).toBe("")

    const mcpPreflight = await call(devtools, MCP_PATH, { method: "OPTIONS" })
    expect(mcpPreflight.status).toBe(204)
    expect(mcpPreflight.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS")

    const wrongMethod = await call(devtools, "/__kiko/routes", { method: "POST" })
    expect(wrongMethod.status).toBe(405)
    expect(wrongMethod.headers.get("allow")).toBe("GET, OPTIONS")
    expect(wrongMethod.headers.get("access-control-allow-origin")).toBe("*")
    expect(await wrongMethod.json()).toMatchObject({
      error: "method_not_allowed",
      allowed: ["GET", "OPTIONS"],
    })

    const mcpGet = await call(devtools, MCP_PATH)
    expect(mcpGet.status).toBe(405)
    expect(mcpGet.headers.get("allow")).toBe("POST, OPTIONS")
    expect(mcpGet.headers.get("access-control-allow-origin")).toBe("*")

    const trailing = await call(devtools, "/__kiko/health/")
    expect(trailing.status).toBe(200)
  })
})

describe("devtools inspect aggregation", () => {
  it("returns name/version/health/routes/errors/mismatches/state", async () => {
    const routes: RouteRecord[] = [{ path: "/", component: () => null }]
    const devtools = createDevtools({ routes, version: "9.9.9" })
    devtools.setState("ssr", { path: "/", status: 200 })
    devtools.recordError(new Error("boom"), { request: "/x", phase: "ssr" })
    devtools.recordMismatch({
      kind: "tag",
      message: "expected <b>",
      path: "main",
      position: { index: 1, total: 2 },
      expected: "<b>",
      found: "div",
      recovered: true,
      strict: false,
    })
    const { status, headers, body } = await getJson(devtools, "/__kiko/inspect")
    expect(status).toBe(200)
    expect(headers.get("content-type")).toContain("application/json")
    expect(headers.get("access-control-allow-origin")).toBe("*")
    expect(Object.keys(body).sort()).toEqual([
      "errors",
      "health",
      "mismatches",
      "name",
      "routes",
      "state",
      "version",
    ])
    expect(body.name).toBe(DEVTOOLS_NAME)
    expect(body.name).toBe("kiko-devtools")
    expect(body.version).toBe("9.9.9")
    expect(body.routes).toHaveLength(1)
    expect(body.routes[0]).toMatchObject({ id: "/", path: "/", fullPath: "/" })
    expect(body.routes[0].flags).toEqual({
      component: true,
      loader: false,
      action: false,
      head: false,
      errorComponent: false,
      keepAlive: false,
      beforeEnter: false,
      beforeLeave: false,
      redirect: false,
    })
    expect(body.errors).toHaveLength(1)
    expect(body.errors[0]).toMatchObject({
      id: 1,
      name: "Error",
      message: "boom",
      request: "/x",
      phase: "ssr",
    })
    expect(body.errors[0].meta).toMatchObject({ request: "/x", phase: "ssr" })
    expect(body.errors[0].stack).toContain("boom")
    expect(Number.isNaN(Date.parse(body.errors[0].timestamp))).toBe(false)
    expect(body.mismatches).toHaveLength(1)
    expect(body.mismatches[0]).toMatchObject({
      kind: "tag",
      message: "expected <b>",
      path: "main",
      position: { index: 1, total: 2 },
      expected: "<b>",
      found: "div",
      recovered: true,
      strict: false,
    })
    expect(body.state).toEqual({ ssr: { path: "/", status: 200 } })
    expect(body.health).toMatchObject({
      status: "error",
      version: "9.9.9",
      errors: 1,
      mismatches: 1,
      routes: 1,
      buildErrors: 0,
      stateKeys: ["ssr"],
    })
    expect(body.health.uptimeMs).toBeGreaterThanOrEqual(0)
    expect(typeof body.health.startedAt).toBe("string")
  })

  it("serves individual endpoints consistently with the instance getters", async () => {
    const devtools = createDevtools({
      routes: [{ path: "/a" }, { path: "/b", children: [{ path: "c" }] }],
    })
    devtools.setState("ssr", { path: "/a", status: 200 })
    devtools.recordError("oops", { phase: "client" })
    devtools.recordMismatch("raw mismatch")

    expect((await getJson(devtools, "/__kiko/routes")).body).toEqual({
      routes: devtools.getRoutes(),
    })
    expect((await getJson(devtools, "/__kiko/errors")).body).toEqual({
      errors: devtools.getErrors(),
    })
    expect((await getJson(devtools, "/__kiko/mismatches")).body).toEqual({
      mismatches: devtools.getMismatches(),
    })
    expect((await getJson(devtools, "/__kiko/state")).body).toEqual({ state: devtools.getState() })
    const health = (await getJson(devtools, "/__kiko/health")).body.health
    expect(health).toMatchObject({
      status: "error",
      errors: 1,
      mismatches: 1,
      routes: 3,
      stateKeys: ["ssr"],
    })
  })
})

describe("devtools routes serialization", () => {
  it("serializes nested routes with flags, ids, full paths and no function bodies", async () => {
    const component = () => "COMPONENT_BODY_SECRET"
    const loader = () => "LOADER_BODY_SECRET"
    const action = () => "ACTION_BODY_SECRET"
    const head = () => ({ title: "HEAD_BODY_SECRET" })
    const errorComponent = () => "ERROR_BODY_SECRET"
    const beforeEnter = () => "BEFORE_ENTER_SECRET"
    const beforeLeave = () => "BEFORE_LEAVE_SECRET"
    const redirect = () => "REDIRECT_SECRET"
    const routes: RouteRecord[] = [
      {
        path: "/",
        component,
        meta: { title: "home", fn: () => "META_FUNCTION_BODY" },
        children: [
          {
            path: "users",
            component,
            loader,
            head,
            keepAlive: true,
            children: [
              {
                path: ":id",
                id: "user-detail",
                component,
                action,
                errorComponent,
              },
            ],
          },
          { path: "about" },
        ],
      },
      { path: "*", component },
      { path: "/admin", beforeEnter, beforeLeave, redirect, status: 403 },
      { path: "/keepalive-off", keepAlive: false },
    ]
    const devtools = createDevtools({ routes })
    const { body } = await getJson(devtools, "/__kiko/routes")
    expect(body.routes).toHaveLength(4)

    const home = body.routes[0]
    expect(home).toMatchObject({
      id: "/",
      path: "/",
      fullPath: "/",
      flags: { component: true, loader: false, action: false, head: false },
    })
    expect(home.meta).toEqual({ title: "home", fn: "[Function]" })
    expect(home.children).toHaveLength(2)

    const users = home.children[0]
    expect(users).toMatchObject({
      id: "/users",
      path: "users",
      fullPath: "/users",
      flags: {
        component: true,
        loader: true,
        action: false,
        head: true,
        errorComponent: false,
        keepAlive: true,
      },
    })

    const detail = users.children[0]
    expect(detail).toMatchObject({
      id: "user-detail",
      path: ":id",
      fullPath: "/users/:id",
      flags: {
        component: true,
        loader: false,
        action: true,
        head: false,
        errorComponent: true,
      },
    })
    expect(home.children[1]).toMatchObject({ id: "/about", fullPath: "/about" })
    expect(body.routes[1]).toMatchObject({ id: "*", path: "*", fullPath: "*" })
    expect(body.routes[2]).toMatchObject({
      id: "/admin",
      status: 403,
      flags: { beforeEnter: true, beforeLeave: true, redirect: true },
    })
    expect(body.routes[3].flags.keepAlive).toBe(false)

    const raw = JSON.stringify(body)
    expect(raw).not.toContain("BODY_SECRET")
    expect(raw).not.toContain("FUNCTION_BODY")
    expect(raw).not.toContain("SECRET")
    expect(raw).toContain("[Function]")
  })

  it("normalizes nested full paths and absolute child paths", () => {
    const devtools = createDevtools({
      routes: [
        {
          path: "/parent/",
          children: [{ path: "child/" }, { path: "/absolute/" }, { path: "*" }],
        },
        { path: "", id: "empty" },
      ],
    })
    const routes = devtools.getRoutes()
    expect(routes[0]).toMatchObject({ id: "/parent", fullPath: "/parent" })
    expect(routes[0]?.children.map(child => child.fullPath)).toEqual([
      "/parent/child",
      "/absolute",
      "/parent/*",
    ])
    expect(routes[1]).toMatchObject({ id: "empty", path: "", fullPath: "/" })
  })

  it("accepts router-like route records structurally", () => {
    type RouterLikeRecord = {
      path: string
      component?: (props: { params: Record<string, string> }) => unknown
      loader?: (ctx: { params: Record<string, string> }) => unknown
      head?: { title: string } | ((ctx: { data: unknown }) => unknown)
      keepAlive?: boolean | { max?: number }
      meta?: { requiresAuth: boolean }
      children?: readonly RouterLikeRecord[]
    }
    const routerLike: RouterLikeRecord[] = [
      {
        path: "/x",
        component: () => "ok",
        loader: async () => ({ a: 1 }),
        head: { title: "X" },
        keepAlive: true,
        meta: { requiresAuth: true },
        children: [{ path: "y", component: () => "y" }],
      },
    ]
    const devtools = createDevtools({ routes: () => routerLike })
    const serialized = devtools.getRoutes()
    expect(serialized[0]?.flags).toMatchObject({
      component: true,
      loader: true,
      head: true,
      keepAlive: true,
    })
    expect(serialized[0]?.children[0]?.fullPath).toBe("/x/y")
    expect(serialized[0]?.meta).toEqual({ requiresAuth: true })
  })

  it("skips malformed route entries and supports setRoutes overriding the source", async () => {
    let calls = 0
    const devtools = createDevtools({
      routes: () => {
        calls++
        return (calls === 1 ? [{ path: "/a" }] : [{ path: "/b" }]) as RouteRecord[]
      },
    })
    expect((await getJson(devtools, "/__kiko/routes")).body.routes.map((r: any) => r.path)).toEqual(
      ["/a"],
    )
    expect(devtools.getRoutes().map(route => route.path)).toEqual(["/b"])
    expect(calls).toBe(2)

    devtools.setRoutes([
      { path: "/c", children: [{ path: "d" }] },
      null as unknown as RouteRecord,
      42 as unknown as RouteRecord,
      { nope: true } as unknown as RouteRecord,
    ])
    expect(devtools.getRoutes().map(route => route.path)).toEqual(["/c"])
    expect(devtools.getRoutes()[0]?.children).toHaveLength(1)
    expect(devtools.getRoutes()[0]?.children[0]?.fullPath).toBe("/c/d")
    expect(calls).toBe(2)

    devtools.setRoutes(() => [{ path: "/dynamic" }])
    expect(devtools.getRoutes()[0]?.id).toBe("/dynamic")
  })

  it("keeps introspection available when a route source throws and falls back to the last good table", async () => {
    const failing = createDevtools({
      routes: () => {
        throw new Error("route boom")
      },
    })
    const { status, body } = await getJson(failing, "/__kiko/inspect")
    expect(status).toBe(200)
    expect(body.routes).toEqual([])
    expect(body.errors).toHaveLength(1)
    expect(body.errors[0]).toMatchObject({ phase: "devtools", message: "route boom" })
    expect(body.health.status).toBe("error")

    let fail = false
    const flaky = createDevtools({
      routes: () => {
        if (fail) throw new Error("late boom")
        return [{ path: "/stable" }]
      },
    })
    expect(flaky.getRoutes()[0]?.path).toBe("/stable")
    fail = true
    expect(flaky.getRoutes()[0]?.path).toBe("/stable")
    expect(flaky.getErrors()[0]?.message).toBe("late boom")
  })
})

describe("devtools error recording", () => {
  it("records Error, string, object and primitive errors with timestamps, stacks, meta and sequence ids", () => {
    const devtools = createDevtools()
    const error = new Error("boom")
    devtools.recordError(error, { request: "/users", phase: "loader", route: "/users" })
    devtools.recordError("plain failure", { phase: "client" })
    devtools.recordError({
      message: "object failure",
      stack: "object failure\n    at a\n    at b",
      kind: "build",
    })
    devtools.recordError(123)

    const errors = devtools.getErrors()
    expect(errors).toHaveLength(4)
    expect(errors.map(entry => entry.id)).toEqual([1, 2, 3, 4])
    const first = errors[0]!
    expect(first).toMatchObject({
      name: "Error",
      message: "boom",
      request: "/users",
      phase: "loader",
    })
    expect(first.meta).toMatchObject({
      request: "/users",
      phase: "loader",
      route: "/users",
    })
    expect(first.stack).toContain("boom")
    expect(new Date(first.timestamp).toISOString()).toBe(first.timestamp)

    expect(errors[1]).toMatchObject({
      name: "Error",
      message: "plain failure",
      phase: "client",
    })
    expect(errors[1]?.stack).toBeUndefined()
    expect(errors[2]).toMatchObject({
      name: "Error",
      message: "object failure",
      kind: "build",
      stack: "object failure\n    at a\n    at b",
    })
    expect(errors[3]?.message).toBe("123")
    expect(errors[3]?.meta).toBeUndefined()
  })

  it("trims long stacks to 12 lines and 2000 characters", () => {
    const devtools = createDevtools()
    const frames = Array.from(
      { length: 40 },
      (_, index) => `    at fn${index} (/app/src/file${index}.ts:${index + 1}:${index + 2})`,
    )
    const deep = new Error("deep")
    deep.stack = ["Error: deep", ...frames].join("\n")
    devtools.recordError(deep)
    const stack = devtools.getErrors()[0]!.stack!
    expect(stack.startsWith("Error: deep")).toBe(true)
    expect(stack).toContain("more frames")
    expect(stack.split("\n").length).toBeLessThanOrEqual(13)
    expect(stack.length).toBeLessThanOrEqual(2000)

    const wide = new Error("wide")
    wide.stack = "Error: wide\n" + "x".repeat(10000)
    devtools.recordError(wide)
    const wideStack = devtools.getErrors()[1]!.stack!
    expect(wideStack.length).toBeLessThanOrEqual(2000)
    expect(wideStack.endsWith("…")).toBe(true)
  })

  it("keeps only the newest maxErrors entries and defaults to 50", () => {
    const limited = createDevtools({ maxErrors: 3 })
    for (let index = 1; index <= 5; index++) limited.recordError(`err-${index}`)
    expect(limited.getErrors().map(entry => entry.message)).toEqual(["err-3", "err-4", "err-5"])
    expect(limited.getErrors().map(entry => entry.id)).toEqual([3, 4, 5])

    const defaults = createDevtools()
    for (let index = 0; index < 60; index++) defaults.recordError(`e${index}`)
    expect(defaults.getErrors()).toHaveLength(50)
    expect(defaults.getErrors()[0]?.message).toBe("e10")
    expect(defaults.getErrors()[49]?.message).toBe("e59")

    const disabled = createDevtools({ maxErrors: 0 })
    disabled.recordError("x")
    expect(disabled.getErrors()).toEqual([])
    expect(disabled.getHealth().errors).toBe(0)
  })

  it("never throws on hostile values and keeps endpoint JSON serializable", async () => {
    const devtools = createDevtools()
    const cyclic: any = { name: "Cycle" }
    cyclic.self = cyclic
    cyclic.fn = () => "SECRET_FN_BODY"
    cyclic.big = 10n
    cyclic.sym = Symbol("s")
    const throwing = {
      get message(): string {
        throw new Error("getter boom")
      },
    }
    const meta: any = { phase: "ssr", meta: cyclic }
    meta.fn = () => "META_SECRET"

    expect(() => devtools.recordError(cyclic, meta)).not.toThrow()
    devtools.recordError(throwing)
    devtools.recordError(Symbol("oops"))
    devtools.recordError(undefined)
    devtools.recordError(null)

    const { body } = await getJson(devtools, "/__kiko/errors")
    expect(body.errors).toHaveLength(5)
    expect(body.errors[0].message).toContain("[Circular]")
    expect(body.errors[0].meta.fn).toBe("[Function]")
    expect(body.errors[0].meta.meta.self).toBe("[Circular]")
    expect(body.errors[1].message).toContain("Unreadable")
    expect(body.errors[2].message).toBe("Symbol(oops)")
    expect(body.errors[3].message).toBe("undefined")
    expect(body.errors[4].message).toBe("null")
    const raw = JSON.stringify(body)
    expect(raw).not.toContain("SECRET_FN_BODY")
    expect(raw).not.toContain("META_SECRET")
  })

  it("sanitizes meta functions, cycles and DOM-like nodes without leaking bodies", async () => {
    const devtools = createDevtools()
    const meta: any = {
      request: "/x",
      phase: "ssr",
      nested: {
        fn: () => "NESTED_SECRET",
        node: {
          nodeName: "DIV",
          nodeType: 1,
          tagName: "DIV",
          textContent: "hi",
          childNodes: [1, 2],
        },
      },
    }
    meta.nested.self = meta.nested
    devtools.recordError(new Error("x"), meta)
    const { body } = await getJson(devtools, "/__kiko/errors")
    expect(body.errors[0].meta.nested.fn).toBe("[Function]")
    expect(body.errors[0].meta.nested.node).toEqual({
      nodeName: "DIV",
      tagName: "DIV",
      textContent: "hi",
    })
    expect(body.errors[0].meta.nested.self).toBe("[Circular]")
    const raw = JSON.stringify(body)
    expect(raw).not.toContain("NESTED_SECRET")
    expect(raw).not.toContain("childNodes")
  })
})

describe("devtools mismatch recording", () => {
  it("records structured HydrateMismatch and arbitrary values safely", () => {
    const devtools = createDevtools()
    devtools.recordMismatch({
      kind: "tag",
      message: "expected <b>, found <div>",
      path: "main>ul",
      position: { index: 2, total: 5 },
      expected: "<b>",
      found: "div",
      node: {
        nodeName: "DIV",
        nodeType: 1,
        tagName: "DIV",
        textContent: "hello",
        childNodes: [1, 2],
      },
      recovered: false,
      strict: false,
      extra: { fn: () => "MISMATCH_SECRET" },
    })
    devtools.recordMismatch({ foo: "bar" })
    devtools.recordMismatch("raw mismatch")
    devtools.recordMismatch(42)

    const mismatches = devtools.getMismatches()
    expect(mismatches).toHaveLength(4)
    const first = mismatches[0]!
    expect(first).toMatchObject({
      kind: "tag",
      message: "expected <b>, found <div>",
      path: "main>ul",
      position: { index: 2, total: 5 },
      expected: "<b>",
      found: "div",
      recovered: false,
      strict: false,
    })
    expect(first.node).toEqual({
      nodeName: "DIV",
      tagName: "DIV",
      textContent: "hello",
    })
    expect((first.extra as any).fn).toBe("[Function]")
    expect(new Date(first.timestamp).toISOString()).toBe(first.timestamp)
    expect(mismatches[1]).toMatchObject({ value: { foo: "bar" } })
    expect(mismatches[2]).toMatchObject({ message: "raw mismatch" })
    expect(mismatches[3]).toMatchObject({ value: 42 })
    const raw = JSON.stringify(mismatches)
    expect(raw).not.toContain("MISMATCH_SECRET")
    expect(raw).not.toContain("childNodes")
  })

  it("keeps only the newest maxMismatches entries and defaults to 50", () => {
    const limited = createDevtools({ maxMismatches: 2 })
    for (let index = 0; index < 4; index++) limited.recordMismatch(`m${index}`)
    expect(limited.getMismatches().map(record => record.message)).toEqual(["m2", "m3"])

    const defaults = createDevtools()
    for (let index = 0; index < 60; index++) defaults.recordMismatch(`m${index}`)
    expect(defaults.getMismatches()).toHaveLength(50)
    expect(defaults.getMismatches()[0]?.message).toBe("m10")
    expect(defaults.getMismatches()[49]?.message).toBe("m59")

    const disabled = createDevtools({ maxMismatches: 0 })
    disabled.recordMismatch("x")
    expect(disabled.getMismatches()).toEqual([])
    expect(disabled.getHealth().mismatches).toBe(0)
  })

  it("preserves null positions and omits positions that were not supplied", () => {
    const devtools = createDevtools()
    devtools.recordMismatch({ kind: "text", message: "x", position: null })
    devtools.recordMismatch({ kind: "text", message: "y" })
    const [withNull, withoutPosition] = devtools.getMismatches()
    expect(withNull?.position).toBeNull()
    expect(Object.prototype.hasOwnProperty.call(withoutPosition, "position")).toBe(false)
  })
})

describe("devtools state and health", () => {
  it("stores state sanitized and transitions health status", async () => {
    const devtools = createDevtools()
    const initial = devtools.getHealth()
    expect(initial).toMatchObject({
      status: "ok",
      version: "0.1.0",
      errors: 0,
      mismatches: 0,
      routes: 0,
      buildErrors: 0,
      stateKeys: [],
    })
    expect(initial.uptimeMs).toBeGreaterThanOrEqual(0)

    devtools.setState("ssr", { path: "/", status: 200 })
    devtools.setState("signalGraph", { nodes: [{ id: "s1" }], fn: () => "SIGNAL_SECRET" })
    expect(Object.keys(devtools.getState()).sort()).toEqual(["signalGraph", "ssr"])
    expect(devtools.getState()).toEqual({
      ssr: { path: "/", status: 200 },
      signalGraph: { nodes: [{ id: "s1" }], fn: "[Function]" },
    })
    expect(devtools.getHealth()).toMatchObject({
      status: "ok",
      stateKeys: ["signalGraph", "ssr"],
    })

    devtools.recordMismatch({ kind: "text", message: "m" })
    expect(devtools.getHealth().status).toBe("degraded")

    devtools.setState("buildErrors", [{ message: "bad build" }])
    expect(devtools.getHealth()).toMatchObject({
      status: "error",
      buildErrors: 1,
      errors: 0,
      mismatches: 1,
    })

    const { body } = await getJson(devtools, "/__kiko/health")
    expect(body.health).toMatchObject({
      status: "error",
      errors: 0,
      mismatches: 1,
      routes: 0,
      buildErrors: 1,
      stateKeys: ["buildErrors", "signalGraph", "ssr"],
    })
    const stateBody = (await getJson(devtools, "/__kiko/state")).body
    expect(stateBody).toEqual({ state: devtools.getState() })
    expect(JSON.stringify(stateBody)).not.toContain("SIGNAL_SECRET")
  })

  it("counts buildErrors from arrays, { errors } and numbers", () => {
    const cases: Array<[unknown, number]> = [
      [[{ message: "a" }], 1],
      [{ errors: [{}, {}] }, 2],
      [{ count: 4 }, 4],
      [3, 3],
      [{}, 0],
      [null, 0],
    ]
    for (const [value, expected] of cases) {
      const devtools = createDevtools()
      devtools.setState("buildErrors", value)
      expect(devtools.getHealth().buildErrors).toBe(expected)
      expect(devtools.getHealth().status).toBe(expected > 0 ? "error" : "ok")
    }
  })

  it("does not pollute prototypes via __proto__ state keys", () => {
    const devtools = createDevtools()
    devtools.setState("__proto__", { polluted: true })
    expect(({} as any).polluted).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(devtools.getState(), "__proto__")).toBe(true)
    expect((devtools.getState() as any)["__proto__"]).toEqual({ polluted: true })
    devtools.setState("", "ignored")
    expect(devtools.getState()).not.toHaveProperty("")
  })

  it("tracks route count and state keys in snapshot health", () => {
    const state: DevtoolsState = { ssr: { status: 200 } }
    const devtools = createDevtools({
      routes: [{ path: "/", children: [{ path: "a" }, { path: "b" }] }],
      version: "custom",
    })
    for (const [key, value] of Object.entries(state)) devtools.setState(key, value)
    const snapshot = devtools.snapshot()
    expect(snapshot.name).toBe(DEVTOOLS_NAME)
    expect(snapshot.version).toBe("custom")
    expect(snapshot.health).toMatchObject({
      status: "ok",
      version: "custom",
      routes: 3,
      stateKeys: ["ssr"],
    })
    expect(snapshot.state).toEqual({ ssr: { status: 200 } })
  })
})
