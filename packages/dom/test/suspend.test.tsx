/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll } from "bun:test"
import { jsx, cleanupWatchers, toNodes } from "../src/jsx-runtime"
import { Suspend } from "../src/flow"
import { createSignal } from "../src/signal"
import { render } from "../src/render"
import { lazy } from "../src/lazy"
import { captureOwner } from "../src/owner"
import { effect } from "@kikojs/signal"

beforeAll(async () => {
  await import("./setup")
})

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

describe("Suspend", () => {
  it("shows fallback while a promise child is pending", async () => {
    const { promise, resolve } = Promise.withResolvers<Node>()
    const el = jsx("div", {
      children: Suspend({ fallback: jsx("span", { children: "loading" }), children: promise }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    resolve(jsx("span", { children: "loaded" }))
    await promise
    await flush()
    expect(el.textContent).toBe("loaded")
  })

  it("shows fallback while a promise array is pending", async () => {
    const { promise: a, resolve: ra } = Promise.withResolvers<Node>()
    const { promise: b, resolve: rb } = Promise.withResolvers<Node>()
    const el = jsx("div", {
      children: Suspend({
        fallback: jsx("span", { children: "loading" }),
        children: [a, b],
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    ra(jsx("span", { children: "A" }))
    await flush()
    expect(el.textContent).toBe("loading")
    rb(jsx("span", { children: "B" }))
    await Promise.all([a, b])
    await flush()
    expect(el.textContent).toBe("AB")
  })

  it("renders plain node children immediately", () => {
    const el = jsx("div", {
      children: Suspend({
        fallback: jsx("span", { children: "loading" }),
        children: jsx("span", { children: "ok" }),
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("ok")
  })

  it("renders plain node array children immediately", () => {
    const el = jsx("div", {
      children: Suspend({
        fallback: jsx("span", { children: "loading" }),
        children: [jsx("span", { children: "a" }), jsx("span", { children: "b" })],
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("ab")
  })

  it("does not update DOM after cleanup", async () => {
    const { promise, resolve } = Promise.withResolvers<Node>()
    const container = document.createElement("div")
    const el = jsx("div", {
      children: Suspend({ fallback: jsx("span", { children: "loading" }), children: promise }),
    }) as HTMLElement
    container.appendChild(el)
    cleanupWatchers(container)
    resolve(jsx("span", { children: "loaded" }))
    await promise
    await flush()
    expect(el.textContent).toBe("loading")
  })

  it("keeps fallback on async rejection", async () => {
    const reported: unknown[] = []
    const originalReportError = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => {
      reported.push(e)
    }
    try {
      const { promise, reject } = Promise.withResolvers<Node>()
      const el = jsx("div", {
        children: Suspend({ fallback: jsx("span", { children: "loading" }), children: promise }),
      }) as HTMLElement
      expect(el.textContent).toBe("loading")
      reject(new Error("boom"))
      await promise.catch(() => {})
      await flush()
      expect(el.textContent).toBe("loading")
      expect(reported.length).toBe(1)
      expect((reported[0] as Error).message).toBe("boom")
    } finally {
      // @ts-ignore
      globalThis.reportError = originalReportError
    }
  })

  it("keeps fallback if any promise in an array rejects", async () => {
    const reported: unknown[] = []
    const originalReportError = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => {
      reported.push(e)
    }
    try {
      const { promise: a, resolve: ra } = Promise.withResolvers<Node>()
      const { promise: b, reject: rb } = Promise.withResolvers<Node>()
      const el = jsx("div", {
        children: Suspend({
          fallback: jsx("span", { children: "loading" }),
          children: [a, b],
        }),
      }) as HTMLElement
      expect(el.textContent).toBe("loading")
      ra(jsx("span", { children: "A" }))
      rb(new Error("b failed"))
      await Promise.all([a.catch(() => {}), b.catch(() => {})])
      await flush()
      expect(el.textContent).toBe("loading")
      expect(reported.length).toBe(1)
      expect((reported[0] as Error).message).toBe("b failed")
    } finally {
      // @ts-ignore
      globalThis.reportError = originalReportError
    }
  })

  it("renders an async component used as JSX child inside Suspend", async () => {
    const { promise, resolve } = Promise.withResolvers<Node>()
    const AsyncComp = async (): Promise<Node> => promise
    const el = jsx("div", {
      children: Suspend({
        fallback: jsx("span", { children: "loading" }),
        // 异步组件作为 JSX 元素：jsx 返回 Promise<Node>，由 Suspend 处理
        children: jsx(AsyncComp, {}),
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    resolve(jsx("span", { children: "loaded" }))
    await promise
    await flush()
    expect(el.textContent).toBe("loaded")
  })

  it("renders an array of async JSX components", async () => {
    const { promise: a, resolve: ra } = Promise.withResolvers<Node>()
    const { promise: b, resolve: rb } = Promise.withResolvers<Node>()
    const AsyncA = async (): Promise<Node> => a
    const AsyncB = async (): Promise<Node> => b
    const el = jsx("div", {
      children: Suspend({
        fallback: jsx("span", { children: "loading" }),
        children: [jsx(AsyncA, {}), jsx(AsyncB, {})],
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    ra(jsx("span", { children: "A" }))
    rb(jsx("span", { children: "B" }))
    await Promise.all([a, b])
    await flush()
    expect(el.textContent).toBe("AB")
  })

  it("handles a mixed array of promises and plain nodes", async () => {
    const { promise, resolve } = Promise.withResolvers<Node>()
    const el = jsx("div", {
      children: Suspend({
        fallback: jsx("span", { children: "loading" }),
        children: [jsx("span", { children: "plain-" }), promise],
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    resolve(jsx("span", { children: "async" }))
    await promise
    await flush()
    expect(el.textContent).toBe("plain-async")
  })

  it("accepts thenable children, not only native promises", async () => {
    const { promise, resolve } = Promise.withResolvers<Node>()
    const thenable = { then: (onFulfilled: (v: Node) => void) => promise.then(onFulfilled) }
    const el = jsx("div", {
      children: Suspend({ fallback: jsx("span", { children: "loading" }), children: thenable }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    resolve(jsx("span", { children: "thenable" }))
    await promise
    await flush()
    expect(el.textContent).toBe("thenable")
  })

  it("re-renders when children signal changes, discarding stale results", async () => {
    const { promise: first, resolve: resolveFirst } = Promise.withResolvers<Node>()
    const { promise: second, resolve: resolveSecond } = Promise.withResolvers<Node>()
    const which = createSignal<unknown>(first)
    const el = jsx("div", {
      children: Suspend({
        fallback: jsx("span", { children: "loading" }),
        children: which,
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    which.set(second)
    await flush()
    // 旧 promise 迟到：不得渲染
    resolveFirst(jsx("span", { children: "stale" }))
    await first
    await flush()
    expect(el.textContent).toBe("loading")
    resolveSecond(jsx("span", { children: "fresh" }))
    await second
    await flush()
    expect(el.textContent).toBe("fresh")
  })

  it("swaps signal children directly when the value is a plain node", async () => {
    const which = createSignal<unknown>(jsx("span", { children: "a" }))
    const el = jsx("div", {
      children: Suspend({ fallback: jsx("span", { children: "loading" }), children: which }),
    }) as HTMLElement
    expect(el.textContent).toBe("a")
    which.set(jsx("span", { children: "b" }))
    await flush()
    expect(el.textContent).toBe("b")
  })

  it("treats a signal whose value is an array with promises as pending", async () => {
    const { promise, resolve } = Promise.withResolvers<Node>()
    const which = createSignal<unknown>([promise, jsx("span", { children: "x" })])
    const el = jsx("div", {
      children: Suspend({ fallback: jsx("span", { children: "loading" }), children: which }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    resolve(jsx("span", { children: "y" }))
    await promise
    await flush()
    expect(el.textContent).toBe("yx")
    // 信号再次变为普通数组：直接换入
    which.set([jsx("span", { children: "z" })])
    await flush()
    expect(el.textContent).toBe("z")
  })

  it("throws when a promise is rendered outside Suspend", () => {
    const { promise } = Promise.withResolvers<Node>()
    expect(() => jsx("div", { children: promise })).toThrow(/outside <Suspend>/)
    expect(() => toNodes(promise)).toThrow(/outside <Suspend>/)
  })
})

describe("Suspend — stale results and ownership", () => {
  it("ignores a stale rejection (no error report, no DOM change)", async () => {
    const { promise: first, reject: rejectFirst } = Promise.withResolvers<Node>()
    const { promise: second, resolve: resolveSecond } = Promise.withResolvers<Node>()
    const which = createSignal<unknown>(first)
    const errors: unknown[] = []
    const g = globalThis as unknown as { reportError?: unknown }
    const prev = g.reportError
    g.reportError = (e: unknown) => errors.push(e)
    try {
      const el = jsx("div", {
        children: Suspend({ fallback: jsx("span", { children: "loading" }), children: which }),
      }) as HTMLElement
      expect(el.textContent).toBe("loading")
      which.set(second)
      await flush()
      // The superseded promise rejects after the new generation started: it
      // must be dropped silently, not reported as an error.
      rejectFirst(new Error("stale failure"))
      await first.catch(() => {})
      await flush()
      expect(errors).toEqual([])
      expect(el.textContent).toBe("loading")

      resolveSecond(jsx("span", { children: "fresh" }))
      await second
      await flush()
      expect(el.textContent).toBe("fresh")
    } finally {
      g.reportError = prev
    }
  })

  it("recovers after a rejection when the signal supplies a new promise", async () => {
    const { promise: first, reject: rejectFirst } = Promise.withResolvers<Node>()
    const { promise: second, resolve: resolveSecond } = Promise.withResolvers<Node>()
    const which = createSignal<unknown>(first)
    const errors: unknown[] = []
    const g = globalThis as unknown as { reportError?: unknown }
    const prev = g.reportError
    g.reportError = (e: unknown) => errors.push(e)
    try {
      const el = jsx("div", {
        children: Suspend({ fallback: jsx("span", { children: "loading" }), children: which }),
      }) as HTMLElement
      rejectFirst(new Error("network"))
      await first.catch(() => {})
      await flush()
      expect(el.textContent).toBe("loading")
      expect(errors.length).toBe(1)

      // A later value recovers the boundary — the error state is not sticky.
      which.set(second)
      await flush()
      resolveSecond(jsx("span", { children: "recovered" }))
      await second
      await flush()
      expect(el.textContent).toBe("recovered")
      expect(errors.length).toBe(1)
    } finally {
      g.reportError = prev
    }
  })

  it("cleans up a resolved promise component's effects when the host is disposed", async () => {
    const { promise, resolve } = Promise.withResolvers<Node>()
    const count = createSignal(0)
    let runs = 0
    const Card = (): Node => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("span", { children: "card" }) as Node
    }
    const container = document.createElement("div")
    const dispose = render(
      jsx("div", {
        children: Suspend({ fallback: jsx("span", { children: "loading" }), children: promise }),
      }) as Node,
      container,
    )
    expect(container.textContent).toBe("loading")
    resolve(jsx(Card, null) as Node)
    await promise
    await flush()
    expect(container.textContent).toBe("card")
    expect(runs).toBe(1)

    count.set(1)
    await flush()
    expect(runs).toBe(2)
    dispose()
    count.set(2)
    await flush()
    expect(runs).toBe(2)
  })

  it("cleans up a lazy-resolved component's effects when the host is disposed", async () => {
    // `lazy()` resolves its module in a microtask; the component body then runs
    // outside the generation owner unless lazy() re-enters the owner captured
    // at the call site. Without it the effect outlives the disposed host.
    const count = createSignal(0)
    let runs = 0
    const Card = (): Node => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("span", { children: "card" }) as Node
    }
    const LazyCard = lazy(async () => Card)
    const container = document.createElement("div")
    const dispose = render(
      jsx("div", {
        children: Suspend({
          fallback: jsx("span", { children: "loading" }),
          children: jsx(LazyCard, {}),
        }),
      }) as Node,
      container,
    )
    // lazy() resolves its module in a microtask, then Suspend settles on the
    // next tick — drain a few turns rather than a single one.
    for (let i = 0; i < 6; i++) await flush()
    expect(container.textContent).toBe("card")
    expect(runs).toBe(1)
    dispose()
    count.set(1)
    await flush()
    expect(runs).toBe(1)
  })

  // Known limitation (architectural, documented in docs/design/signal-restore-async.md):
  // an async component that creates effects AFTER `await` resumes outside any
  // owner scope, so those effects are not disposed with the host. Synchronous
  // lazy-resolved effects are covered by the test above.
  it("cleans up effects created after an await when the continuation re-enters the captured owner", async () => {
    // 浏览器没有 async context：await 之后的续体不会自动带回 owner。显式用
    // captureOwner() 捕获当前 owner，并在 await 后用返回的执行器创建 effect，
    // effect 才能随宿主/挂起分支回收（限制与方案见 packages/dom/README.md）。
    const count = createSignal(0)
    let runs = 0
    const { promise, resolve } = Promise.withResolvers<Node>()
    const Async = async (): Promise<Node> => {
      const inOwner = captureOwner()
      const result = await promise
      inOwner(() => {
        effect(() => {
          count.get()
          runs++
        })
      })
      return result
    }
    const container = document.createElement("div")
    const dispose = render(
      jsx("div", {
        children: Suspend({
          fallback: jsx("span", { children: "loading" }),
          // children thunk 在代际 owner 内构建 <div><Async/></div>，使 Async 体
          // 运行时的 owner 归当前 Suspend 代际。
          children: () => jsx("div", { children: jsx(Async, {}) }),
        }),
      }) as Node,
      container,
    )
    resolve(jsx("span", { children: "done" }) as Node)
    await promise
    await flush()
    await flush()
    expect(container.textContent).toBe("done")
    expect(runs).toBe(1)
    count.set(1)
    await flush()
    expect(runs).toBe(2)
    dispose()
    count.set(2)
    await flush()
    expect(runs).toBe(2)
  })

  it("a resolved promise's effect is disposed when the branch is superseded", async () => {
    const { promise: first, resolve: resolveFirst } = Promise.withResolvers<Node>()
    const { promise: second, resolve: resolveSecond } = Promise.withResolvers<Node>()
    const which = createSignal<unknown>(first)
    const count = createSignal(0)
    let runs = 0
    const Card = (): Node => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("span", { children: "first-card" }) as Node
    }
    const el = jsx("div", {
      children: Suspend({ fallback: jsx("span", { children: "loading" }), children: which }),
    }) as HTMLElement
    // Resolve the first generation with a component carrying an effect.
    resolveFirst(jsx(Card, null) as Node)
    await first
    await flush()
    expect(el.textContent).toBe("first-card")
    expect(runs).toBe(1)

    // Supersede with a new pending generation; the old effect must be released.
    which.set(second)
    await flush()
    count.set(1)
    await flush()
    expect(runs).toBe(1)

    resolveSecond(jsx("span", { children: "second" }))
    await second
    await flush()
    expect(el.textContent).toBe("second")
  })
})

describe("Suspend — D3 render thunks", () => {
  it("accepts a render thunk as children (called once per render)", async () => {
    const { promise, resolve } = Promise.withResolvers<Node>()
    let calls = 0
    const el = jsx("div", {
      children: Suspend({
        fallback: jsx("span", { children: "loading" }),
        children: () => {
          calls++
          return promise
        },
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    expect(calls).toBe(1)
    resolve(jsx("span", { children: "loaded" }))
    await promise
    await flush()
    expect(el.textContent).toBe("loaded")
    expect(calls).toBe(1)
  })

  it("thunk children returning a plain node render immediately", () => {
    let calls = 0
    const el = jsx("div", {
      children: Suspend({
        fallback: "loading",
        children: () => {
          calls++
          return jsx("span", { children: "ok" })
        },
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("ok")
    expect(calls).toBe(1)
  })

  it("evaluates a children thunk inside the generation owner and disposes its effects", async () => {
    const count = createSignal(0)
    let runs = 0
    const { promise, resolve } = Promise.withResolvers<Node>()
    const container = document.createElement("div")
    const dispose = render(
      jsx("div", {
        children: Suspend({
          fallback: "loading",
          children: () => {
            effect(() => {
              count.get()
              runs++
            })
            return promise
          },
        }),
      }) as Node,
      container,
    )
    expect(container.textContent).toBe("loading")
    expect(runs).toBe(1)
    resolve(jsx("span", { children: "done" }))
    await promise
    await flush()
    expect(container.textContent).toBe("done")
    dispose()
    count.set(1)
    await flush()
    expect(runs).toBe(1)
  })

  it("accepts a render thunk as fallback and re-creates it on each pending", async () => {
    const { promise: first, resolve: resolveFirst } = Promise.withResolvers<Node>()
    const { promise: second, resolve: resolveSecond } = Promise.withResolvers<Node>()
    const state = createSignal<unknown>(first)
    let fallbackRuns = 0
    const el = jsx("div", {
      children: Suspend({
        fallback: () => {
          fallbackRuns++
          return jsx("span", { children: `loading-${fallbackRuns}` })
        },
        children: state,
      }),
    }) as HTMLElement
    const sync = async (): Promise<void> => {
      await flush()
      await flush()
    }
    expect(el.textContent).toBe("loading-1")
    expect(fallbackRuns).toBe(1)
    resolveFirst(jsx("b", { children: "one" }))
    await first
    await sync()
    expect(el.textContent).toBe("one")

    // Signal-driven re-suspend still shows a freshly built fallback.
    state.set(second)
    await sync()
    expect(el.textContent).toBe("loading-2")
    expect(fallbackRuns).toBe(2)
    resolveSecond(jsx("i", { children: "two" }))
    await second
    await sync()
    expect(el.textContent).toBe("two")
  })

  it("releases a fallback thunk's effects when the content resolves", async () => {
    const { promise, resolve } = Promise.withResolvers<Node>()
    const count = createSignal(0)
    let runs = 0
    const el = jsx("div", {
      children: Suspend({
        fallback: () => {
          effect(() => {
            count.get()
            runs++
          })
          return jsx("span", { children: "loading" })
        },
        children: promise,
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    expect(runs).toBe(1)
    resolve(jsx("b", { children: "done" }))
    await promise
    await flush()
    await flush()
    expect(el.textContent).toBe("done")
    count.set(1)
    await flush()
    expect(runs).toBe(1)
  })

  it("treats a branded function as a reactive source, not a render thunk", async () => {
    const source = createSignal<unknown>(jsx("span", { children: "first" }))
    let calls = 0
    const branded = (() => {
      calls++
      return source.get()
    }) as (() => unknown) & {
      get: () => unknown
      signal: typeof source
    }
    branded.get = () => source.get()
    branded.signal = source
    Object.defineProperty(branded, Symbol.for("kiko.reactive-node"), { value: true })

    const el = jsx("div", {
      children: Suspend({ fallback: "loading", children: branded }),
    }) as HTMLElement
    expect(el.textContent).toBe("first")
    // Read via .get()/normalised signal, never invoked as a thunk.
    expect(calls).toBe(0)
    source.set(jsx("span", { children: "second" }))
    await flush()
    await flush()
    expect(el.textContent).toBe("second")
    expect(calls).toBe(0)
  })
})

describe("Suspend — nested async components", () => {
  it("resolves an async component nested inside an element in place", async () => {
    const { promise, resolve } = Promise.withResolvers<Node>()
    const Async = async (): Promise<Node> => promise
    const el = jsx("div", {
      children: Suspend({
        fallback: jsx("span", { children: "loading" }),
        children: jsx("section", { children: jsx(Async, {}) }),
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    resolve(jsx("b", { children: "nested" }) as Node)
    await promise
    await flush()
    await flush()
    expect(el.textContent).toBe("nested")
    expect(el.querySelector("section")?.textContent).toBe("nested")
    // 占位锚点已被真实节点原位替换，DOM 里不残留多余注释。
    expect(el.innerHTML).toBe("<!--suspend--><section><b>nested</b></section>")
  })

  it("waits for every nested async component (elements, arrays) before swapping", async () => {
    const a = Promise.withResolvers<Node>()
    const b = Promise.withResolvers<Node>()
    const A = async (): Promise<Node> => a.promise
    const B = async (): Promise<Node> => b.promise
    const el = jsx("div", {
      children: Suspend({
        fallback: "loading",
        children: jsx("div", {
          children: [jsx("span", { children: "x" }), jsx(A, {}), [jsx(B, {})]],
        }),
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    a.resolve(jsx("b", { children: "A" }) as Node)
    await a.promise
    await flush()
    await flush()
    expect(el.textContent).toBe("loading")
    b.resolve(jsx("i", { children: "B" }) as Node)
    await b.promise
    await flush()
    await flush()
    expect(el.textContent).toBe("xAB")
  })

  it("reports a nested async rejection and keeps fallback without an ErrorBoundary", async () => {
    const reported: unknown[] = []
    const original = globalThis.reportError
    // @ts-ignore
    globalThis.reportError = (e: unknown) => reported.push(e)
    try {
      const { promise, reject } = Promise.withResolvers<Node>()
      const Async = async (): Promise<Node> => promise
      const el = jsx("div", {
        children: Suspend({
          fallback: "loading",
          children: jsx("div", { children: jsx(Async, {}) }),
        }),
      }) as HTMLElement
      expect(el.textContent).toBe("loading")
      reject(new Error("nested boom"))
      await promise.catch(() => {})
      await flush()
      await flush()
      expect(el.textContent).toBe("loading")
      expect(reported.length).toBe(1)
      expect((reported[0] as Error).message).toBe("nested boom")
    } finally {
      // @ts-ignore
      globalThis.reportError = original
    }
  })

  it("supersedes nested async generations and disposes the previous generation's effects", async () => {
    const count = createSignal(0)
    let runs = 0
    const first = Promise.withResolvers<Node>()
    const second = Promise.withResolvers<Node>()
    const Async1 = async (): Promise<Node> => {
      effect(() => {
        count.get()
        runs++
      })
      return first.promise
    }
    const Async2 = async (): Promise<Node> => {
      effect(() => {
        count.get()
        runs++
      })
      return second.promise
    }
    const state = createSignal<unknown>(jsx("div", { children: jsx(Async1, {}) }))
    const el = jsx("div", {
      children: Suspend({ fallback: "loading", children: state }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    expect(runs).toBe(1)
    state.set(jsx("div", { children: jsx(Async2, {}) }))
    await flush()
    await flush()
    await flush()
    expect(runs).toBe(2)
    // 旧代际 owner 已释放：只有新代际的 effect 响应 count。
    count.set(1)
    await flush()
    expect(runs).toBe(3)
    first.resolve(jsx("span", { children: "stale" }) as Node)
    await first.promise
    await flush()
    await flush()
    expect(el.textContent).toBe("loading")
    second.resolve(jsx("span", { children: "fresh" }) as Node)
    await second.promise
    await flush()
    await flush()
    expect(el.textContent).toBe("fresh")
    expect(runs).toBe(3)
  })

  it("disposes a nested async component's effects when the host is disposed", async () => {
    const count = createSignal(0)
    let runs = 0
    const { promise, resolve } = Promise.withResolvers<Node>()
    const Async = async (): Promise<Node> => {
      effect(() => {
        count.get()
        runs++
      })
      return promise
    }
    const container = document.createElement("div")
    const dispose = render(
      jsx("div", {
        children: Suspend({
          fallback: "loading",
          children: jsx("div", { children: jsx(Async, {}) }),
        }),
      }) as Node,
      container,
    )
    expect(container.textContent).toBe("loading")
    expect(runs).toBe(1)
    resolve(jsx("span", { children: "done" }) as Node)
    await promise
    await flush()
    await flush()
    expect(container.textContent).toBe("done")
    dispose()
    count.set(1)
    await flush()
    expect(runs).toBe(1)
  })

  it("reuses an already-resolved async component without rerunning it", async () => {
    let runs = 0
    const { promise, resolve } = Promise.withResolvers<Node>()
    const Async = async (): Promise<Node> => {
      runs++
      return promise
    }
    const tree = jsx("div", { children: jsx(Async, {}) })
    const firstSuspend = jsx("div", {
      children: Suspend({ fallback: "loading", children: tree }),
    }) as HTMLElement
    expect(firstSuspend.textContent).toBe("loading")
    resolve(jsx("span", { children: "cached" }) as Node)
    await promise
    await flush()
    await flush()
    expect(firstSuspend.textContent).toBe("cached")
    expect(runs).toBe(1)
    // 复用已解析的同一棵树：同步换入，不重新执行组件，也不显示 fallback。
    const secondSuspend = jsx("div", {
      children: Suspend({ fallback: "loading", children: tree }),
    }) as HTMLElement
    expect(secondSuspend.textContent).toBe("cached")
    expect(runs).toBe(1)
  })

  it("still rejects a nested async component consumed outside Suspend", () => {
    const Async = async (): Promise<Node> => jsx("span", { children: "x" }) as Node
    const tree = jsx("div", { children: jsx(Async, {}) })
    expect(() => toNodes(tree)).toThrow(/outside <Suspend>/)
  })

  it("resolves a lazy() module nested inside an element under Suspend", async () => {
    const Card = (): Node => jsx("span", { children: "lazy-nested" }) as Node
    const LazyCard = lazy(async () => Card)
    const el = jsx("div", {
      children: Suspend({
        fallback: "loading",
        children: jsx("div", { children: jsx(LazyCard, {}) }),
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("loading")
    for (let i = 0; i < 6; i++) await flush()
    expect(el.textContent).toBe("lazy-nested")
    expect(el.innerHTML).toBe("<!--suspend--><div><span>lazy-nested</span></div>")
  })
})
