import { describe, it, expect, beforeEach, afterEach, jest } from "bun:test"
import {
  connectHmr,
  ensureHmrClient,
  resetHmrClient,
  acceptHmrModule,
  resolveHmrEndpoint,
  type HmrClientOptions,
  type HmrEventSourceLike,
  type HmrWebSocketLike,
} from "../src/client"
import { createBunHmr } from "../src/bun/serve"
import { encodeHmrMessage } from "../src/protocol"
import type { KikoHmrRegistry } from "../src/contract"

class FakeEventSource implements HmrEventSourceLike {
  static instances: FakeEventSource[] = []
  onopen: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  closed = false
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this)
  }
  close(): void {
    this.closed = true
  }
  open(): void {
    this.onopen?.({})
  }
  emit(data: string): void {
    this.onmessage?.({ data })
  }
  fail(): void {
    this.onerror?.({})
  }
}

class FakeWebSocket implements HmrWebSocketLike {
  static instances: FakeWebSocket[] = []
  readyState = 0
  readonly sent: string[] = []
  closeThrows = false
  sendThrows = false
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>()
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this)
  }
  send(data: string): void {
    if (this.sendThrows) throw new Error("socket already closed")
    this.sent.push(data)
  }
  close(): void {
    if (this.closeThrows) throw new Error("already closed")
    this.readyState = 3
    this.dispatch("close", {})
  }
  addEventListener(type: "open" | "message" | "close" | "error", listener: (e: unknown) => void) {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }
  open(): void {
    this.readyState = 1
    this.dispatch("open", {})
  }
  emit(data: unknown): void {
    this.dispatch("message", { data })
  }
  fail(): void {
    this.dispatch("error", {})
  }
  drop(): void {
    this.readyState = 3
    this.dispatch("close", {})
  }
  private dispatch(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }
}

const realNodeEnv = process.env.NODE_ENV

/** 宿主配置全局（`__KIKO_HMR__`）按字符串键读写，避免 lint 的 dangling 规则。 */
function hostConfig(): Record<string, unknown> {
  return globalThis as unknown as Record<string, unknown>
}

function tick(ms = 5): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout")
    await tick(10)
  }
}

beforeEach(() => {
  // 这些用例断言开发默认行为；固定环境，避免外部 NODE_ENV=production
  // 改变 isDevMode() 的默认值导致用例失败。
  process.env.NODE_ENV = "test"
  FakeEventSource.instances = []
  FakeWebSocket.instances = []
  resetHmrClient()
})

