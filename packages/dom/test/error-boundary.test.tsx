/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll } from "bun:test"
import { jsx } from "../src/jsx-runtime"
import { ErrorBoundary, Suspend } from "../src/flow"
import { createSignal } from "../src/signal"
import { Signal } from "signal-polyfill"
import { effect } from "@kikojs/signal"

beforeAll(async () => {
  await import("./setup")
})

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

const Throw = (): Node => {
  throw new Error("boom")
}

describe("ErrorBoundary", () => {
  it("renders children when no error", () => {
    const el = jsx("div", {
      children: ErrorBoundary({ children: () => jsx("span", { children: "ok" }) }),
    }) as HTMLElement
    expect(el.textContent).toBe("ok")
  })

  it("accepts already-evaluated (non-thunk) children and renders them", () => {
    const el = jsx("div", {
      children: ErrorBoundary({ children: jsx("span", { children: "bare" }) }),
    }) as HTMLElement
    expect(el.textContent).toBe("bare")
  })

  it("catches initial render error and swaps to fallback", () => {
    const el = jsx("div", {
      children: ErrorBoundary({
        fallback: jsx("span", { children: "caught" }),
        children: () => jsx(Throw, {}),
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("caught")
  })

  it("passes the error to a fallback function", () => {
    const el = jsx("div", {
      children: ErrorBoundary({
        fallback: (e: unknown) => jsx("span", { children: `err: ${(e as Error).message}` }),
        children: () => jsx(Throw, {}),
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("err: boom")
  })

  it("fires onError with the thrown value", () => {
    let captured: unknown = null
    jsx("div", {
      children: ErrorBoundary({
        onError: (e: unknown) => {
          captured = e
        },
        fallback: null,
        children: () => {
          throw new Error("cb")
        },
      }),
    })
    expect((captured as Error)?.message).toBe("cb")
  })

  it("catches a signal-driven re-render error", async () => {
    const s = createSignal(0)
    const Comp = (): Node => {
      const v = s.get()
      if (v === 2) throw new Error("re-render boom")
      return jsx("span", { children: `v=${v}` }) as Node
    }
    const el = jsx("div", {
      children: ErrorBoundary({
        fallback: jsx("span", { children: "fallback" }),
        children: Comp,
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("v=0")
    s.set(1)
    await flush()
    expect(el.textContent).toBe("v=1")
    s.set(2)
    await flush()
    expect(el.textContent).toBe("fallback")
  })

  it("treats a function children as a render thunk and re-runs it on signal reads", async () => {
    // 文档约定：函数 children 是渲染 thunk（不是只执行一次的组件），thunk 内读取
    // 的信号会成为依赖；signal 变化时 thunk 重跑、整个子树重建。
    const s = createSignal(0)
    const reset = new Signal.State<unknown>(undefined)
    let thunkRuns = 0
    const el = jsx("div", {
      children: ErrorBoundary({
        resetSignal: reset,
        fallback: "fb",
        children: () => {
          thunkRuns++
          return jsx("span", { children: `v=${s.get()}` }) as Node
        },
      }),
    }) as HTMLElement
    const firstSpan = el.querySelector("span")
    expect(el.textContent).toBe("v=0")
    expect(thunkRuns).toBe(1)

    s.set(1)
    await flush()
    expect(el.textContent).toBe("v=1")
    expect(thunkRuns).toBe(2)
    // thunk re-run produces a fresh node tree, not an in-place binding update.
    expect(el.querySelector("span")).not.toBe(firstSpan)
  })

  it("re-runs a component function passed directly as children when it reads a signal", async () => {
    // 组件函数与渲染 thunk 在 JS 里不可区分；直接传组件函数（children: Comp）
    // 会被当作 thunk 求值，因此读取 signal 的组件体会重跑。这是文档化的例外；
    // 要保持“组件只执行一次”，请写 <ErrorBoundary><Comp /></ErrorBoundary>。
    const s = createSignal(0)
    let runs = 0
    const Comp = (): Node => {
      runs++
      return jsx("span", { children: `v=${s.get()}` }) as Node
    }
    const el = jsx("div", {
      children: ErrorBoundary({ fallback: "fb", children: Comp }),
    }) as HTMLElement
    expect(el.textContent).toBe("v=0")
    expect(runs).toBe(1)

    s.set(1)
    await flush()
    expect(el.textContent).toBe("v=1")
    expect(runs).toBe(2)
  })

  it("runs a lazily constructed component child once and updates its bindings in place", async () => {
    // JSX 写法传入的是 KikoLazy 占位：组件体在 computed 之外 realize 并缓存，
    // 组件体内读取的 signal 只驱动绑定，不会让组件函数重跑。
    const s = createSignal(0)
    let runs = 0
    const Comp = (): Node => {
      runs++
      return jsx("span", { children: s }) as Node
    }
    const el = jsx("div", {
      children: ErrorBoundary({ fallback: "fb", children: jsx(Comp, null) }),
    }) as HTMLElement
    const firstSpan = el.querySelector("span")
    expect(el.textContent).toBe("0")
    expect(runs).toBe(1)

    s.set(1)
    await flush()
    expect(el.textContent).toBe("1")
    expect(runs).toBe(1)
    expect(el.querySelector("span")).toBe(firstSpan)
  })

  it("retries children after reset clears the error", async () => {
    const s = createSignal(0)
    const Comp = (): Node => {
      const v = s.get()
      if (v === 2) throw new Error("boom")
      return jsx("span", { children: `v=${v}` }) as Node
    }
    const reset = new Signal.State<unknown>(0)
    const el = jsx("div", {
      children: ErrorBoundary({
        resetSignal: reset,
        fallback: jsx("span", { children: "fb" }),
        children: Comp,
      }),
    }) as HTMLElement
    s.set(2)
    await flush()
    expect(el.textContent).toBe("fb")
    // Fix the cause, then write a distinct value to resetSignal to retry.
    s.set(5)
    await flush()
    reset.set(Date.now())
    await flush()
    await flush()
    expect(el.textContent).toBe("v=5")
  })

  it("disposes children watchers when swapping to fallback", async () => {
    const s = createSignal("orig")
    let renderCount = 0
    const Comp = (): Node => {
      renderCount++
      if (renderCount === 2) throw new Error("boom")
      return jsx("span", { children: s }) as Node
    }
    const el = jsx("div", {
      children: ErrorBoundary({
        fallback: jsx("span", { children: "fb" }),
        children: Comp,
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("orig")
    s.set("trigger-throw")
    await flush()
    expect(el.textContent).toBe("fb")
    // The disposed children binding must not mutate the fallback DOM.
    s.set("after")
    await flush()
    expect(el.textContent).toBe("fb")
  })

  it("isolates errors to the nearest boundary (nested)", async () => {
    const inner = createSignal(0)
    const Inner = (): Node => {
      if (inner.get() === 1) throw new Error("inner boom")
      return jsx("span", { children: "inner-ok" }) as Node
    }
    const outerSeen: unknown[] = []
    const el = jsx("div", {
      children: ErrorBoundary({
        fallback: () => jsx("span", { children: "outer-fb" }),
        onError: (e: unknown) => outerSeen.push(e),
        children: () =>
          jsx("section", {
            children: ErrorBoundary({
              fallback: () => jsx("span", { children: "inner-fb" }),
              children: Inner,
            }),
          }),
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("inner-ok")
    inner.set(1)
    await flush()
    // Inner boundary catches its own error; outer never sees it.
    expect(el.textContent).toBe("inner-fb")
    expect(outerSeen).toEqual([])
  })

  it("an onError callback that throws does not break the boundary", () => {
    const el = jsx("div", {
      children: ErrorBoundary({
        onError: () => {
          throw new Error("onError boom")
        },
        fallback: "fb",
        children: () => {
          throw new Error("children boom")
        },
      }),
    }) as HTMLElement
    // onError 是用户代码：抛错不得阻止 fallback 挂载
    expect(el.textContent).toBe("fb")
  })

  it("keeps showing the fallback while the children keep throwing", async () => {
    const s = createSignal(0)
    const Comp = (): Node => {
      s.get()
      throw new Error("always")
    }
    const el = jsx("div", {
      children: ErrorBoundary({
        fallback: "fb",
        children: Comp,
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("fb")
    s.set(1)
    await flush()
    // 仍处于错误态：children 通知被忽略，不进入重试循环
    expect(el.textContent).toBe("fb")
  })
})

describe("ErrorBoundary — errorSignal and retries", () => {
  it("exposes the thrown error on errorSignal and clears it on a successful retry", async () => {
    const errorSignal = new Signal.State<unknown>(null)
    const reset = new Signal.State(0)
    let shouldFail = true
    const el = jsx("div", {
      children: ErrorBoundary({
        fallback: "fb",
        errorSignal,
        resetSignal: reset,
        children: () => {
          if (shouldFail) throw new Error("boom")
          return jsx("span", { children: "ok" })
        },
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("fb")
    expect((errorSignal.get() as Error).message).toBe("boom")

    shouldFail = false
    reset.set(1)
    await flush()
    await flush()
    expect(el.textContent).toBe("ok")
    expect(errorSignal.get()).toBeNull()
  })

  it("a failing retry replaces the error and reports the new one", async () => {
    const errorSignal = new Signal.State<unknown>(null)
    const reset = new Signal.State(0)
    let attempt = 0
    const el = jsx("div", {
      children: ErrorBoundary({
        fallback: (e: unknown) => jsx("span", { children: `err:${(e as Error).message}` }),
        errorSignal,
        resetSignal: reset,
        children: () => {
          attempt++
          throw new Error(`boom${attempt}`)
        },
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("err:boom1")
    expect((errorSignal.get() as Error).message).toBe("boom1")

    reset.set(1)
    await flush()
    await flush()
    expect(attempt).toBe(2)
    expect(el.textContent).toBe("err:boom2")
    expect((errorSignal.get() as Error).message).toBe("boom2")
  })

  it("a bare lazy component that throws after creating an effect releases that effect", async () => {
    const count = createSignal(0)
    let runs = 0
    const Bad = (): Node => {
      effect(() => {
        count.get()
        runs++
      })
      throw new Error("boom")
    }
    const el = jsx("div", {
      children: ErrorBoundary({ fallback: "fb", children: jsx(Bad, null) }),
    }) as HTMLElement
    expect(el.textContent).toBe("fb")
    expect(runs).toBe(1)
    // The partial owner was disposed on the throw; count changes must not
    // keep running the detached effect.
    count.set(1)
    await flush()
    expect(runs).toBe(1)
  })
})

describe("ErrorBoundary — async errors", () => {
  it("routes an async Suspend rejection to the nearest ErrorBoundary", async () => {
    const reported: unknown[] = []
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const { promise, reject } = Promise.withResolvers<Node>()
      const Async = async (): Promise<Node> => promise
      const errorSignal = new Signal.State<unknown>(null)
      let seen: unknown
      const el = jsx("div", {
        children: ErrorBoundary({
          fallback: (e: unknown) => jsx("span", { children: `err:${(e as Error).message}` }),
          errorSignal,
          onError: (e: unknown) => {
            seen = e
          },
          children: () =>
            Suspend({
              fallback: "loading",
              children: jsx("div", { children: jsx(Async, {}) }),
            }),
        }),
      }) as HTMLElement
      expect(el.textContent).toBe("loading")
      reject(new Error("async boom"))
      await promise.catch(() => {})
      await flush()
      await flush()
      expect(el.textContent).toBe("err:async boom")
      expect((seen as Error).message).toBe("async boom")
      expect((errorSignal.get() as Error).message).toBe("async boom")
      expect(reported).toEqual([])
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })

  it("retries async children after reset clears the error", async () => {
    let fail = true
    let attempts = 0
    const reset = new Signal.State<unknown>(0)
    const errorSignal = new Signal.State<unknown>(null)
    const Async = async (): Promise<Node> => {
      attempts++
      if (fail) throw new Error("boom")
      return jsx("span", { children: "recovered" }) as Node
    }
    const el = jsx("div", {
      children: ErrorBoundary({
        fallback: "fb",
        resetSignal: reset,
        errorSignal,
        children: () =>
          Suspend({
            fallback: "loading",
            children: jsx("div", { children: jsx(Async, {}) }),
          }),
      }),
    }) as HTMLElement
    await flush()
    await flush()
    await flush()
    expect(el.textContent).toBe("fb")
    expect((errorSignal.get() as Error).message).toBe("boom")
    expect(attempts).toBe(1)
    fail = false
    reset.set(1)
    await flush()
    await flush()
    await flush()
    await flush()
    expect(el.textContent).toBe("recovered")
    expect(errorSignal.get()).toBeNull()
    expect(attempts).toBe(2)
  })

  it("isolates async errors to the nearest nested ErrorBoundary", async () => {
    const outerSeen: unknown[] = []
    const innerSeen: unknown[] = []
    const Async = async (): Promise<Node> => {
      throw new Error("inner boom")
    }
    const el = jsx("div", {
      children: ErrorBoundary({
        fallback: "outer-fb",
        onError: (e: unknown) => outerSeen.push(e),
        children: () =>
          ErrorBoundary({
            fallback: "inner-fb",
            onError: (e: unknown) => innerSeen.push(e),
            children: () => Suspend({ fallback: "loading", children: jsx(Async, {}) }),
          }),
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    await flush()
    await flush()
    await flush()
    expect(el.textContent).toBe("inner-fb")
    expect(innerSeen.length).toBe(1)
    expect(outerSeen).toEqual([])
  })

  it("routes an error thrown while materializing resolved async content to the boundary", async () => {
    const Boom = (): Node => {
      throw new Error("resolved boom")
    }
    // 延迟到 Suspend 物化解析值时再执行（构造 resolved 值时不能先跑组件体）。
    const LazyBoom = (): Node => jsx(Boom, {}) as Node
    const { promise, resolve } = Promise.withResolvers<Node>()
    const Async = async (): Promise<Node> => promise
    let seen: unknown
    const el = jsx("div", {
      children: ErrorBoundary({
        fallback: "fb",
        onError: (e: unknown) => {
          seen = e
        },
        children: () => Suspend({ fallback: "loading", children: jsx(Async, {}) }),
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    resolve(jsx(LazyBoom, {}) as Node)
    await promise
    await flush()
    await flush()
    expect(el.textContent).toBe("fb")
    expect((seen as Error).message).toBe("resolved boom")
  })
})
