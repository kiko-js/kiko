import { describe, it, expect } from "bun:test"
import { createServer, request as httpRequest, type Server } from "node:http"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  bindHmrSocket,
  createNodeHmr,
  handleNodeRequest,
  toNodeListener,
  toModuleId,
  type NodeHmr,
  type NodeSocketLike,
} from "../src/node/index"
import { decodeHmrMessage } from "../src/protocol"

function dataOf(frame: string): string {
  const line = frame.split("\n").find(l => l.startsWith("data: "))
  return line ? line.slice("data: ".length) : ""
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout")
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("no port")
  return address.port
}

async function closeServer(server: Server): Promise<void> {
  // SSE 是长连接；确保测试失败时也不会把 server.close 吊住。
  server.closeAllConnections?.()
  await new Promise<void>(resolve => server.close(() => resolve()))
}

/** 读取一条 SSE 帧并解码成协议消息（跳过 keep-alive 注释行）。 */
async function readFrame(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<unknown> {
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return null
    const text = new TextDecoder().decode(value)
    const data = dataOf(text)
    if (data) return decodeHmrMessage(data)
  }
}

class FakeSocket implements NodeSocketLike {
  readonly sent: string[] = []
  readonly closed: [number?, string?][] = []
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  send(data: string): void {
    this.sent.push(data)
  }
  close(code?: number, reason?: string): void {
    this.closed.push([code, reason])
    this.emit("close")
  }
  on(event: string, listener: (...args: unknown[]) => void): unknown {
    let set = this.listeners.get(event)
    if (!set) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(listener)
    return this
  }
  off(event: string, listener: (...args: unknown[]) => void): unknown {
    this.listeners.get(event)?.delete(listener)
    return this
  }
  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args)
  }
  listenerCount(event: string): number {
    return this.listeners.get(event)?.size ?? 0
  }
}

describe("toModuleId", () => {
  it("is re-exported for adapter parity with bun", () => {
    expect(toModuleId("/app", "/app/src/counter.tsx")).toBe("src/counter.tsx")
  })
})

describe("createNodeHmr", () => {
  it("routes only its own path and serves SSE", async () => {
    const hmr = createNodeHmr({ heartbeatMs: 0 })
    try {
      expect(await hmr.fetch(new Request("http://x/not-hmr"))).toBeUndefined()
      const response = await hmr.fetch(new Request("http://x/hmr"))
      expect(response?.headers.get("content-type")).toContain("text/event-stream")
      const reader = response!.body!.getReader()
      expect(await readFrame(reader)).toMatchObject({ type: "connected" })
      hmr.publish("src/app.tsx")
      expect(await readFrame(reader)).toEqual({
        type: "update",
        modules: ["src/app.tsx"],
      })
      await reader.cancel()
    } finally {
      hmr.close()
    }
  })

  it("honors a custom path and can reuse an existing hub", async () => {
    const shared = createNodeHmr({ heartbeatMs: 0 })
    const hmr = createNodeHmr({ heartbeatMs: 0, path: "/custom-hmr", hub: shared.hub })
    try {
      expect(hmr.path).toBe("/custom-hmr")
      expect(hmr.hub).toBe(shared.hub)
      expect(hmr.fetch(new Request("http://x/hmr"))).toBeUndefined()
      const response = await hmr.fetch(new Request("http://x/custom-hmr"))
      expect(response?.status).toBe(200)
      await response?.body?.cancel()
      // 复用同一 hub：两个入口共享连接池。
      hmr.close()
      expect(shared.hub.size).toBe(0)
    } finally {
      shared.close()
    }
  })

  it("broadcasts reloads and closes cleanly", () => {
    const hmr = createNodeHmr({ heartbeatMs: 0 })
    const received: string[] = []
    hmr.hub.subscribe({ send: payload => received.push(payload) })
    try {
      hmr.reload("server restarted")
      expect(decodeHmrMessage(received[0]!)).toEqual({
        type: "reload",
        reason: "server restarted",
      })
      expect(hmr.hub.size).toBe(1)
    } finally {
      hmr.close()
    }
    // close 停止 hub 并清空连接。
    expect(hmr.hub.size).toBe(0)
    const afterClose: string[] = []
    hmr.hub.subscribe({ send: payload => afterClose.push(payload) })
    hmr.publish("ignored.tsx")
    expect(afterClose).toEqual([])
  })

  it("stops its file watcher when closed", async () => {
    const root = await mkdtemp(join(tmpdir(), "kiko-hmr-node-close-"))
    const hmr = createNodeHmr({ heartbeatMs: 0, cwd: root, watch: root, debounceMs: 5 })
    const published: string[] = []
    hmr.hub.subscribe({ send: payload => published.push(payload) })
    hmr.close()
    await writeFile(join(root, "counter.tsx"), "export const x = 1\n")
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(published).toEqual([])
  })

  it("watches files through the shared watcher", async () => {
    const root = await mkdtemp(join(tmpdir(), "kiko-hmr-node-"))
    const hmr = createNodeHmr({ heartbeatMs: 0, cwd: root, watch: root, debounceMs: 5 })
    const published: string[] = []
    hmr.hub.subscribe({ send: payload => published.push(payload) })
    try {
      await writeFile(join(root, "counter.tsx"), "export const x = 1\n")
      await waitFor(() => published.length > 0, 3000)
      expect(published.map(decodeHmrMessage)).toEqual([
        { type: "update", modules: ["counter.tsx"] },
      ])
    } finally {
      hmr.close()
    }
  })
})