afterEach(() => {
  if (realNodeEnv === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = realNodeEnv
  jest.useRealTimers()
  delete hostConfig()["__KIKO_HMR__"]
})

describe("connectHmr", () => {
  it("defaults to SSE against the resolved endpoint", () => {
    const client = connectHmr({
      url: "http://example.test/hmr",
      stamp: () => 1234,
      createEventSource: url => new FakeEventSource(url),
    })
    expect(client.transport).toBe("sse")
    expect(FakeEventSource.instances.length).toBe(1)
    // 开发默认（NODE_ENV 非 production）自动带上时间戳参数绕开缓存。
    expect(FakeEventSource.instances[0]!.url).toBe("http://example.test/hmr?kiko-dev=1234")

    const statuses: string[] = []
    const client2 = connectHmr({
      url: "http://example.test/hmr",
      stamp: () => 1234,
      createEventSource: url => new FakeEventSource(url),
      onStatus: status => statuses.push(status),
    })
    FakeEventSource.instances[1]!.open()
    expect(client2.status).toBe("connected")
    expect(statuses).toEqual(["connecting", "connected"])

    const updates: string[][] = []
    client2.on("update", message => updates.push(message.modules))
    FakeEventSource.instances[1]!.emit(encodeHmrMessage({ type: "update", modules: ["a.tsx"] }))
    expect(updates).toEqual([["a.tsx"]])

    client.close()
    client2.close()
  })

  it("keeps the raw endpoint when cache busting is off", () => {
    const client = connectHmr({
      url: "http://example.test/hmr",
      cacheBust: false,
      createEventSource: url => new FakeEventSource(url),
    })
    expect(FakeEventSource.instances[0]!.url).toBe("http://example.test/hmr")
    client.close()
  })

  it("uses a fresh timestamp on every reconnect", async () => {
    let now = 100
    const client = connectHmr({
      url: "http://example.test/hmr",
      minReconnectDelayMs: 1,
      maxReconnectDelayMs: 2,
      stamp: () => ++now,
      createEventSource: url => new FakeEventSource(url),
    })
    expect(FakeEventSource.instances[0]!.url).toBe("http://example.test/hmr?kiko-dev=101")
    FakeEventSource.instances[0]!.fail()
    await waitFor(() => FakeEventSource.instances.length > 1)
    expect(FakeEventSource.instances[1]!.url).toBe("http://example.test/hmr?kiko-dev=102")
    client.close()
  })

  it("connects over WebSocket when requested", () => {
    const client = connectHmr({
      url: "http://example.test/hmr",
      transport: "ws",
      stamp: () => 42,
      createWebSocket: url => new FakeWebSocket(url),
    })
    const socket = FakeWebSocket.instances[0]!
    expect(client.transport).toBe("ws")
    expect(socket.url).toBe("ws://example.test/hmr?kiko-dev=42")

    socket.open()
    expect(client.status).toBe("connected")
    client.send({ type: "hello", version: 1 })
    expect(socket.sent).toEqual([encodeHmrMessage({ type: "hello", version: 1 })])

    const reloads: string[] = []
    client.on("reload", message => reloads.push(message.reason ?? ""))
    socket.emit(encodeHmrMessage({ type: "reload", reason: "graph" }))
    expect(reloads).toEqual(["graph"])
    client.close()
  })

  it("maps http(s) endpoints to ws(s) and relative URLs via location", () => {
    const secure = connectHmr({
      url: "https://example.test/hmr",
      transport: "ws",
      cacheBust: false,
      createWebSocket: url => new FakeWebSocket(url),
    })
    expect(FakeWebSocket.instances[0]!.url).toBe("wss://example.test/hmr")
    secure.close()

    const plain = connectHmr({
      url: "http://example.test/hmr",
      transport: "ws",
      cacheBust: false,
      createWebSocket: url => new FakeWebSocket(url),
    })
    expect(FakeWebSocket.instances[1]!.url).toBe("ws://example.test/hmr")
    plain.close()

    // 相对端点：有 location 时按页面 URL 解析成 ws(s)。
    const g = globalThis as { location?: { href?: string } }
    const savedLocation = g.location
    g.location = { href: "https://app.test/settings" }
    try {
      const relative = connectHmr({
        url: "/hmr",
        transport: "ws",
        cacheBust: false,
        createWebSocket: url => new FakeWebSocket(url),
      })
      expect(FakeWebSocket.instances[2]!.url).toBe("wss://app.test/hmr")
      relative.close()
    } finally {
      if (savedLocation === undefined) delete g.location
      else g.location = savedLocation
    }
  })

  it("falls back from WebSocket to SSE when the socket fails to open", async () => {
    const client = connectHmr({
      url: "http://example.test/hmr",
      transport: "auto",
      minReconnectDelayMs: 1,
      maxReconnectDelayMs: 2,
      createWebSocket: url => new FakeWebSocket(url),
      createEventSource: url => new FakeEventSource(url),
    })
    expect(client.transport).toBe("ws")
    FakeWebSocket.instances[0]!.fail()
    expect(client.transport).toBe("sse")
    expect(FakeEventSource.instances.length).toBe(1)
    // 回落不应顺带排一次 WS 重连。
    await tick(15)
    expect(FakeWebSocket.instances.length).toBe(1)
    client.close()
  })

  it("falls back to SSE when WebSocket fails to construct", () => {
    const client = connectHmr({
      url: "http://example.test/hmr",
      transport: "auto",
      createWebSocket: () => {
        throw new Error("ws blocked")
      },
      createEventSource: url => new FakeEventSource(url),
    })
    expect(client.transport).toBe("sse")
    expect(FakeEventSource.instances.length).toBe(1)
    client.close()
  })

  it("uses SSE directly in auto mode when WebSocket is unavailable", () => {
    const g = globalThis as { WebSocket?: unknown }
    const saved = g.WebSocket
    delete g.WebSocket
    try {
      const client = connectHmr({
        url: "http://example.test/hmr",
        transport: "auto",
        createEventSource: url => new FakeEventSource(url),
      })
      expect(client.transport).toBe("sse")
      expect(FakeEventSource.instances.length).toBe(1)
      client.close()
    } finally {
      g.WebSocket = saved
    }
  })

  it("reports disconnected when the default EventSource is unavailable", () => {
    const g = globalThis as { EventSource?: unknown }
    const saved = g.EventSource
    delete g.EventSource
    try {
      const statuses: string[] = []
      // 默认构造器缺失时必须给出明确错误而不是静默无连接。
      const client = connectHmr({
        url: "http://example.test/hmr",
        reconnect: false,
        onStatus: status => statuses.push(status),
      })
      expect(client.status).toBe("disconnected")
      expect(client.transport).toBeNull()
      expect(statuses).toEqual(["disconnected"])
      client.close()
    } finally {
      if (saved !== undefined) g.EventSource = saved
    }
  })

  it("uses the global EventSource constructor when none is injected", () => {
    const g = globalThis as { EventSource?: new (url: string) => HmrEventSourceLike }
    const saved = g.EventSource
    const constructed: string[] = []
    g.EventSource = class extends FakeEventSource {
      constructor(url: string) {
        constructed.push(url)
        super(url)
      }
    }
    try {
      const client = connectHmr({ url: "http://example.test/hmr", cacheBust: false })
      expect(constructed).toEqual(["http://example.test/hmr"])
      expect(client.transport).toBe("sse")
      client.close()
    } finally {
      if (saved === undefined) delete g.EventSource
      else g.EventSource = saved
    }
  })

  it("uses the global WebSocket constructor when none is injected", () => {
    const g = globalThis as { WebSocket?: new (url: string) => HmrWebSocketLike }
    const saved = g.WebSocket
    const constructed: string[] = []
    g.WebSocket = class extends FakeWebSocket {
      constructor(url: string) {
        constructed.push(url)
        super(url)
      }
    }
    try {
      const client = connectHmr({
        url: "http://example.test/hmr",
        transport: "ws",
        cacheBust: false,
      })
      expect(constructed).toEqual(["ws://example.test/hmr"])
      expect(client.transport).toBe("ws")
      client.close()
    } finally {
      if (saved === undefined) delete g.WebSocket
      else g.WebSocket = saved
    }
  })

  it("keeps a relative ws URL unchanged when there is no location", () => {
    // Other test files (e.g. router/test/setup.ts) install a process-wide
    // `location`; this case tests the DOM-less fallback, so hide it locally.
    const g = globalThis as { location?: unknown }
    const savedLocation = g.location
    delete g.location
    const client = connectHmr({
      url: "/hmr",
      transport: "ws",
      cacheBust: false,
      createWebSocket: url => new FakeWebSocket(url),
    })
    try {
      expect(FakeWebSocket.instances[0]!.url).toBe("/hmr")
      client.close()
    } finally {
      if (savedLocation === undefined) delete g.location
      else g.location = savedLocation
    }
  })

  it("reports disconnected when an explicit ws transport has no WebSocket", () => {
    const g = globalThis as { WebSocket?: unknown }
    const saved = g.WebSocket
    delete g.WebSocket
    try {
      const client = connectHmr({
        url: "http://example.test/hmr",
        transport: "ws",
        reconnect: false,
      })
      expect(client.status).toBe("disconnected")
      expect(client.transport).toBeNull()
      client.close()
    } finally {
      g.WebSocket = saved
    }
  })

  it("reconnects after a dropped SSE connection", async () => {
    const statuses: string[] = []
    const client = connectHmr({
      url: "http://example.test/hmr",
      minReconnectDelayMs: 1,
      maxReconnectDelayMs: 2,
      createEventSource: url => new FakeEventSource(url),
      onStatus: status => statuses.push(status),
    })
    FakeEventSource.instances[0]!.fail()
    // 断开先进入 disconnected，重连尝试开始后回到 connecting。
    expect(statuses).toEqual(["connecting", "disconnected"])
    await waitFor(() => FakeEventSource.instances.length > 1)
    expect(client.status).toBe("connecting")
    FakeEventSource.instances[1]!.open()
    expect(client.status).toBe("connected")
    client.close()
  })

  it("does not reconnect when reconnect is false", async () => {
    const client = connectHmr({
      url: "http://example.test/hmr",
      reconnect: false,
      minReconnectDelayMs: 1,
      maxReconnectDelayMs: 2,
      createEventSource: url => new FakeEventSource(url),
    })
    FakeEventSource.instances[0]!.fail()
    await tick(20)
    expect(FakeEventSource.instances.length).toBe(1)
    client.close()
  })

  it("backs off exponentially, caps the delay and resets after a successful open", () => {
    jest.useFakeTimers()
    const client = connectHmr({
      url: "http://example.test/hmr",
      minReconnectDelayMs: 30,
      maxReconnectDelayMs: 60,
      cacheBust: false,
      createEventSource: url => new FakeEventSource(url),
    })
    expect(FakeEventSource.instances.length).toBe(1)

    // 第 1 次失败：30ms 后重连。
    FakeEventSource.instances[0]!.fail()
    jest.advanceTimersByTime(29)
    expect(FakeEventSource.instances.length).toBe(1)
    jest.advanceTimersByTime(1)
    expect(FakeEventSource.instances.length).toBe(2)

    // 第 2 次失败：60ms（30 * 2^1）后重连。
    FakeEventSource.instances[1]!.fail()
    jest.advanceTimersByTime(59)
    expect(FakeEventSource.instances.length).toBe(2)
    jest.advanceTimersByTime(1)
    expect(FakeEventSource.instances.length).toBe(3)

    // 第 3 次失败：达到上限 60ms（不会继续翻倍）。
    FakeEventSource.instances[2]!.fail()
    jest.advanceTimersByTime(60)
    expect(FakeEventSource.instances.length).toBe(4)

    // 成功打开后 attempts 归零：再次失败回到 30ms。
    FakeEventSource.instances[3]!.open()
    expect(client.status).toBe("connected")
    FakeEventSource.instances[3]!.fail()
    jest.advanceTimersByTime(29)
    expect(FakeEventSource.instances.length).toBe(4)
    jest.advanceTimersByTime(1)
    expect(FakeEventSource.instances.length).toBe(5)
    client.close()
  })

  it("close() during connecting tears down the source and prevents reconnect", () => {
    jest.useFakeTimers()
    const statuses: string[] = []
    const client = connectHmr({
      url: "http://example.test/hmr",
      minReconnectDelayMs: 10,
      maxReconnectDelayMs: 20,
      createEventSource: url => new FakeEventSource(url),
      onStatus: status => statuses.push(status),
    })
    expect(client.status).toBe("connecting")
    const source = FakeEventSource.instances[0]!
    client.close()
    expect(client.status).toBe("disconnected")
    expect(source.closed).toBe(true)
    expect(statuses).toEqual(["connecting", "disconnected"])
    // 已关闭的客户端即使收到迟到的 error 事件也不会排重连。
    source.fail()
    jest.advanceTimersByTime(100)
    expect(FakeEventSource.instances.length).toBe(1)
  })

  it("close() cancels a pending reconnect timer", () => {
    jest.useFakeTimers()
    const client = connectHmr({
      url: "http://example.test/hmr",
      minReconnectDelayMs: 20,
      maxReconnectDelayMs: 20,
      createEventSource: url => new FakeEventSource(url),
    })
    FakeEventSource.instances[0]!.fail()
    client.close()
    jest.advanceTimersByTime(200)
    expect(FakeEventSource.instances.length).toBe(1)
  })

  it("POSTs client messages when the transport is SSE", async () => {
    const original = globalThis.fetch
    const calls: { url: string; body: string; cache?: RequestCache }[] = []
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body), cache: init.cache })
      return new Response(null, { status: 204 })
    }) as typeof fetch
    try {
      const client = connectHmr({
        url: "http://example.test/hmr",
        createEventSource: url => new FakeEventSource(url),
      })
      FakeEventSource.instances[0]!.open()
      client.send({ type: "hello" })
      await tick()
      expect(calls).toEqual([
        { url: "http://example.test/hmr", body: '{"type":"hello"}', cache: "no-store" },
      ])
      client.close()
    } finally {
      globalThis.fetch = original
    }
  })

  it("does not declare no-store on SSE POST when cache busting is off", async () => {
    const original = globalThis.fetch
    const calls: { init: RequestInit }[] = []
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      calls.push({ init })
      return new Response(null, { status: 204 })
    }) as typeof fetch
    try {
      const client = connectHmr({
        url: "http://example.test/hmr",
        cacheBust: false,
        createEventSource: url => new FakeEventSource(url),
      })
      client.send({ type: "pong" })
      await tick()
      expect(calls[0]!.init.cache).toBeUndefined()
      expect(calls[0]!.init.method).toBe("POST")
      client.close()
    } finally {
      globalThis.fetch = original
    }
  })

  it("does not throw when SSE send runs without a fetch implementation", () => {
    const g = globalThis as { fetch?: typeof fetch }
    const saved = g.fetch
    g.fetch = undefined
    try {
      const client = connectHmr({
        url: "http://example.test/hmr",
        createEventSource: url => new FakeEventSource(url),
      })
      expect(() => client.send({ type: "hello" })).not.toThrow()
      client.close()
    } finally {
      g.fetch = saved
    }
  })

  it("ignores socket send errors after a disconnect", () => {
    const client = connectHmr({
      url: "http://example.test/hmr",
      transport: "ws",
      createWebSocket: url => new FakeWebSocket(url),
    })
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    socket.sendThrows = true
    expect(() => client.send({ type: "pong" })).not.toThrow()
    client.close()
  })

  it("reconnects an explicit ws transport after close and supports close()", async () => {
    const client = connectHmr({
      url: "http://example.test/hmr",
      transport: "ws",
      minReconnectDelayMs: 5,
      maxReconnectDelayMs: 10,
      createWebSocket: url => new FakeWebSocket(url),
    })
    const first = FakeWebSocket.instances[0]!
    first.open()
    expect(client.status).toBe("connected")
    // 连接建立后的断开走退避重连，而不是回落 SSE。
    first.drop()
    await waitFor(() => FakeWebSocket.instances.length > 1)
    expect(client.transport).toBe("ws")
    expect(client.status).toBe("connecting")
    client.close()
    expect(client.status).toBe("disconnected")
  })

  it("tears down a socket even when close() throws", () => {
    const client = connectHmr({
      url: "http://example.test/hmr",
      transport: "ws",
      createWebSocket: url => new FakeWebSocket(url),
    })
    const socket = FakeWebSocket.instances[0]!
    socket.closeThrows = true
    expect(() => client.close()).not.toThrow()
    expect(client.status).toBe("disconnected")
  })

  it("unsubscribes message handlers returned by on()", () => {
    const client = connectHmr({
      url: "http://example.test/hmr",
      createEventSource: url => new FakeEventSource(url),
    })
    const seen: string[][] = []
    const unsubscribe = client.on("update", message => seen.push(message.modules))
    FakeEventSource.instances[0]!.emit(encodeHmrMessage({ type: "update", modules: ["a"] }))
    unsubscribe()
    FakeEventSource.instances[0]!.emit(encodeHmrMessage({ type: "update", modules: ["b"] }))
    expect(seen).toEqual([["a"]])
    client.close()
  })

  it("decodes string, Uint8Array and ArrayBuffer payloads and ignores junk", () => {
    const client = connectHmr({
      url: "http://example.test/hmr",
      transport: "ws",
      cacheBust: false,
      createWebSocket: url => new FakeWebSocket(url),
    })
    const updates: string[][] = []
    client.on("update", message => updates.push(message.modules))
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    socket.emit(encodeHmrMessage({ type: "update", modules: ["string"] }))
    socket.emit(new TextEncoder().encode(encodeHmrMessage({ type: "update", modules: ["bytes"] })))
    socket.emit(
      new TextEncoder().encode(encodeHmrMessage({ type: "update", modules: ["arraybuffer"] }))
        .buffer,
    )
    // 数字 / 非法 JSON / 服务端不认识的消息都不应触发回调。
    socket.emit(12345)
    socket.emit("not json")
    socket.emit(JSON.stringify({ type: "hello" }))
    expect(updates).toEqual([["string"], ["bytes"], ["arraybuffer"]])
    client.close()
  })

  it("dispatches to onMessage before type-specific listeners", () => {
    const order: string[] = []
    const client = connectHmr({
      url: "http://example.test/hmr",
      createEventSource: url => new FakeEventSource(url),
      onMessage: message => order.push(`onMessage:${message.type}`),
    })
    client.on("update", () => order.push("handler:update"))
    FakeEventSource.instances[0]!.emit(encodeHmrMessage({ type: "update", modules: ["x"] }))
    expect(order).toEqual(["onMessage:update", "handler:update"])
    client.close()
  })
})

