import { describe, expect, it } from "bun:test"
import { createDevtools, createMcpHandler, MCP_PATH } from "../src/index"
import type { Devtools, McpDevtools, McpRequestHandler } from "../src/index"

function postRaw(
  devtools: Devtools,
  body: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  const request = new Request("http://localhost/__kiko/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body,
  })
  return devtools.handle(request).then(response => {
    if (response === null) throw new Error("devtools.handle returned null for /__kiko/mcp")
    return response
  })
}

function post(
  devtools: Devtools,
  payload: unknown,
  headers?: Record<string, string>,
): Promise<Response> {
  return postRaw(devtools, JSON.stringify(payload), headers)
}

async function runHandler(handler: McpRequestHandler, request: Request): Promise<Response> {
  const response = await handler(request)
  if (response === null) throw new Error("mcp handler returned null")
  return response
}

async function handlerPost(handler: McpRequestHandler, payload: unknown): Promise<Response> {
  return runHandler(
    handler,
    new Request("http://localhost/__kiko/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }),
  )
}

async function callTool(
  devtools: Devtools,
  name: string,
  id: number | string = 1,
  args?: Record<string, unknown>,
): Promise<any> {
  const params: Record<string, unknown> = { name }
  if (args !== undefined) params.arguments = args
  const response = await post(devtools, { jsonrpc: "2.0", id, method: "tools/call", params })
  expect(response.status).toBe(200)
  return response.json()
}

describe("devtools MCP initialize and notifications", () => {
  it("handles initialize with protocol negotiation, serverInfo and capabilities", async () => {
    const devtools = createDevtools({ version: "1.2.3" })
    const response = await post(devtools, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "test-client", version: "0.0.0" },
      },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("application/json")
    expect(response.headers.get("access-control-allow-origin")).toBe("*")
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = await response.json()
    expect(body.jsonrpc).toBe("2.0")
    expect(body.id).toBe(1)
    expect(body.result.protocolVersion).toBe("2024-11-05")
    expect(body.result.serverInfo).toEqual({ name: "kiko-devtools", version: "1.2.3" })
    expect(body.result.capabilities).toEqual({ tools: { listChanged: false } })
    expect(typeof body.result.instructions).toBe("string")
  })

  it("echoes supported protocol versions, falls back for unsupported ones and accepts missing params", async () => {
    const devtools = createDevtools()
    const supported = await (
      await post(devtools, {
        jsonrpc: "2.0",
        id: "init-1",
        method: "initialize",
        params: { protocolVersion: "2025-03-26" },
      })
    ).json()
    expect(supported.id).toBe("init-1")
    expect(supported.result.protocolVersion).toBe("2025-03-26")

    const fallback = await (
      await post(devtools, {
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: { protocolVersion: "1999-01-01" },
      })
    ).json()
    expect(fallback.result.protocolVersion).toBe("2025-06-18")

    const defaults = await (
      await post(devtools, { jsonrpc: "2.0", id: 3, method: "initialize" })
    ).json()
    expect(defaults.result.protocolVersion).toBe("2025-06-18")
  })

  it("acknowledges notifications/initialized and other notifications with 202 and an empty body", async () => {
    const devtools = createDevtools()
    const initialized = await post(devtools, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    })
    expect(initialized.status).toBe(202)
    expect(await initialized.text()).toBe("")
    expect(initialized.headers.get("access-control-allow-origin")).toBe("*")

    const cancelled = await post(devtools, {
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 1 },
    })
    expect(cancelled.status).toBe(202)
    expect(await cancelled.text()).toBe("")
  })

  it("handles ping", async () => {
    const devtools = createDevtools()
    const response = await post(devtools, { jsonrpc: "2.0", id: 9, method: "ping" })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 9, result: {} })
  })
})