describe("createNodeHmr bindSocket", () => {
  it("rejects a cross-origin upgrade request and closes the socket", () => {
    const hmr = createNodeHmr({ heartbeatMs: 0 })
    const socket = new FakeSocket()
    try {
      const unbind = hmr.bindSocket(socket, {
        headers: { origin: "http://evil.test", host: "localhost:3000" },
      } as never)
      // 拒绝时不能订阅（否则仍会收到更新），并按 WebSocket 约定 1008 关闭。
      expect(socket.sent).toEqual([])
      expect(socket.closed).toEqual([[1008, "Forbidden origin"]])
      expect(hmr.hub.size).toBe(0)
      unbind()
    } finally {
      hmr.close()
    }
  })

  it("accepts same-origin, no-origin and explicitly allowed origins", () => {
    const hmr = createNodeHmr({
      heartbeatMs: 0,
      allowedOrigins: ["http://allowed.test"],
    })
    try {
      const sameOrigin = new FakeSocket()
      hmr.bindSocket(sameOrigin, {
        headers: { origin: "http://localhost:3000", host: "localhost:3000" },
      } as never)
      expect(sameOrigin.closed).toEqual([])
      expect(decodeHmrMessage(sameOrigin.sent[0]!)).toMatchObject({ type: "connected" })

      // 非浏览器客户端（curl / 原生 WS 客户端）可能不带 Origin：放行。
      const noOrigin = new FakeSocket()
      hmr.bindSocket(noOrigin, { headers: { host: "localhost:3000" } } as never)
      expect(noOrigin.closed).toEqual([])
      expect(decodeHmrMessage(noOrigin.sent[0]!)).toMatchObject({ type: "connected" })

      // 显式白名单里的跨源 Origin 放行。
      const allowed = new FakeSocket()
      hmr.bindSocket(allowed, {
        headers: { origin: "http://allowed.test", host: "localhost:3000" },
      } as never)
      expect(allowed.closed).toEqual([])

      // 没有 Host 头时退化为 localhost，与 Origin http://localhost 同源。
      const noHost = new FakeSocket()
      hmr.bindSocket(noHost, { headers: { origin: "http://localhost" } } as never)
      expect(noHost.closed).toEqual([])
      expect(hmr.hub.size).toBe(4)
    } finally {
      hmr.close()
    }
  })

  it("allows every origin when allowedOrigins is '*'", () => {
    const hmr = createNodeHmr({ heartbeatMs: 0, allowedOrigins: "*" })
    try {
      const socket = new FakeSocket()
      hmr.bindSocket(socket, {
        headers: { origin: "http://evil.test", host: "localhost:3000" },
      } as never)
      expect(socket.closed).toEqual([])
      expect(hmr.hub.size).toBe(1)
    } finally {
      hmr.close()
    }
  })
})

