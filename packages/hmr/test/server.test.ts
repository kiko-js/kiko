import { describe, it, expect } from "bun:test"
import { createHmrHub, isHmrOriginAllowed, type HmrSink } from "../src/server"
import { decodeHmrMessage, encodeHmrMessage, HMR_PROTOCOL_VERSION } from "../src/protocol"

/** 收集 sink 收到的原始负载（Hub 只负责编码，不加 SSE 帧）。 */
function collector(): { sink: HmrSink; messages: string[] } {
  const messages: string[] = []
  return { sink: { send: data => messages.push(data) }, messages }
}

function extractData(frame: string): string {
  const line = frame.split("\n").find(l => l.startsWith("data: "))
  return line ? line.slice("data: ".length) : ""
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout")
    await delay(5)
  }
}

describe("createHmrHub", () => {
  it("broadcasts module updates to every subscriber", () => {
    const hub = createHmrHub({ heartbeatMs: 0 })
    const a = collector()
    const b = collector()
    hub.subscribe(a.sink)
    hub.subscribe(b.sink)

    hub.publish("src/app.tsx")
    hub.publish(["src/a.tsx", "src/b.tsx"])

    expect(a.messages.map(decodeHmrMessage)).toEqual([
      { type: "update", modules: ["src/app.tsx"] },
      { type: "update", modules: ["src/a.tsx", "src/b.tsx"] },
    ])
    expect(b.messages.length).toBe(2)
    hub.close()
  })

  it("ignores empty publishes and drops empty module ids", () => {
    const hub = createHmrHub({ heartbeatMs: 0 })
    const { sink, messages } = collector()
    hub.subscribe(sink)

    hub.publish([])
    hub.publish("")
    hub.publish(["", ""])
    expect(messages).toEqual([])

    // 混合空串时只发布有效 id，避免客户端收到无法处理的神秘更新。
    hub.publish(["", "src/real.tsx"])
    expect(messages.map(decodeHmrMessage)).toEqual([{ type: "update", modules: ["src/real.tsx"] }])
    hub.close()
  })

  it("supports unsubscribe, idempotent unsubscribe and post-close subscribe", () => {
    const hub = createHmrHub({ heartbeatMs: 0 })
    expect(hub.size).toBe(0)
    const { sink, messages } = collector()
    const unsubscribe = hub.subscribe(sink)
    expect(hub.size).toBe(1)

    unsubscribe()
    expect(hub.size).toBe(0)
    hub.publish("x.ts")
    expect(messages).toEqual([])
    // 重复退订不应影响其它订阅者或抛错。
    expect(() => unsubscribe()).not.toThrow()

    hub.close()
    // 关闭后新订阅是 no-op，不会把连接加回已关闭的 hub。
    const afterClose = collector()
    const unsubscribeAfterClose = hub.subscribe(afterClose.sink)
    expect(hub.size).toBe(0)
    hub.publish("y.ts")
    expect(afterClose.messages).toEqual([])
    expect(() => unsubscribeAfterClose()).not.toThrow()
  })

  it("reloads with and without a reason", () => {
    const hub = createHmrHub({ heartbeatMs: 0 })
    const { sink, messages } = collector()
    hub.subscribe(sink)

    hub.reload("graph changed")
    hub.reload()
    expect(messages.map(decodeHmrMessage)).toEqual([
      { type: "reload", reason: "graph changed" },
      { type: "reload" },
    ])
    hub.close()
  })

  it("receives client messages without touching paths and ignores malformed ones", () => {
    const seen: { message: unknown; sink: HmrSink | null }[] = []
    const hub = createHmrHub({
      heartbeatMs: 0,
      onMessage: (message, sink) => seen.push({ message, sink }),
    })
    const { sink } = collector()
    hub.receive(JSON.stringify({ type: "hello", version: 1 }))
    hub.receive("not json")
    hub.receive(JSON.stringify({ type: "update", modules: ["x"] }))
    hub.receive(JSON.stringify({ type: "connected", version: 1 }))
    hub.receive(JSON.stringify({ type: "pong" }), sink)
    expect(seen.map(entry => entry.message)).toEqual([
      { type: "hello", version: 1 },
      { type: "pong" },
    ])
    expect(seen[0]!.sink).toBeNull()
    expect(seen[1]!.sink).toBe(sink)
    hub.close()
  })

  it("removes a dead sink on broadcast without affecting healthy clients", () => {
    const hub = createHmrHub({ heartbeatMs: 0 })
    let deadSends = 0
    hub.subscribe({
      send() {
        deadSends++
        throw new Error("socket closed")
      },
    })
    const healthy = collector()
    hub.subscribe(healthy.sink)

    hub.publish("a.tsx")
    expect(hub.size).toBe(1)
    expect(healthy.messages.length).toBe(1)

    // 已被移除的坏 sink 不会再收到后续广播。
    hub.publish("b.tsx")
    expect(deadSends).toBe(1)
    expect(healthy.messages.length).toBe(2)
    hub.close()
  })

  it("closes every sink on close, tolerates close errors and stops broadcasting", () => {
    const hub = createHmrHub({ heartbeatMs: 0 })
    const closed: number[] = []
    hub.subscribe({
      send() {},
      close() {
        closed.push(1)
        throw new Error("already closed")
      },
    })
    hub.subscribe({
      send() {},
      close() {
        closed.push(2)
      },
    })
    hub.close()
    // 一个 sink 的 close 抛错不应阻止其它 sink 被关闭。
    expect(closed).toEqual([1, 2])
    expect(hub.size).toBe(0)
    expect(() => hub.close()).not.toThrow()
  })

  it("sends heartbeat pings while subscribed and stops them on last unsubscribe", async () => {
    const hub = createHmrHub({ heartbeatMs: 15 })
    const { sink, messages } = collector()
    const unsubscribe = hub.subscribe(sink)
    await waitFor(() => messages.length >= 2)
    expect(messages.every(m => decodeHmrMessage(m)?.type === "ping")).toBe(true)

    unsubscribe()
    const count = messages.length
    await delay(60)
    expect(messages.length).toBe(count)
    hub.close()
  })

  it("stops the heartbeat on close and does not keep the process alive", async () => {
    const hub = createHmrHub({ heartbeatMs: 10 })
    const { sink, messages } = collector()
    hub.subscribe(sink)
    await waitFor(() => messages.length >= 1)
    hub.close()
    const count = messages.length
    await delay(50)
    expect(messages.length).toBe(count)
  })

  it("serves SSE for any request the host routes to it", async () => {
    const hub = createHmrHub({ heartbeatMs: 0 })
    // 任意路径、任意 host：Hub 不解析 URL，只认 Request。
    const response = await hub.handle(new Request("http://example.test/some/where"))
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("text/event-stream")
    // 端点响应不可缓存：代理 / 浏览器缓存住一次就再也收不到更新。
    expect(response.headers.get("cache-control")).toContain("no-store")
    expect(response.headers.get("pragma")).toBe("no-cache")

    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    const first = decoder.decode((await reader.read()).value)
    expect(first).toContain("data: ")
    expect(decodeHmrMessage(extractData(first))).toEqual({
      type: "connected",
      version: HMR_PROTOCOL_VERSION,
    })

    hub.publish("src/counter.tsx")
    const second = decoder.decode((await reader.read()).value)
    expect(decodeHmrMessage(extractData(second))).toEqual({
      type: "update",
      modules: ["src/counter.tsx"],
    })

    await reader.cancel()
    // 客户端断开后 hub 不应再保留该 sink。
    await waitFor(() => hub.size === 0)
    hub.close()
  })

  it("ends active SSE streams when the hub closes", async () => {
    const hub = createHmrHub({ heartbeatMs: 0 })
    const response = await hub.handle(new Request("http://example.test/hmr"))
    const reader = response.body!.getReader()
    await reader.read()
    expect(hub.size).toBe(1)
    hub.close()
    const { done } = await reader.read()
    expect(done).toBe(true)
  })

  it("accepts POSTed client messages and rejects malformed bodies", async () => {
    const received: unknown[] = []
    const hub = createHmrHub({ heartbeatMs: 0, onMessage: message => received.push(message) })

    const ok = await hub.handle(
      new Request("http://example.test/hmr", { method: "POST", body: '{"type":"pong"}' }),
    )
    expect(ok.status).toBe(204)
    expect(ok.headers.get("cache-control")).toContain("no-store")
    const bad = await hub.handle(
      new Request("http://example.test/hmr", { method: "POST", body: "nope" }),
    )
    expect(bad.status).toBe(400)
    expect(bad.headers.get("cache-control")).toContain("no-store")
    // 服务端消息类型（update/reload/connected/ping）不能从客户端提交。
    const serverMessage = await hub.handle(
      new Request("http://example.test/hmr", {
        method: "POST",
        body: JSON.stringify({ type: "update", modules: ["x"] }),
      }),
    )
    expect(serverMessage.status).toBe(400)
    expect(received).toEqual([{ type: "pong" }])

    const preflight = await hub.handle(
      new Request("http://example.test/hmr", { method: "OPTIONS" }),
    )
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get("cache-control")).toContain("no-store")
    expect(preflight.headers.get("allow")).toBe("GET, POST, OPTIONS")

    const notAllowed = await hub.handle(
      new Request("http://example.test/hmr", { method: "DELETE" }),
    )
    expect(notAllowed.status).toBe(405)
    expect(notAllowed.headers.get("cache-control")).toContain("no-store")
    hub.close()
  })

  it("handles a POST body containing a valid hello handshake", async () => {
    const received: unknown[] = []
    const hub = createHmrHub({ heartbeatMs: 0, onMessage: message => received.push(message) })
    const response = await hub.handle(
      new Request("http://example.test/hmr", {
        method: "POST",
        body: encodeHmrMessage({ type: "hello", version: 1 }),
      }),
    )
    expect(response.status).toBe(204)
    expect(received).toEqual([{ type: "hello", version: 1 }])
    hub.close()
  })
})