describe("devtools MCP tools/list", () => {
  it("lists the base tools and exposes optional tools only when state is provided", async () => {
    const devtools = createDevtools()
    const base = await (
      await post(devtools, { jsonrpc: "2.0", id: 1, method: "tools/list" })
    ).json()
    const baseNames = base.result.tools.map((tool: any) => tool.name).sort()
    expect(baseNames).toEqual([
      "get_errors",
      "get_health",
      "get_hydration_mismatches",
      "get_routes",
      "get_ssr_state",
    ])
    for (const tool of base.result.tools) {
      expect(typeof tool.name).toBe("string")
      expect(typeof tool.description).toBe("string")
      expect(tool.inputSchema).toEqual({
        type: "object",
        properties: {},
        additionalProperties: false,
      })
    }

    devtools.setState("componentTree", { root: "App" })
    const withTree = await (
      await post(devtools, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })
    ).json()
    const treeNames = withTree.result.tools.map((tool: any) => tool.name)
    expect(treeNames).toContain("get_component_tree")
    expect(treeNames).not.toContain("get_signal_graph")

    devtools.setState("signalGraph", { nodes: [] })
    const withBoth = await (
      await post(devtools, { jsonrpc: "2.0", id: 3, method: "tools/list" })
    ).json()
    expect(withBoth.result.tools.map((tool: any) => tool.name)).toEqual([
      "get_routes",
      "get_errors",
      "get_hydration_mismatches",
      "get_ssr_state",
      "get_health",
      "get_component_tree",
      "get_signal_graph",
    ])
  })

  it("hides optional tools when their state value is null", async () => {
    const devtools = createDevtools()
    devtools.setState("componentTree", null)
    devtools.setState("signalGraph", null)
    const body = await (
      await post(devtools, { jsonrpc: "2.0", id: 1, method: "tools/list" })
    ).json()
    const names = body.result.tools.map((tool: any) => tool.name)
    expect(names).not.toContain("get_component_tree")
    expect(names).not.toContain("get_signal_graph")
  })

  it("reflects state changes after initialize for tools/list and tools/call", async () => {
    const devtools = createDevtools()
    await post(devtools, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    })
    const beforeTree = await callTool(devtools, "get_component_tree", 2)
    expect(beforeTree.result.isError).toBe(true)
    expect(beforeTree.result.content[0].text).toContain("componentTree")

    const beforeSsr = await callTool(devtools, "get_ssr_state", 3)
    expect(beforeSsr.result.structuredContent).toEqual({ ssr: null })

    devtools.setState("componentTree", { root: "App" })
    devtools.setState("signalGraph", { nodes: [] })
    const afterList = await (
      await post(devtools, { jsonrpc: "2.0", id: 4, method: "tools/list" })
    ).json()
    const names = afterList.result.tools.map((tool: any) => tool.name)
    expect(names).toContain("get_component_tree")
    expect(names).toContain("get_signal_graph")

    const afterTree = await callTool(devtools, "get_component_tree", 5)
    expect(afterTree.result.isError).toBe(false)
    expect(afterTree.result.structuredContent).toEqual({ componentTree: { root: "App" } })
    const afterGraph = await callTool(devtools, "get_signal_graph", 6)
    expect(afterGraph.result.isError).toBe(false)
    expect(afterGraph.result.structuredContent).toEqual({ signalGraph: { nodes: [] } })
  })
})

