import { describe, it, expect } from "bun:test"
import { createResource, createSignal, effect, type Resource } from "../src/index.ts"

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

function tick(): Promise<void> {
  return flush().then(flush)
}

describe("createResource", () => {
  it("loads data and clears loading", async () => {
    const resource = createResource(async () => "hello")
    expect(resource.loading.get()).toBe(true)
    await tick()
    expect(resource.data.get()).toBe("hello")
    expect(resource.loading.get()).toBe(false)
    expect(resource.error.get()).toBeNull()
    resource.dispose()
  })

  it("exposes initial value while first load is pending", async () => {
    const { promise, resolve } = Promise.withResolvers<string>()
    const resource = createResource(() => promise, { initial: "cached" })
    expect(resource.data.get()).toBe("cached")
    expect(resource.loading.get()).toBe(true)
    resolve("loaded")
    await tick()
    expect(resource.data.get()).toBe("loaded")
    expect(resource.loading.get()).toBe(false)
    resource.dispose()
  })

  it("captures errors without throwing", async () => {
    const resource = createResource(async () => {
      throw new Error("boom")
    })
    await tick()
    expect(resource.error.get()).toBeInstanceOf(Error)
    expect((resource.error.get() as Error).message).toBe("boom")
    expect(resource.data.get()).toBeUndefined()
    expect(resource.loading.get()).toBe(false)
    resource.dispose()
  })

  it("refetch re-runs the fetcher", async () => {
    let calls = 0
    const resource = createResource(async () => ++calls)
    await tick()
    expect(resource.data.get()).toBe(1)
    resource.refetch()
    await tick()
    expect(resource.data.get()).toBe(2)
    resource.dispose()
  })

  it("re-fetches when source dependencies change", async () => {
    const id = createSignal(1)
    const resource = createResource(async source => `user:${source}`, { source: () => id.get() })
    await tick()
    expect(resource.data.get()).toBe("user:1")
    id.set(2)
    await tick()
    expect(resource.data.get()).toBe("user:2")
    resource.dispose()
  })

  it("ignores stale results when a newer fetch supersedes", async () => {
    const { promise, resolve } = Promise.withResolvers<string>()
    let calls = 0
    const resource = createResource(async () => {
      calls++
      return calls === 1 ? promise : "second"
    })
    // 第一次请求挂起中触发 refetch，第二次先完成
    resource.refetch()
    await tick()
    expect(resource.data.get()).toBe("second")
    resolve("first")
    await tick()
    // 迟到的旧结果不得覆盖
    expect(resource.data.get()).toBe("second")
    resource.dispose()
  })

  it("dispose stops updates; auto-disposes inside an effect", async () => {
    const resource = createResource(async () => "value")
    resource.dispose()
    await tick()
    expect(resource.data.get()).toBeUndefined()

    let inner: Resource<number> | null = null
    const stop = effect(() => {
      inner = createResource(async () => 42)
    })
    await tick()
    expect(inner!.data.get()).toBe(42)
    stop()
    expect(inner!.dispose).toBeDefined()
  })

  it("auto-disposes resources created inside an effect when the effect re-runs", async () => {
    const trigger = createSignal(0)
    const resources: Resource<string>[] = []
    const never = new Promise<string>(() => {})

    const stop = effect(() => {
      trigger.get()
      resources.push(createResource(() => never))
    })
    await tick()
    expect(resources).toHaveLength(1)
    expect(resources[0]!.loading.get()).toBe(true)

    trigger.set(1)
    await tick()
    expect(resources).toHaveLength(2)
    // 旧 resource 被自动 dispose：loading 被复位，不再停留在 pending
    expect(resources[0]!.loading.get()).toBe(false)
    // 新 resource 仍然存活并处于加载中
    expect(resources[1]!.loading.get()).toBe(true)

    stop()
    expect(resources[1]!.loading.get()).toBe(false)
  })

  it("refetch clears a previous error before retrying", async () => {
    let fail = true
    const resource = createResource(async () => {
      if (fail) throw new Error("boom")
      return "ok"
    })
    await tick()
    expect(resource.error.get()).toBeInstanceOf(Error)
    fail = false
    resource.refetch()
    await tick()
    expect(resource.error.get()).toBeNull()
    expect(resource.data.get()).toBe("ok")
    expect(resource.loading.get()).toBe(false)
    resource.dispose()
  })

  it("refetch re-enters loading state synchronously", () => {
    let calls = 0
    const resource = createResource(async () => ++calls)
    // 首次 effect 运行是同步的，但 fetch 本身异步
    expect(resource.loading.get()).toBe(true)
    resource.refetch()
    expect(resource.loading.get()).toBe(true)
    resource.dispose()
  })

  it("dispose then refetch is a no-op", async () => {
    let calls = 0
    const resource = createResource(async () => ++calls)
    await tick()
    expect(resource.data.get()).toBe(1)
    resource.dispose()
    resource.refetch()
    await tick()
    // 已 dispose：不启动新请求，状态保持不变
    expect(calls).toBe(1)
    expect(resource.data.get()).toBe(1)
    expect(resource.loading.get()).toBe(false)
    expect(resource.error.get()).toBeNull()
  })

  it("dispose is idempotent", async () => {
    const resource = createResource(async () => "x")
    resource.dispose()
    expect(() => resource.dispose()).not.toThrow()
    await tick()
    expect(resource.data.get()).toBeUndefined()
  })

  it("captures a throwing source getter into error state", async () => {
    const resource = createResource(async () => "x", {
      source: () => {
        throw new Error("source boom")
      },
    })
    // 首次 effect 同步运行:source 抛错立即落入 error 态并复位 loading
    expect(resource.loading.get()).toBe(false)
    expect((resource.error.get() as Error).message).toBe("source boom")
    expect(resource.data.get()).toBeUndefined()
    await tick()
    expect(resource.loading.get()).toBe(false)
    resource.dispose()
  })

  it("dispose while a fetch is in flight resets loading", async () => {
    const { promise } = Promise.withResolvers<string>()
    const resource = createResource(() => promise)
    expect(resource.loading.get()).toBe(true)
    // 修复前:finally 里的 `!disposed` 守卫让 loading 永久卡 true
    resource.dispose()
    expect(resource.loading.get()).toBe(false)
  })
})