describe("bindHmrSocket", () => {
  it("connects an EventEmitter-style WebSocket to the hub", () => {
    const received: unknown[] = []
    const hmr = createNodeHmr({ heartbeatMs: 0, onMessage: message => received.push(message) })
    const socket = new FakeSocket()
    const unbind = hmr.bindSocket(socket)

    expect(decodeHmrMessage(socket.sent[0]!)).toMatchObject({ type: "connected" })
    hmr.publish("src/x.tsx")
    expect(decodeHmrMessage(socket.sent[1]!)).toEqual({
      type: "update",
      modules: ["src/x.tsx"],
    })

    socket.emit("message", JSON.stringify({ type: "hello" }))
    expect(received).toEqual([{ type: "hello" }])

    unbind()
    hmr.publish("src/y.tsx")
    expect(socket.sent.length).toBe(2)
    expect(hmr.hub.size).toBe(0)
    hmr.close()
  })

  it("accepts binary payloads and ignores unusable ones", () => {
    const received: unknown[] = []
    const hmr = createNodeHmr({ heartbeatMs: 0, onMessage: message => received.push(message) })
    const socket = new FakeSocket()
    try {
      hmr.bindSocket(socket)
      const hello = JSON.stringify({ type: "hello", version: 1 })
      const bytes = new TextEncoder().encode(hello)
      socket.emit("message", hello)
      socket.emit("message", bytes)
      socket.emit("message", bytes.buffer)
      // 协议只认 JSON 文本；数字 / null / 非法 JSON 不应影响其它连接。
      socket.emit("message", 12345)
      socket.emit("message", null)
      socket.emit("message")
      socket.emit("message", "not json")
      // 服务端 → 客户端的消息即使合法也不该被当成客户端消息回调。
      socket.emit("message", JSON.stringify({ type: "update", modules: ["x"] }))
      expect(received.length).toBe(3)
      expect(received.every(m => (m as { type: string }).type === "hello")).toBe(true)
    } finally {
      hmr.close()
    }
  })

  it("unsubscribes on close/error and tolerates a socket without off()", () => {
    const hmr = createNodeHmr({ heartbeatMs: 0 })
    try {
      const socket = new FakeSocket()
      hmr.bindSocket(socket)
      expect(hmr.hub.size).toBe(1)
      socket.emit("close")
      expect(hmr.hub.size).toBe(0)
      hmr.publish("after-close.tsx")
      expect(socket.sent.length).toBe(1)

      // error 事件同样会退订（连接异常后不再向它广播）。
      const failing = new FakeSocket()
      hmr.bindSocket(failing)
      expect(hmr.hub.size).toBe(1)
      failing.emit("error", new Error("socket broke"))
      expect(hmr.hub.size).toBe(0)

      // 某些 EventEmitter 实现没有 off()：仍应完成退订（订阅关系已由 hub 移除）。
      const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
      const minimal: NodeSocketLike = {
        send() {},
        close() {
          for (const listener of listeners.get("close") ?? []) listener()
        },
        on(event, listener) {
          let set = listeners.get(event)
          if (!set) {
            set = new Set()
            listeners.set(event, set)
          }
          set.add(listener)
          return minimal
        },
      }
      const unbind = hmr.bindSocket(minimal)
      expect(hmr.hub.size).toBe(1)
      unbind()
      expect(hmr.hub.size).toBe(0)
    } finally {
      hmr.close()
    }
  })

  it("is also exported standalone", () => {
    const socket = new FakeSocket()
    const hub = createNodeHmr({ heartbeatMs: 0 }).hub
    const unbind = bindHmrSocket(hub, socket)
    expect(socket.sent.length).toBe(1)
    unbind()
    hub.close()
  })
})