describe("devtools MCP tools/call", () => {
  it("returns content text and structuredContent for every tool", async () => {
    const devtools = createDevtools({
      routes: [{ path: "/", component: () => null }],
    })
    devtools.setState("ssr", { path: "/", status: 200, loaderData: { a: 1 } })
    devtools.setState("componentTree", { root: "App", children: ["Home"] })
    devtools.setState("signalGraph", { nodes: [{ id: 1 }], edges: [] })
    devtools.recordError(new Error("boom"), { phase: "ssr" })
    devtools.recordMismatch({ kind: "tag", message: "m" })

    const call = async (name: string): Promise<{ payload: any; body: any }> => {
      const response = await post(devtools, {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name, arguments: {} },
      })
      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body.jsonrpc).toBe("2.0")
      expect(body.id).toBe(11)
      expect(body.result.isError).toBe(false)
      expect(Array.isArray(body.result.content)).toBe(true)
      expect(body.result.content[0].type).toBe("text")
      expect(typeof body.result.content[0].text).toBe("string")
      expect(JSON.parse(body.result.content[0].text)).toEqual(body.result.structuredContent)
      return { payload: body.result.structuredContent, body }
    }

    expect((await call("get_routes")).payload).toEqual({ routes: devtools.getRoutes() })
    expect((await call("get_errors")).payload).toEqual({ errors: devtools.getErrors() })
    expect((await call("get_hydration_mismatches")).payload).toEqual({
      mismatches: devtools.getMismatches(),
    })
    expect((await call("get_ssr_state")).payload).toEqual({
      ssr: { path: "/", status: 200, loaderData: { a: 1 } },
    })
    const health = (await call("get_health")).payload
    expect(health.health).toMatchObject({
      status: "error",
      version: "0.1.0",
      errors: 1,
      mismatches: 1,
      routes: 1,
    })
    expect((await call("get_component_tree")).payload).toEqual({
      componentTree: { root: "App", children: ["Home"] },
    })
    expect((await call("get_signal_graph")).payload).toEqual({
      signalGraph: { nodes: [{ id: 1 }], edges: [] },
    })

    // arguments 可省略
    const noArgs = await callTool(devtools, "get_health", "no-args")
    expect(noArgs.result.isError).toBe(false)
    expect(noArgs.result.structuredContent.health.status).toBe("error")
  })

  it("returns isError results for unknown tools and unavailable optional tools", async () => {
    const devtools = createDevtools()
    const unknown = await callTool(devtools, "drop_database", 1)
    expect(unknown.result.isError).toBe(true)
    expect(unknown.result.content[0].text).toBe("Unknown tool: drop_database")
    expect(unknown.result.structuredContent).toBeUndefined()

    const unavailableTree = await callTool(devtools, "get_component_tree", 2)
    expect(unavailableTree.result.isError).toBe(true)
    expect(unavailableTree.result.content[0].text).toContain("componentTree")

    devtools.setState("componentTree", null)
    const nullTree = await callTool(devtools, "get_component_tree", 3)
    expect(nullTree.result.isError).toBe(true)

    const unavailableGraph = await callTool(devtools, "get_signal_graph", 4)
    expect(unavailableGraph.result.isError).toBe(true)
    expect(unavailableGraph.result.content[0].text).toContain("signalGraph")
  })

  it("maps tool execution failures to result.isError", async () => {
    const failing: McpDevtools = {
      snapshot() {
        throw new Error("snapshot exploded")
      },
    }
    const handler = createMcpHandler(failing)
    const tool = await handlerPost(handler, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_routes" },
    })
    expect(tool.status).toBe(200)
    const toolBody = await tool.json()
    expect(toolBody.result.isError).toBe(true)
    expect(toolBody.result.content[0].text).toContain("snapshot exploded")

    const init = await handlerPost(handler, { jsonrpc: "2.0", id: 2, method: "initialize" })
    const initBody = await init.json()
    expect(initBody.error.code).toBe(-32603)
    expect(initBody.error.message).toContain("snapshot exploded")

    const list = await handlerPost(handler, { jsonrpc: "2.0", id: 3, method: "tools/list" })
    const listBody = await list.json()
    expect(listBody.error.code).toBe(-32603)
  })

  it("returns -32601 for unknown methods and -32602 for invalid params", async () => {
    const devtools = createDevtools()
    const unknown = await post(devtools, { jsonrpc: "2.0", id: 7, method: "resources/list" })
    expect(unknown.status).toBe(200)
    expect(await unknown.json()).toEqual({
      jsonrpc: "2.0",
      id: 7,
      error: { code: -32601, message: "Method not found: resources/list" },
    })

    const noParams = await post(devtools, { jsonrpc: "2.0", id: 1, method: "tools/call" })
    expect(noParams.status).toBe(200)
    expect((await noParams.json()).error.code).toBe(-32602)

    const noName = await post(devtools, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {},
    })
    expect((await noName.json()).error.code).toBe(-32602)

    const badName = await post(devtools, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: 42 },
    })
    expect((await badName.json()).error.code).toBe(-32602)

    const badArgs = await post(devtools, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "get_health", arguments: [] },
    })
    expect((await badArgs.json()).error.code).toBe(-32602)
  })
})