describe("createResource — abort support", () => {
  it("passes an AbortSignal and aborts previous requests on refetch/dispose", async () => {
    const signals: AbortSignal[] = []
    let calls = 0
    const resource = createResource(async (_source, ctx) => {
      calls++
      signals.push(ctx.signal)
      return new Promise<string>((resolve, reject) => {
        ctx.signal.addEventListener("abort", () => reject(new Error("aborted")))
        setTimeout(() => resolve("v"), 20)
      })
    })
    await new Promise(r => setTimeout(r, 30))
    expect(calls).toBe(1)
    expect(signals[0]!.aborted).toBe(false)
    resource.refetch()
    expect(signals[0]!.aborted).toBe(true)
    resource.dispose()
    expect(signals[1]!.aborted).toBe(true)
  })

  it("does not treat signal reads inside the fetcher as effect dependencies", async () => {
    const source = createSignal(1)
    const extra = createSignal(0)
    let calls = 0
    const resource = createResource(
      async () => {
        calls++
        extra.get()
        return "x"
      },
      { source: () => source.get() },
    )
    await new Promise(r => setTimeout(r, 10))
    expect(calls).toBe(1)
    extra.set(1)
    await new Promise(r => setTimeout(r, 10))
    expect(calls).toBe(1)
    resource.dispose()
  })
})

describe("createResource — manual mode", () => {
  it("does not auto-load or subscribe until load() is called", async () => {
    let calls = 0
    const resource = createResource(
      async (source: unknown) => {
        calls++
        return `got:${String(source)}`
      },
      { manual: true },
    )
    expect(calls).toBe(0)
    expect(resource.loading.get()).toBe(false)
    expect(resource.data.get()).toBeUndefined()

    const result = await resource.load("x")
    expect(result).toBe("got:x")
    expect(calls).toBe(1)
    expect(resource.data.get()).toBe("got:x")
    expect(await resource.ready).toBe("got:x")
    resource.dispose()
  })

  it("refetch re-runs and ready tracks the latest promise", async () => {
    let calls = 0
    const resource = createResource(
      async () => {
        calls++
        return calls
      },
      { manual: true },
    )
    void resource.load()
    await resource.ready
    expect(resource.data.get()).toBe(1)
    resource.refetch()
    await resource.ready
    expect(resource.data.get()).toBe(2)
    resource.dispose()
  })

  it("source getter is read on explicit load when no override is passed", async () => {
    const id = createSignal(1)
    let calls = 0
    const resource = createResource(
      async (source: unknown) => {
        calls++
        return `v${String(source)}`
      },
      { manual: true, source: () => id.get() },
    )
    await resource.load()
    expect(calls).toBe(1)
    expect(resource.data.get()).toBe("v1")
    id.set(2)
    await tick()
    expect(calls).toBe(1)
    await resource.load()
    expect(resource.data.get()).toBe("v2")
    resource.dispose()
  })
})

describe("createResource — autoDispose", () => {
  it("manual resources dispose with their owning effect by default", async () => {
    let calls = 0
    let resource: Resource<number> | null = null
    const stop = effect(() => {
      resource = createResource(async () => ++calls, { manual: true })
    })
    const r = resource!
    expect(await r.load()).toBe(1)
    expect(calls).toBe(1)

    stop()
    // Disposed by the effect cleanup: further loads are no-ops.
    expect(await r.load()).toBeUndefined()
    expect(calls).toBe(1)
    expect(r.loading.get()).toBe(false)
  })

  it("autoDispose: false keeps a manual resource alive after its owning effect is disposed", async () => {
    let calls = 0
    let resource: Resource<number> | null = null
    const stop = effect(() => {
      resource = createResource(async () => ++calls, {
        manual: true,
        autoDispose: false,
      })
    })
    const r = resource!
    stop()
    expect(await r.load()).toBe(1)
    expect(calls).toBe(1)
    expect(r.loading.get()).toBe(false)
    r.dispose()
  })

  it("autoDispose: false also opts an auto-mode resource out of owner cleanup", async () => {
    let calls = 0
    let resource: Resource<number> | null = null
    const stop = effect(() => {
      resource = createResource(async () => ++calls, { autoDispose: false })
    })
    const r = resource!
    await tick()
    expect(calls).toBe(1)
    stop()
    // Auto-fetch effect still belonged to the outer effect and stopped, but the
    // resource itself was not disposed, so explicit loads still work.
    expect(await r.load()).toBe(2)
    expect(calls).toBe(2)
    r.dispose()
  })

  it("manual resources created outside any owner are not auto-disposed (onCleanup is a no-op)", async () => {
    let calls = 0
    const r = createResource(async () => ++calls, { manual: true })
    expect(await r.load()).toBe(1)
    expect(calls).toBe(1)
    expect(await r.load()).toBe(2)
    r.dispose()
  })
})