describe("resolveHmrEndpoint", () => {
  it("keeps explicit urls and defaults to /hmr", () => {
    expect(resolveHmrEndpoint("http://x/custom")).toBe("http://x/custom")
    expect(resolveHmrEndpoint()).toContain("/hmr")
  })

  it("resolves against location when present", () => {
    const g = globalThis as { location?: { href?: string } }
    const saved = g.location
    g.location = { href: "http://app.test/some/deep/page" }
    try {
      expect(resolveHmrEndpoint()).toBe("http://app.test/hmr")
      expect(resolveHmrEndpoint("/custom")).toBe("/custom")
    } finally {
      if (saved === undefined) delete g.location
      else g.location = saved
    }
  })
})

function fakeRegistry(): KikoHmrRegistry & { updates: [string, unknown][] } {
  const updates: [string, unknown][] = []
  const registry = {
    updates,
    beginModule() {},
    endModule() {},
    ref(_moduleId: string, _name: string, impl: unknown) {
      return impl
    },
    moduleUpdated(moduleId: string, mod: unknown) {
      updates.push([moduleId, mod])
    },
    takeSignal() {
      return null
    },
  }
  return registry
}

function appliedClient(
  options: HmrClientOptions & {
    registry?: KikoHmrRegistry | null
    loadModule?: (url: string) => Promise<unknown>
    onReload?: (m: { type: "reload"; reason?: string }) => void
    onError?: (e: unknown, id: string) => void
  } = {},
) {
  return ensureHmrClient({
    url: "http://example.test/hmr",
    registry: fakeRegistry(),
    createEventSource: url => new FakeEventSource(url),
    ...options,
  })
}