describe("createHmrHub origin validation", () => {
  it("rejects cross-origin requests by default and allows same-origin/no-origin", async () => {
    const hub = createHmrHub({ heartbeatMs: 0 })
    const cross = await hub.handle(
      new Request("http://localhost:3000/hmr", { headers: { origin: "http://evil.test" } }),
    )
    expect(cross.status).toBe(403)
    expect(await cross.text()).toBe("Forbidden")
    expect(cross.headers.get("cache-control")).toContain("no-store")

    const same = await hub.handle(
      new Request("http://localhost:3000/hmr", { headers: { origin: "http://localhost:3000" } }),
    )
    expect(same.status).toBe(200)
    await same.body?.cancel()

    const noOrigin = await hub.handle(new Request("http://localhost:3000/hmr"))
    expect(noOrigin.status).toBe(200)
    await noOrigin.body?.cancel()

    // 跨源 POST 同样拒绝（不能靠 POST 绕过 Origin 校验）。
    const crossPost = await hub.handle(
      new Request("http://localhost:3000/hmr", {
        method: "POST",
        headers: { origin: "http://evil.test" },
        body: '{"type":"hello"}',
      }),
    )
    expect(crossPost.status).toBe(403)
    hub.close()
  })

  it("honors an explicit allowedOrigins list", async () => {
    const hub = createHmrHub({ heartbeatMs: 0, allowedOrigins: ["http://allowed.test"] })
    const ok = await hub.handle(
      new Request("http://localhost:3000/hmr", { headers: { origin: "http://allowed.test" } }),
    )
    expect(ok.status).toBe(200)
    await ok.body?.cancel()
    const rejected = await hub.handle(
      new Request("http://localhost:3000/hmr", { headers: { origin: "http://other.test" } }),
    )
    expect(rejected.status).toBe(403)
    hub.close()
  })

  it("honors allowedOrigins '*'", async () => {
    const hub = createHmrHub({ heartbeatMs: 0, allowedOrigins: "*" })
    const response = await hub.handle(
      new Request("http://localhost:3000/hmr", { headers: { origin: "http://evil.test" } }),
    )
    expect(response.status).toBe(200)
    await response.body?.cancel()
    hub.close()
  })
})

