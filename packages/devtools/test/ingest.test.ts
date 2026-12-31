import { describe, expect, it } from "bun:test"
import { createDevtools, ERRORS_PATH, MAX_REPORT_BODY_BYTES, MISMATCHES_PATH } from "../src/index"
import type { Devtools } from "../src/index"

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://localhost${path}`, init)
}

async function call(devtools: Devtools, path: string, init?: RequestInit): Promise<Response> {
  const response = await devtools.handle(request(path, init))
  if (response === null) throw new Error(`expected devtools to handle ${path}`)
  return response
}

function postRaw(
  devtools: Devtools,
  path: string,
  body: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return call(devtools, path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  })
}

function postJson(devtools: Devtools, path: string, payload: unknown): Promise<Response> {
  return postRaw(devtools, path, JSON.stringify(payload))
}

describe("POST /__kiko/errors client reporting", () => {
  it("records a browser error payload with stack, meta, source fields and default client phase", async () => {
    const devtools = createDevtools()
    const response = await postJson(devtools, ERRORS_PATH, {
      name: "TypeError",
      message: "client boom",
      stack: "TypeError: client boom\n    at handler (/app/src/main.ts:12:3)",
      kind: "window-error",
      request: "http://localhost/page",
      source: "/app/src/main.ts",
      lineno: 12,
      colno: 3,
      meta: { component: "App", nested: { a: 1 } },
      custom: "kept",
    })
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("application/json")
    expect(response.headers.get("access-control-allow-origin")).toBe("*")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ ok: true, accepted: 1 })

    const [entry] = devtools.getErrors()
    expect(entry).toMatchObject({
      id: 1,
      name: "TypeError",
      message: "client boom",
      kind: "window-error",
      request: "http://localhost/page",
      phase: "client",
    })
    expect(entry?.stack).toContain("at handler")
    expect(entry?.meta).toMatchObject({
      phase: "client",
      request: "http://localhost/page",
      component: "App",
      nested: { a: 1 },
      custom: "kept",
      source: "/app/src/main.ts",
      lineno: 12,
      colno: 3,
    })
    expect(Number.isNaN(Date.parse(entry!.timestamp))).toBe(false)
  })

  it("supports { error, meta } envelopes, string bodies and arrays", async () => {
    const devtools = createDevtools()
    let response = await postJson(devtools, ERRORS_PATH, {
      error: {
        name: "LoaderError",
        message: "loader failed",
        stack: "LoaderError: loader failed\n    at load",
      },
      meta: { phase: "loader", route: "/users/:id" },
      request: "/users/1",
      kind: "action",
      extra: "envelope-extra",
    })
    expect(await response.json()).toEqual({ ok: true, accepted: 1 })

    response = await postJson(devtools, ERRORS_PATH, {
      error: "string error",
      kind: "custom-kind",
      meta: { phase: "action" },
    })
    expect(await response.json()).toEqual({ ok: true, accepted: 1 })

    response = await postRaw(devtools, ERRORS_PATH, JSON.stringify("plain string report"))
    expect(await response.json()).toEqual({ ok: true, accepted: 1 })

    response = await postJson(devtools, ERRORS_PATH, {
      message: "no phase",
    })
    expect(await response.json()).toEqual({ ok: true, accepted: 1 })

    const errors = devtools.getErrors()
    expect(errors).toHaveLength(4)
    expect(errors[0]).toMatchObject({
      name: "LoaderError",
      message: "loader failed",
      kind: "action",
      request: "/users/1",
      phase: "loader",
    })
    expect(errors[0]?.meta).toMatchObject({
      phase: "loader",
      route: "/users/:id",
      request: "/users/1",
      extra: "envelope-extra",
    })
    expect(errors[1]).toMatchObject({
      name: "Error",
      message: "string error",
      kind: "custom-kind",
      phase: "action",
    })
    expect(errors[2]).toMatchObject({
      name: "Error",
      message: "plain string report",
      phase: "client",
    })
    expect(errors[3]).toMatchObject({
      name: "Error",
      message: "no phase",
      phase: "client",
    })
  })

  it("accepts batches and applies the maxErrors ring limit", async () => {
    const devtools = createDevtools({ maxErrors: 2 })
    const response = await postJson(devtools, ERRORS_PATH, [
      { message: "a" },
      { message: "b" },
      { message: "c" },
    ])
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, accepted: 3 })
    expect(devtools.getErrors().map(entry => entry.message)).toEqual(["b", "c"])
    expect(devtools.getErrors().map(entry => entry.id)).toEqual([2, 3])

    const empty = await postJson(devtools, ERRORS_PATH, [])
    expect(empty.status).toBe(200)
    expect(await empty.json()).toEqual({ ok: true, accepted: 0 })
    expect(devtools.getErrors().map(entry => entry.message)).toEqual(["b", "c"])
  })

  it("does not pollute prototypes through __proto__ keys in report JSON", async () => {
    const devtools = createDevtools()
    const raw =
      '{"message":"proto","phase":"client","meta":{"__proto__":{"polluted":true}},"__proto__":{"polluted":true}}'
    const response = await postRaw(devtools, ERRORS_PATH, raw)
    expect(response.status).toBe(200)
    expect(({} as any).polluted).toBeUndefined()
    const [entry] = devtools.getErrors()
    expect(entry?.message).toBe("proto")
    const meta = entry?.meta as Record<string, unknown>
    expect(Object.prototype.hasOwnProperty.call(meta, "__proto__")).toBe(true)
    expect(({} as any).polluted).toBeUndefined()
  })

  it("rejects invalid JSON, empty bodies and oversized payloads", async () => {
    const devtools = createDevtools()
    const bad = await postRaw(devtools, ERRORS_PATH, "{not json")
    expect(bad.status).toBe(400)
    expect(bad.headers.get("access-control-allow-origin")).toBe("*")
    expect(bad.headers.get("content-type")).toContain("application/json")
    expect(await bad.json()).toMatchObject({
      error: "invalid_json",
      message: "Request body is not valid JSON",
    })

    const empty = await postRaw(devtools, ERRORS_PATH, "")
    expect(empty.status).toBe(400)
    expect((await empty.json()).error).toBe("invalid_json")

    const huge = JSON.stringify({ message: "x".repeat(MAX_REPORT_BODY_BYTES) })
    const tooLarge = await postRaw(devtools, ERRORS_PATH, huge)
    expect(tooLarge.status).toBe(413)
    expect(await tooLarge.json()).toMatchObject({
      error: "payload_too_large",
      limit: MAX_REPORT_BODY_BYTES,
    })
    expect(devtools.getErrors()).toHaveLength(0)

    const nearLimitMessage = "y".repeat(MAX_REPORT_BODY_BYTES - 200)
    const nearLimitBody = JSON.stringify({ message: nearLimitMessage })
    expect(nearLimitBody.length).toBeLessThan(MAX_REPORT_BODY_BYTES)
    const accepted = await postRaw(devtools, ERRORS_PATH, nearLimitBody)
    expect(accepted.status).toBe(200)
    expect(await accepted.json()).toEqual({ ok: true, accepted: 1 })
    expect(devtools.getErrors()).toHaveLength(1)
    expect(devtools.getErrors()[0]?.message.length).toBe(nearLimitMessage.length)
  })
})