describe("ensureHmrClient / acceptHmrModule", () => {
  it("is a global singleton and re-imports unmanaged modules", async () => {
    const registry = fakeRegistry()
    const loaded: string[] = []
    const applied = ensureHmrClient({
      url: "http://example.test/hmr",
      registry,
      createEventSource: url => new FakeEventSource(url),
      loadModule: async url => {
        loaded.push(url)
        return { tag: "fresh" }
      },
    })
    expect(ensureHmrClient()).toBe(applied)
    expect(acceptHmrModule("src/counter.tsx", { url: "http://example.test/counter.tsx" })).toBe(
      applied,
    )

    FakeEventSource.instances[0]!.emit(
      encodeHmrMessage({ type: "update", modules: ["src/counter.tsx"] }),
    )
    await tick()
    expect(loaded.length).toBe(1)
    expect(loaded[0]).toContain("http://example.test/counter.tsx")
    expect(loaded[0]).toContain("kiko-hmr=")
    expect(registry.updates).toEqual([["src/counter.tsx", { tag: "fresh" }]])
    applied.close()
  })

  it("applies host defaults from globalThis.__KIKO_HMR__", async () => {
    const loaded: string[] = []
    hostConfig()["__KIKO_HMR__"] = {
      url: "http://host.test/hmr",
      registry: fakeRegistry(),
      createEventSource: (url: string) => new FakeEventSource(url),
      loadModule: async (url: string) => {
        loaded.push(url)
        return {}
      },
    }
    const applied = ensureHmrClient()
    // 宿主全局配置里的端点生效（并带上开发期 cache-buster）。
    expect(FakeEventSource.instances[0]!.url).toMatch(/^http:\/\/host\.test\/hmr\?kiko-dev=\d+$/)
    expect(applied.registry).not.toBeNull()
    // 宿主配置的 loadModule 也生效。
    applied.register("src/counter.tsx", { url: "http://host.test/counter.tsx" })
    FakeEventSource.instances[0]!.emit(
      encodeHmrMessage({ type: "update", modules: ["src/counter.tsx"] }),
    )
    await tick()
    expect(loaded.length).toBe(1)
    expect(loaded[0]).toContain("http://host.test/counter.tsx")
    applied.close()
  })

  it("lets explicit options override host defaults", () => {
    hostConfig()["__KIKO_HMR__"] = {
      url: "http://host.test/hmr",
      registry: fakeRegistry(),
      createEventSource: (url: string) => new FakeEventSource(url),
    }
    ensureHmrClient({
      url: "http://explicit.test/hmr",
      createEventSource: url => new FakeEventSource(url),
    })
    expect(FakeEventSource.instances[0]!.url).toContain("http://explicit.test/hmr")
    ensureHmrClient().close()
  })

  it("busts module re-imports uniquely across page sessions", async () => {
    const realNow = Date.now
    const loaded: string[] = []
    const registry = fakeRegistry()
    const load = async (url: string): Promise<unknown> => {
      loaded.push(url)
      return {}
    }
    try {
      Date.now = () => 1000
      const first = ensureHmrClient({
        url: "http://example.test/hmr",
        registry,
        createEventSource: url => new FakeEventSource(url),
        loadModule: load,
      })
      first.register("src/counter.tsx", { url: "http://example.test/counter.tsx" })
      FakeEventSource.instances
        .at(-1)!
        .emit(encodeHmrMessage({ type: "update", modules: ["src/counter.tsx"] }))
      await tick()
      first.close()

      // 整页刷新：客户端单例重建，自增计数从 1 重新开始。
      resetHmrClient()
      Date.now = () => 9000
      const second = ensureHmrClient({
        url: "http://example.test/hmr",
        registry,
        createEventSource: url => new FakeEventSource(url),
        loadModule: load,
      })
      second.register("src/counter.tsx", { url: "http://example.test/counter.tsx" })
      FakeEventSource.instances
        .at(-1)!
        .emit(encodeHmrMessage({ type: "update", modules: ["src/counter.tsx"] }))
      await tick()
      second.close()
    } finally {
      Date.now = realNow
    }

    expect(loaded.length).toBe(2)
    // 计数相同也不会撞上上一次会话缓存住的 URL。
    expect(loaded[0]).toContain("kiko-hmr=1000-1")
    expect(loaded[1]).toContain("kiko-hmr=9000-1")
    expect(loaded[0]).not.toBe(loaded[1])
  })

  it("increments the reload counter across multiple updates in one session", async () => {
    const loaded: string[] = []
    const applied = appliedClient({
      loadModule: async url => {
        loaded.push(url)
        return {}
      },
    })
    applied.register("src/counter.tsx", { url: "http://example.test/counter.tsx" })
    FakeEventSource.instances[0]!.emit(
      encodeHmrMessage({ type: "update", modules: ["src/counter.tsx"] }),
    )
    await tick()
    FakeEventSource.instances[0]!.emit(
      encodeHmrMessage({ type: "update", modules: ["src/counter.tsx"] }),
    )
    await tick()
    expect(loaded.length).toBe(2)
    expect(loaded[0]).toContain("-1")
    expect(loaded[1]).toContain("-2")
    applied.close()
  })

  it("leaves bundler-managed modules to import.meta.hot", async () => {
    const registry = fakeRegistry()
    let loaded = 0
    const applied = ensureHmrClient({
      url: "http://example.test/hmr",
      registry,
      createEventSource: url => new FakeEventSource(url),
      loadModule: async () => {
        loaded++
        return {}
      },
    })
    applied.register("src/app.tsx", { url: "http://example.test/app.tsx", managed: true })
    FakeEventSource.instances[0]!.emit(
      encodeHmrMessage({ type: "update", modules: ["src/app.tsx"] }),
    )
    await tick()
    expect(loaded).toBe(0)
    expect(registry.updates).toEqual([])
    applied.close()
  })

  it("updates the registry without re-importing when a module has no url", async () => {
    const registry = fakeRegistry()
    let loaded = 0
    const applied = ensureHmrClient({
      url: "http://example.test/hmr",
      registry,
      createEventSource: url => new FakeEventSource(url),
      loadModule: async () => {
        loaded++
        return {}
      },
    })
    applied.register("src/store.ts")
    FakeEventSource.instances[0]!.emit(
      encodeHmrMessage({ type: "update", modules: ["src/store.ts"] }),
    )
    await tick()
    expect(loaded).toBe(0)
    expect(registry.updates).toEqual([["src/store.ts", null]])
    applied.close()
  })

  it("routes reload messages to the configured handler", async () => {
    const reloads: string[] = []
    const applied = ensureHmrClient({
      url: "http://example.test/hmr",
      registry: fakeRegistry(),
      createEventSource: url => new FakeEventSource(url),
      onReload: message => reloads.push(message.reason ?? ""),
    })
    FakeEventSource.instances[0]!.emit(encodeHmrMessage({ type: "reload", reason: "boom" }))
    await tick()
    expect(reloads).toEqual(["boom"])
    applied.close()
  })

  it("falls back to location.reload() for reload messages when no handler is given", async () => {
    const g = globalThis as { location?: { reload?: () => void } }
    const saved = g.location
    let reloads = 0
    g.location = { reload: () => reloads++ }
    try {
      const applied = appliedClient()
      FakeEventSource.instances[0]!.emit(encodeHmrMessage({ type: "reload", reason: "boom" }))
      await tick()
      expect(reloads).toBe(1)
      applied.close()
    } finally {
      if (saved === undefined) delete g.location
      else g.location = saved
    }
  })

  it("reports re-import failures instead of throwing", async () => {
    const failures: string[] = []
    const applied = ensureHmrClient({
      url: "http://example.test/hmr",
      registry: fakeRegistry(),
      createEventSource: url => new FakeEventSource(url),
      loadModule: async () => {
        throw new Error("nope")
      },
      onError: (_error, moduleId) => failures.push(moduleId),
    })
    applied.register("src/x.tsx", { url: "http://example.test/x.tsx" })
    FakeEventSource.instances[0]!.emit(encodeHmrMessage({ type: "update", modules: ["src/x.tsx"] }))
    await tick()
    expect(failures).toEqual(["src/x.tsx"])
    applied.close()
  })

  it("reloads once per batch when several modules cannot be hot-replaced", async () => {
    const reloads: string[] = []
    const applied = ensureHmrClient({
      url: "http://example.test/hmr",
      registry: fakeRegistry(),
      createEventSource: url => new FakeEventSource(url),
      onReload: message => reloads.push(message.reason ?? ""),
    })
    FakeEventSource.instances[0]!.emit(
      encodeHmrMessage({ type: "update", modules: ["src/unknown-a.ts", "src/unknown-b.ts"] }),
    )
    await tick()
    expect(reloads.length).toBe(1)
    expect(reloads[0]).toContain("unknown module update")
    // 下一批更新允许再次请求 reload（reloadRequested 按批次重置）。
    FakeEventSource.instances[0]!.emit(
      encodeHmrMessage({ type: "update", modules: ["src/unknown-c.ts"] }),
    )
    await tick()
    expect(reloads.length).toBe(2)
    applied.close()
  })

  it("falls back to location.reload() for unknown-module reloads when no handler is given", async () => {
    const g = globalThis as { location?: { reload?: () => void } }
    const saved = g.location
    let reloads = 0
    g.location = { reload: () => reloads++ }
    try {
      const applied = appliedClient()
      FakeEventSource.instances[0]!.emit(
        encodeHmrMessage({ type: "update", modules: ["src/unknown.ts"] }),
      )
      await tick()
      expect(reloads).toBe(1)
      applied.close()
    } finally {
      if (saved === undefined) delete g.location
      else g.location = saved
    }
  })

  it("requests a reload when there is no HMR registry", async () => {
    const reloads: string[] = []
    const applied = ensureHmrClient({
      url: "http://example.test/hmr",
      registry: null,
      createEventSource: url => new FakeEventSource(url),
      onReload: message => reloads.push(message.reason ?? ""),
    })
    applied.register("src/counter.tsx", { url: "http://example.test/counter.tsx" })
    FakeEventSource.instances[0]!.emit(
      encodeHmrMessage({ type: "update", modules: ["src/counter.tsx"] }),
    )
    await tick()
    expect(reloads.length).toBe(1)
    expect(reloads[0]).toContain("no HMR registry")
    applied.close()
  })

  it("close() closes the underlying client and clears registered modules", async () => {
    const registry = fakeRegistry()
    const applied = ensureHmrClient({
      url: "http://example.test/hmr",
      registry,
      createEventSource: url => new FakeEventSource(url),
      loadModule: async () => ({}),
    })
    applied.register("src/counter.tsx", { url: "http://example.test/counter.tsx" })
    applied.close()
    expect(FakeEventSource.instances[0]!.closed).toBe(true)
    // 关闭后模块登记已清空：迟到更新会走 unknown-module 兜底而不是重新导入。
    FakeEventSource.instances[0]!.emit(
      encodeHmrMessage({ type: "update", modules: ["src/counter.tsx"] }),
    )
    await tick()
    expect(registry.updates).toEqual([])
  })
})