describe("devtools MCP HTTP and JSON-RPC edge cases", () => {
  it("returns JSON-RPC parse errors for malformed or empty bodies", async () => {
    const devtools = createDevtools()
    const malformed = await postRaw(devtools, "{not json")
    expect(malformed.status).toBe(400)
    expect(malformed.headers.get("content-type")).toContain("application/json")
    expect(malformed.headers.get("access-control-allow-origin")).toBe("*")
    expect(await malformed.json()).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    })

    const empty = await postRaw(devtools, "")
    expect(empty.status).toBe(400)
    expect((await empty.json()).error.code).toBe(-32700)
  })

  it("returns -32600 for invalid JSON-RPC requests", async () => {
    const devtools = createDevtools()
    const wrongVersion = await post(devtools, { jsonrpc: "1.0", id: 1, method: "ping" })
    expect(wrongVersion.status).toBe(400)
    expect(await wrongVersion.json()).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32600 },
    })

    const missingMethod = await post(devtools, { jsonrpc: "2.0", id: 2 })
    expect(missingMethod.status).toBe(400)
    expect((await missingMethod.json()).error.code).toBe(-32600)

    const primitive = await postRaw(devtools, JSON.stringify(42))
    expect(primitive.status).toBe(400)
    expect(await primitive.json()).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid Request" },
    })

    const invalidId = await post(devtools, { jsonrpc: "2.0", id: { bad: true }, method: "ping" })
    expect(invalidId.status).toBe(400)
    const invalidIdBody = await invalidId.json()
    expect(invalidIdBody.id).toBeNull()
    expect(invalidIdBody.error.code).toBe(-32600)
  })

  it("supports JSON-RPC batches (optional)", async () => {
    const devtools = createDevtools()
    const batch = await post(devtools, [
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ])
    expect(batch.status).toBe(200)
    const body = await batch.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toHaveLength(2)
    expect(body[0]).toEqual({ jsonrpc: "2.0", id: 1, result: {} })
    expect(body[1].id).toBe(2)
    expect(body[1].result.tools.length).toBeGreaterThanOrEqual(5)

    const onlyNotifications = await post(devtools, [
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", method: "notifications/cancelled" },
    ])
    expect(onlyNotifications.status).toBe(202)
    expect(await onlyNotifications.text()).toBe("")

    const emptyBatch = await post(devtools, [])
    expect(emptyBatch.status).toBe(400)
    expect((await emptyBatch.json()).error.code).toBe(-32600)

    const batchWithInvalid = await post(devtools, [
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { broken: true },
    ])
    expect(batchWithInvalid.status).toBe(200)
    const mixed = await batchWithInvalid.json()
    expect(mixed).toHaveLength(2)
    expect(mixed[1]).toMatchObject({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600 },
    })
  })

  it("answers MCP OPTIONS preflight and GET/other-method 405 with CORS", async () => {
    const devtools = createDevtools()
    const preflight = await devtools.handle(
      new Request("http://localhost/__kiko/mcp", { method: "OPTIONS" }),
    )
    expect(preflight).not.toBeNull()
    expect(preflight?.status).toBe(204)
    expect(preflight?.headers.get("access-control-allow-origin")).toBe("*")
    expect(preflight?.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS")

    const get = await devtools.handle(new Request("http://localhost/__kiko/mcp"))
    expect(get?.status).toBe(405)
    expect(get?.headers.get("allow")).toBe("POST, OPTIONS")
    expect(get?.headers.get("access-control-allow-origin")).toBe("*")
    expect(await get?.json()).toMatchObject({
      error: "method_not_allowed",
      allowed: ["POST", "OPTIONS"],
    })
  })

  it("createMcpHandler handles only its configured path and returns null elsewhere", async () => {
    const devtools = createDevtools()
    const handler = createMcpHandler(devtools)
    expect(await handler(new Request("http://localhost/other", { method: "POST" }))).toBeNull()
    expect(await handler(new Request("http://localhost/__kiko/inspect"))).toBeNull()

    const ok = await runHandler(
      handler,
      new Request(`http://localhost${MCP_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }),
    )
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} })

    const preflight = await runHandler(
      handler,
      new Request(`http://localhost${MCP_PATH}`, { method: "OPTIONS" }),
    )
    expect(preflight.status).toBe(204)

    const get = await runHandler(handler, new Request(`http://localhost${MCP_PATH}`))
    expect(get.status).toBe(405)
    expect(get.headers.get("allow")).toBe("POST, OPTIONS")

    const custom = createMcpHandler(devtools, { path: "/custom/mcp/" })
    const customOk = await runHandler(
      custom,
      new Request("http://localhost/custom/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
      }),
    )
    expect(customOk.status).toBe(200)
    expect(await handler(new Request("http://localhost/custom/mcp", { method: "POST" }))).toBeNull()
    expect(await custom(new Request("http://localhost/__kiko/mcp", { method: "POST" }))).toBeNull()
  })
})