describe("toNodeListener", () => {
  it("bridges node:http SSE and streams updates", async () => {
    const hmr = createNodeHmr({ heartbeatMs: 0 })
    const server = createServer(toNodeListener(hmr))
    const port = await listen(server)
    try {
      const response = await fetch(`http://127.0.0.1:${port}/hmr`)
      expect(response.headers.get("content-type")).toContain("text/event-stream")
      const reader = response.body!.getReader()
      expect(await readFrame(reader)).toMatchObject({ type: "connected" })

      hmr.publish("src/counter.tsx")
      expect(await readFrame(reader)).toEqual({
        type: "update",
        modules: ["src/counter.tsx"],
      })
      await reader.cancel()
    } finally {
      await closeServer(server)
      hmr.close()
    }
  })

  it("uses the fallback for non-endpoint requests and 404 without one", async () => {
    const hmr = createNodeHmr({ heartbeatMs: 0 })
    const fallbackSeen: string[] = []
    const withFallback = createServer(
      toNodeListener(hmr, {
        fallback: (request, response) => {
          fallbackSeen.push(request.url ?? "")
          response.statusCode = 200
          response.setHeader("content-type", "text/plain")
          response.end(`static:${request.url}`)
        },
      }),
    )
    const plain = createServer(toNodeListener(hmr))
    const fallbackPort = await listen(withFallback)
    const plainPort = await listen(plain)
    try {
      const fallback = await fetch(`http://127.0.0.1:${fallbackPort}/assets/app.js`)
      expect(fallback.status).toBe(200)
      expect(await fallback.text()).toBe("static:/assets/app.js")
      expect(fallbackSeen).toEqual(["/assets/app.js"])

      const missing = await fetch(`http://127.0.0.1:${plainPort}/other`)
      expect(missing.status).toBe(404)
      expect(await missing.text()).toBe("Not Found")
    } finally {
      await closeServer(withFallback)
      await closeServer(plain)
      hmr.close()
    }
  })

  it("turns handler failures into a 500 with no-cache headers", async () => {
    const failing = {
      path: "/hmr",
      fetch: () => {
        throw new Error("handler exploded")
      },
    } as unknown as NodeHmr
    const rejecting = {
      path: "/hmr",
      fetch: () => Promise.reject(new Error("async exploded")),
    } as unknown as NodeHmr
    const nonError = {
      path: "/hmr",
      fetch: () => {
        throw "string failure"
      },
    } as unknown as NodeHmr
    const servers = [failing, rejecting, nonError].map(hmr => createServer(toNodeListener(hmr)))
    const ports = await Promise.all(servers.map(listen))
    try {
      const first = await fetch(`http://127.0.0.1:${ports[0]}/hmr`)
      expect(first.status).toBe(500)
      expect(first.headers.get("content-type")).toContain("text/plain")
      expect(first.headers.get("cache-control")).toContain("no-store")
      expect(await first.text()).toBe("handler exploded")

      const second = await fetch(`http://127.0.0.1:${ports[1]}/hmr`)
      expect(second.status).toBe(500)
      expect(await second.text()).toBe("async exploded")

      const third = await fetch(`http://127.0.0.1:${ports[2]}/hmr`)
      expect(third.status).toBe(500)
      expect(await third.text()).toBe("string failure")
    } finally {
      for (const server of servers) await closeServer(server)
    }
  })

  it("returns 404 from handleNodeRequest when the host does not route the path", async () => {
    const hmr = createNodeHmr({ heartbeatMs: 0 })
    const server = createServer(toNodeListener(hmr))
    const port = await listen(server)
    try {
      // 直接调用 handleNodeRequest：未命中时返回 false 且完成 404 响应。
      const result = await new Promise<boolean>(resolve => {
        const request = httpRequest(
          { host: "127.0.0.1", port, path: "/not-hmr", method: "GET" },
          response => {
            response.resume()
            response.on("end", () => resolve(response.statusCode === 404))
          },
        )
        request.end()
      })
      expect(result).toBe(true)

      const handled = await new Promise<boolean>(resolve => {
        const request = httpRequest(
          { host: "127.0.0.1", port, path: "/hmr", method: "DELETE" },
          response => {
            let body = ""
            response.on("data", chunk => (body += chunk))
            response.on("end", () => resolve(body === "Method Not Allowed"))
          },
        )
        request.end()
      })
      expect(handled).toBe(true)
    } finally {
      await closeServer(server)
      hmr.close()
    }
  })

  it("reassembles a chunked POST body and rejects malformed bodies", async () => {
    const received: unknown[] = []
    const hmr = createNodeHmr({ heartbeatMs: 0, onMessage: message => received.push(message) })
    const server = createServer(toNodeListener(hmr))
    const port = await listen(server)
    try {
      const body = JSON.stringify({ type: "hello", version: 1 })
      // 分两次写入、中间留出事件循环间隔，确保服务端从流里拿到多个 chunk。
      const status = await new Promise<number>((resolve, reject) => {
        const request = httpRequest(
          {
            host: "127.0.0.1",
            port,
            path: "/hmr",
            method: "POST",
            headers: { "content-type": "application/json" },
          },
          response => {
            response.resume()
            response.on("end", () => resolve(response.statusCode ?? 0))
          },
        )
        request.on("error", reject)
        request.write(body.slice(0, 5))
        setTimeout(() => {
          request.write(body.slice(5, 14))
          setTimeout(() => {
            request.end(body.slice(14))
          }, 5)
        }, 5)
      })
      expect(status).toBe(204)
      expect(received).toEqual([{ type: "hello", version: 1 }])

      // 空 body：concatBytes([]) 也必须安全；无效 JSON 由 Hub 拒绝为 400。
      const empty = await fetch(`http://127.0.0.1:${port}/hmr`, { method: "POST" })
      expect(empty.status).toBe(400)
      expect(await empty.text()).toBe("Bad Request")
      const malformed = await fetch(`http://127.0.0.1:${port}/hmr`, {
        method: "POST",
        body: "nope",
      })
      expect(malformed.status).toBe(400)

      // 服务端 → 客户端的消息类型不能作为客户端消息提交。
      const wrongDirection = await fetch(`http://127.0.0.1:${port}/hmr`, {
        method: "POST",
        body: JSON.stringify({ type: "update", modules: ["x"] }),
      })
      expect(wrongDirection.status).toBe(400)
      expect(received.length).toBe(1)
    } finally {
      await closeServer(server)
      hmr.close()
    }
  })

  it("answers HEAD/GET/OPTIONS/DELETE with the expected status and headers", async () => {
    const hmr = createNodeHmr({ heartbeatMs: 0 })
    const server = createServer(toNodeListener(hmr))
    const port = await listen(server)
    try {
      const head = await fetch(`http://127.0.0.1:${port}/hmr`, { method: "HEAD" })
      expect(head.status).toBe(405)
      expect(head.headers.get("allow")).toBe("GET, POST, OPTIONS")
      expect(await head.text()).toBe("")

      const preflight = await fetch(`http://127.0.0.1:${port}/hmr`, { method: "OPTIONS" })
      expect(preflight.status).toBe(204)
      expect(preflight.headers.get("allow")).toBe("GET, POST, OPTIONS")
      expect(preflight.headers.get("cache-control")).toContain("no-store")

      const del = await fetch(`http://127.0.0.1:${port}/hmr`, { method: "DELETE" })
      expect(del.status).toBe(405)
      expect(await del.text()).toBe("Method Not Allowed")
    } finally {
      await closeServer(server)
      hmr.close()
    }
  })

  it("cancels the SSE reader when the client disconnects", async () => {
    const hmr = createNodeHmr({ heartbeatMs: 0 })
    const server = createServer(toNodeListener(hmr))
    const port = await listen(server)
    try {
      const abort = new AbortController()
      const response = await fetch(`http://127.0.0.1:${port}/hmr`, { signal: abort.signal })
      const reader = response.body!.getReader()
      expect(await readFrame(reader)).toMatchObject({ type: "connected" })
      expect(hmr.hub.size).toBe(1)

      abort.abort()
      await waitFor(() => hmr.hub.size === 0, 2000)
      // 断开后发布不应再写向已死的流。
      hmr.publish("after-disconnect.tsx")
    } finally {
      await closeServer(server)
      hmr.close()
    }
  })

  it("cancels the SSE reader when the socket is destroyed mid-stream", async () => {
    const hmr = createNodeHmr({ heartbeatMs: 0 })
    const server = createServer(toNodeListener(hmr))
    const port = await listen(server)
    try {
      await new Promise<void>(resolve => {
        const request = httpRequest(
          { host: "127.0.0.1", port, path: "/hmr", method: "GET" },
          response => {
            response.once("data", () => {
              request.destroy()
              resolve()
            })
          },
        )
        request.on("error", () => {})
        request.end()
      })
      await waitFor(() => hmr.hub.size === 0, 2000)
    } finally {
      await closeServer(server)
      hmr.close()
    }
  })
})