describe("unknown module update fallback", () => {
  it("requests a full reload when an update targets an unregistered module", async () => {
    const reloads: string[] = []
    const applied = ensureHmrClient({
      url: "http://example.test/hmr",
      registry: fakeRegistry(),
      createEventSource: url => new FakeEventSource(url),
      onReload: message => reloads.push(message.reason ?? ""),
    })
    FakeEventSource.instances[0]!.emit(
      encodeHmrMessage({ type: "update", modules: ["src/util.ts"] }),
    )
    await tick()
    expect(reloads.length).toBe(1)
    expect(reloads[0]).toContain("src/util.ts")
    applied.close()
  })
})

describe("connectHmr over a real local WebSocket server", () => {
  it("connects, receives updates and sends client messages", async () => {
    const received: unknown[] = []
    const hmr = createBunHmr({ heartbeatMs: 0, onMessage: message => received.push(message) })
    const server = Bun.serve({
      port: 0,
      fetch: (request, srv) => hmr.fetch(request, srv) ?? new Response("nope", { status: 404 }),
      websocket: hmr.websocket,
    })
    try {
      const statuses: string[] = []
      const client = connectHmr({
        url: `ws://127.0.0.1:${server.port}/hmr`,
        transport: "ws",
        cacheBust: false,
        onStatus: status => statuses.push(status),
      })
      const updates: string[][] = []
      client.on("update", message => updates.push(message.modules))
      await waitFor(() => client.status === "connected")
      expect(statuses).toEqual(["connecting", "connected"])
      expect(client.transport).toBe("ws")

      hmr.publish("src/app.tsx")
      await waitFor(() => updates.length > 0)
      expect(updates).toEqual([["src/app.tsx"]])

      client.send({ type: "hello", version: 1 })
      await waitFor(() => received.length > 0)
      expect(received).toEqual([{ type: "hello", version: 1 }])

      client.close()
      expect(client.status).toBe("disconnected")
    } finally {
      server.stop(true)
      hmr.close()
    }
  })

  it("decodes binary frames sent by a real WebSocket server", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(request, srv) {
        if (srv.upgrade(request)) return undefined
        return new Response("no", { status: 400 })
      },
      websocket: {
        open(ws) {
          ws.send(new TextEncoder().encode(encodeHmrMessage({ type: "update", modules: ["u8"] })))
          ws.send(
            new TextEncoder().encode(encodeHmrMessage({ type: "update", modules: ["ab"] })).buffer,
          )
          ws.send(encodeHmrMessage({ type: "update", modules: ["str"] }))
          ws.send(JSON.stringify({ type: "reload", reason: "why" }))
        },
        message() {},
        close() {},
      },
    })
    try {
      const updates: string[][] = []
      const reloads: string[] = []
      const client = connectHmr({
        url: `ws://127.0.0.1:${server.port}/hmr`,
        transport: "ws",
        cacheBust: false,
      })
      client.on("update", message => updates.push(message.modules))
      client.on("reload", message => reloads.push(message.reason ?? ""))
      await waitFor(() => updates.length >= 3)
      expect(updates).toEqual([["u8"], ["ab"], ["str"]])
      expect(reloads).toEqual(["why"])
      client.close()
    } finally {
      server.stop(true)
    }
  })
})

