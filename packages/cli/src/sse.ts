/**
 * Minimal SSE full-page-reload hub for `kiko dev`.
 *
 * The client side is a tiny EventSource listener injected into the dev client
 * bundle (see build-client). Component-level HMR is intentionally not wired
 * here: every rebuild / server-module change triggers a full reload, which keeps
 * hydration and SSR state consistent without transform risk.
 */
export interface ReloadHub {
  /** Handle GET /__kiko/hmr; returns null for other requests. */
  handle(request: Request): Response | null
  /** Broadcast a named event ("reload") to all connected browsers. */
  broadcast(event: string, data?: unknown): void
  /** Close all streams and timers. */
  close(): void
  readonly clients: number
}

const HEARTBEAT_MS = 10_000

export function createReloadHub(): ReloadHub {
  const controllers = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const encoder = new TextEncoder()
  let timer: ReturnType<typeof setInterval> | null = null
  let closed = false

  const send = (controller: ReadableStreamDefaultController<Uint8Array>, text: string): boolean => {
    try {
      controller.enqueue(encoder.encode(text))
      return true
    } catch {
      return false
    }
  }

  const cleanup = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
    controllers.delete(controller)
    if (controllers.size === 0 && timer) {
      clearInterval(timer)
      timer = null
    }
  }

  const ensureTimer = (): void => {
    if (timer) return
    timer = setInterval(() => {
      for (const controller of [...controllers]) {
        if (!send(controller, ": ping\n\n")) cleanup(controller)
      }
    }, HEARTBEAT_MS)
    // Never keep a process alive only for SSE heartbeats.
    ;(timer as { unref?: () => void }).unref?.()
  }

  return {
    get clients() {
      return controllers.size
    },
    handle(request: Request): Response | null {
      const url = new URL(request.url)
      if (url.pathname !== "/__kiko/hmr") return null
      if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405 })
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controllers.add(controller)
          send(controller, ": connected\n\n")
          ensureTimer()
        },
        cancel(controller) {
          if (controller) cleanup(controller)
        },
      })
      return new Response(stream, {
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        },
      })
    },
    broadcast(event: string, data?: unknown): void {
      if (closed) return
      const payload = `event: ${event}\ndata: ${JSON.stringify(data ?? {})}\n\n`
      for (const controller of [...controllers]) {
        if (!send(controller, payload)) cleanup(controller)
      }
    },
    close(): void {
      closed = true
      if (timer) {
        clearInterval(timer)
        timer = null
      }
      for (const controller of [...controllers]) {
        try {
          controller.close()
        } catch {
          // already closed
        }
      }
      controllers.clear()
    },
  }
}