describe("handleNodeRequest", () => {
  it("treats an endpoint-path request as a miss when the adapter declines it", async () => {
    // 适配器可能把请求交回上层（例如路由被宿主接管）：此时不应吞掉请求。
    const hmr = {
      path: "/hmr",
      fetch: () => undefined,
    } as unknown as NodeHmr
    const server = createServer((request, response) => {
      void handleNodeRequest(hmr, request, response, {
        fallback: (_req, res) => {
          res.statusCode = 202
          res.end("declined")
        },
      })
    })
    const port = await listen(server)
    try {
      const response = await fetch(`http://127.0.0.1:${port}/hmr`)
      expect(response.status).toBe(202)
      expect(await response.text()).toBe("declined")
    } finally {
      await closeServer(server)
    }
  })

  it("returns false and applies the fallback for non-endpoint paths", async () => {
    const hmr = createNodeHmr({ heartbeatMs: 0 })
    const server = createServer((request, response) => {
      void handleNodeRequest(hmr, request, response, {
        fallback: (_req, res) => {
          res.statusCode = 201
          res.end("fallback")
        },
      })
    })
    const port = await listen(server)
    try {
      const response = await fetch(`http://127.0.0.1:${port}/elsewhere`)
      expect(response.status).toBe(201)
      expect(await response.text()).toBe("fallback")
    } finally {
      await closeServer(server)
      hmr.close()
    }
  })
})