describe("POST /__kiko/mismatches client reporting", () => {
  it("records structured HydrateMismatch payloads and snapshots nodes", async () => {
    const devtools = createDevtools()
    const response = await postJson(devtools, MISMATCHES_PATH, {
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
      extra: "kept",
    })
    expect(response.status).toBe(200)
    expect(response.headers.get("access-control-allow-origin")).toBe("*")
    expect(await response.json()).toEqual({ ok: true, accepted: 1 })
    const [record] = devtools.getMismatches()
    expect(record).toMatchObject({
      kind: "tag",
      message: "expected <b>, found <div>",
      path: "main>ul",
      position: { index: 2, total: 5 },
      expected: "<b>",
      found: "div",
      recovered: false,
      strict: false,
      extra: "kept",
    })
    expect(record?.node).toEqual({
      nodeName: "DIV",
      tagName: "DIV",
      textContent: "hello",
    })
    expect(Number.isNaN(Date.parse(record!.timestamp))).toBe(false)
  })

  it("accepts batches, arbitrary values and strings, and applies maxMismatches", async () => {
    const devtools = createDevtools({ maxMismatches: 2 })
    let response = await postJson(devtools, MISMATCHES_PATH, { kind: "text", message: "first" })
    expect(await response.json()).toEqual({ ok: true, accepted: 1 })
    response = await postJson(devtools, MISMATCHES_PATH, [{ message: "m2" }, { foo: "bar" }])
    expect(await response.json()).toEqual({ ok: true, accepted: 2 })
    expect(devtools.getMismatches().map(record => record.message)).toEqual(["m2", undefined])
    expect(devtools.getMismatches()[1]?.value).toEqual({ foo: "bar" })

    response = await postRaw(devtools, MISMATCHES_PATH, JSON.stringify("raw mismatch"))
    expect(await response.json()).toEqual({ ok: true, accepted: 1 })
    expect(devtools.getMismatches().map(record => record.message)).toEqual([
      undefined,
      "raw mismatch",
    ])
    expect(devtools.getMismatches()[0]?.value).toEqual({ foo: "bar" })

    response = await postJson(devtools, MISMATCHES_PATH, 42)
    expect(await response.json()).toEqual({ ok: true, accepted: 1 })
    expect(devtools.getMismatches()[1]).toMatchObject({ value: 42 })
  })

  it("rejects invalid JSON, empty bodies and oversized payloads", async () => {
    const devtools = createDevtools()
    const bad = await postRaw(devtools, MISMATCHES_PATH, "{oops")
    expect(bad.status).toBe(400)
    expect((await bad.json()).error).toBe("invalid_json")
    const empty = await postRaw(devtools, MISMATCHES_PATH, "")
    expect(empty.status).toBe(400)
    const huge = JSON.stringify({ message: "x".repeat(MAX_REPORT_BODY_BYTES) })
    const tooLarge = await postRaw(devtools, MISMATCHES_PATH, huge)
    expect(tooLarge.status).toBe(413)
    expect((await tooLarge.json()).error).toBe("payload_too_large")
    expect(devtools.getMismatches()).toHaveLength(0)
  })
})