describe("isHmrOriginAllowed", () => {
  const request = (origin: string | undefined, url = "http://localhost:3000/hmr") => ({
    url,
    headers: new Headers(origin ? { origin } : {}),
  })

  it("allows same-origin, missing origin, wildcard and listed origins", () => {
    expect(isHmrOriginAllowed(request("http://localhost:3000"))).toBe(true)
    expect(isHmrOriginAllowed(request(undefined))).toBe(true)
    expect(isHmrOriginAllowed(request("http://evil.test"), "*")).toBe(true)
    expect(isHmrOriginAllowed(request("http://ok.test"), ["http://ok.test"])).toBe(true)
    // 没有 Origin 时即使配置了白名单也放行（非浏览器客户端）。
    expect(isHmrOriginAllowed(request(undefined), ["http://ok.test"])).toBe(true)
  })

  it("rejects other origins and unparseable request URLs", () => {
    expect(isHmrOriginAllowed(request("http://evil.test"))).toBe(false)
    expect(isHmrOriginAllowed(request("http://evil.test"), ["http://ok.test"])).toBe(false)
    // 无法解析请求 URL 时不能误放行带 Origin 的请求。
    expect(isHmrOriginAllowed(request("http://localhost:3000", "not a url"))).toBe(false)
  })
})