describe("connectHmr over a real local HTTP SSE server", () => {
  it("receives the connected handshake and a published update through EventSource", async () => {
    // Bun 没有内置 EventSource；用真实 HTTP 流的最小适配器驱动 onopen/onmessage。
    const hmr = createBunHmr({ heartbeatMs: 0 })
    const server = Bun.serve({
      port: 0,
      fetch: (request, srv) => hmr.fetch(request, srv) ?? new Response("nope", { status: 404 }),
      websocket: hmr.websocket,
    })
    const abort = new AbortController()
    try {
      const client = connectHmr({
        url: `http://127.0.0.1:${server.port}/hmr`,
        cacheBust: false,
        createEventSource: url => {
          const source: HmrEventSourceLike = {
            onopen: null,
            onmessage: null,
            onerror: null,
            close() {
              abort.abort()
            },
          }
          void (async () => {
            try {
              const response = await fetch(url, { signal: abort.signal })
              source.onopen?.({})
              const reader = response.body!.getReader()
              const decoder = new TextDecoder()
              let buffer = ""
              for (;;) {
                const { value, done } = await reader.read()
                if (done) break
                buffer += decoder.decode(value, { stream: true })
                for (;;) {
                  const end = buffer.indexOf("\n\n")
                  if (end === -1) break
                  const frame = buffer.slice(0, end)
                  buffer = buffer.slice(end + 2)
                  const line = frame.split("\n").find(l => l.startsWith("data: "))
                  if (line) source.onmessage?.({ data: line.slice("data: ".length) })
                }
              }
            } catch {
              source.onerror?.({})
            }
          })()
          return source
        },
      })
      const updates: string[][] = []
      client.on("update", message => updates.push(message.modules))
      await waitFor(() => client.status === "connected")
      hmr.publish("src/over-http.tsx")
      await waitFor(() => updates.length > 0)
      expect(updates).toEqual([["src/over-http.tsx"]])
      client.close()
    } finally {
      abort.abort()
      server.stop(true)
      hmr.close()
    }
  })
})