describe("report endpoint methods, CORS and introspection feedback", () => {
  it("returns 405 with allow headers for unsupported methods", async () => {
    const devtools = createDevtools()
    const del = await call(devtools, ERRORS_PATH, { method: "DELETE" })
    expect(del.status).toBe(405)
    expect(del.headers.get("allow")).toBe("GET, POST, OPTIONS")
    expect(del.headers.get("access-control-allow-origin")).toBe("*")
    expect(await del.json()).toMatchObject({
      error: "method_not_allowed",
      allowed: ["GET", "POST", "OPTIONS"],
    })

    const put = await call(devtools, MISMATCHES_PATH, { method: "PUT" })
    expect(put.status).toBe(405)
    expect(put.headers.get("allow")).toBe("GET, POST, OPTIONS")

    const postHealth = await call(devtools, "/__kiko/health", { method: "POST" })
    expect(postHealth.status).toBe(405)
    expect(postHealth.headers.get("allow")).toBe("GET, OPTIONS")
    expect(await postHealth.json()).toMatchObject({
      error: "method_not_allowed",
      allowed: ["GET", "OPTIONS"],
    })
  })

  it("allows POST in CORS preflight for report endpoints", async () => {
    const devtools = createDevtools()
    for (const path of [ERRORS_PATH, MISMATCHES_PATH]) {
      const preflight = await call(devtools, path, { method: "OPTIONS" })
      expect(preflight.status).toBe(204)
      expect(preflight.headers.get("access-control-allow-origin")).toBe("*")
      expect(preflight.headers.get("access-control-allow-methods")).toContain("POST")
      expect(preflight.headers.get("access-control-allow-headers")).toContain("content-type")
      expect(await preflight.text()).toBe("")
    }
  })

  it("feeds posted client errors and mismatches into inspect, health and MCP", async () => {
    const devtools = createDevtools()
    await postJson(devtools, ERRORS_PATH, { message: "from client", phase: "client" })
    await postJson(devtools, MISMATCHES_PATH, { kind: "text", message: "client mismatch" })

    const inspect = await (await call(devtools, "/__kiko/inspect")).json()
    expect(inspect.errors).toHaveLength(1)
    expect(inspect.errors[0]).toMatchObject({ message: "from client", phase: "client" })
    expect(inspect.mismatches).toHaveLength(1)
    expect(inspect.mismatches[0]).toMatchObject({ kind: "text", message: "client mismatch" })
    expect(inspect.health).toMatchObject({ status: "error", errors: 1, mismatches: 1 })

    const mcpResponse = await postJson(devtools, "/__kiko/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_errors" },
    })
    const mcpBody = await mcpResponse.json()
    expect(mcpBody.result.isError).toBe(false)
    expect(mcpBody.result.structuredContent.errors[0]).toMatchObject({ message: "from client" })
  })
})
