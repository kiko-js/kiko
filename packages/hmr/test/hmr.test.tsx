import { describe, it, expect, beforeAll, afterAll } from "bun:test"
// 接线后的运行时（`@kikojs/dom/hmr` 把 DOM 适配器注入 `@kikojs/hmr` 并安装）；
// 刻意走包名导入，覆盖发布后的真实解析路径（dist 接线 + 单例共享）。
import { installHmr } from "@kikojs/dom/hmr"
import { getHmrRegistry, type KikoHmrRegistry } from "@kikojs/hmr"
import { createSignal } from "@kikojs/dom"
import { createSignal as createSignalFromSignal, effect } from "@kikojs/signal"
import { render, Suspend } from "@kikojs/dom"
import { jsx } from "@kikojs/dom/jsx-runtime"
import { Signal } from "signal-polyfill"

const realNodeEnv = process.env.NODE_ENV

beforeAll(async () => {
  // HMR 钩子只在非 production 下启用（生产构建会把整段 DCE 掉），
  // 这些用例验证的是开发期行为，固定环境避免外部 NODE_ENV 干扰。
  process.env.NODE_ENV = "test"
  await import("./setup")
  installHmr()
})

afterAll(() => {
  if (realNodeEnv === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = realNodeEnv
})

function flushMicro(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, 5)
  return promise
}

/** 等异步组件（多段 await / 微任务）完成解析与 DOM 换入。 */
function flushAsync(ms = 40): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

interface Harness {
  hmr: KikoHmrRegistry
  container: HTMLElement
}

function setup(): Harness {
  const container = document.createElement("div")
  document.body.appendChild(container)
  return { hmr: installHmr(), container }
}

/** 暂时替换 globalThis.reportError，收集组件错误上报。 */
function captureReportError(): { errors: unknown[]; restore(): void } {
  const errors: unknown[] = []
  const original = (globalThis as { reportError?: (err: unknown) => void }).reportError
  ;(globalThis as { reportError?: (err: unknown) => void }).reportError = err => errors.push(err)
  return {
    errors,
    restore() {
      if (original === undefined) delete (globalThis as { reportError?: unknown }).reportError
      else (globalThis as { reportError?: (err: unknown) => void }).reportError = original
    },
  }
}

describe("hmr registry", () => {
  it("installs a singleton via the global symbol", () => {
    expect(getHmrRegistry()).toBe(installHmr())
  })

  it("lets render() announce its container through the global registry", () => {
    const key = Symbol.for("kiko:hmr")
    const g = globalThis as Record<symbol, unknown>
    const saved = g[key]
    const calls: { begin: Element[]; end: number } = { begin: [], end: 0 }
    g[key] = {
      beginRenderScope(container: Element) {
        calls.begin.push(container)
      },
      endRenderScope() {
        calls.end++
      },
    }
    try {
      const container = document.createElement("div")
      document.body.appendChild(container)
      render(jsx("p", { children: "scoped" }), container)
      expect(calls.begin).toEqual([container])
      expect(calls.end).toBe(1)
      expect(container.textContent).toBe("scoped")
    } finally {
      g[key] = saved
    }
  })

  it("lets createSignal() reuse a signal from the global registry", () => {
    const key = Symbol.for("kiko:hmr")
    const g = globalThis as Record<symbol, unknown>
    const saved = g[key]
    let calls = 0
    g[key] = {
      takeSignal(initial: unknown) {
        calls++
        return new Signal.State((initial as number) + 100)
      },
    }
    try {
      const signal = createSignal(1)
      expect(calls).toBe(1)
      expect(signal.get()).toBe(101)
    } finally {
      g[key] = saved
    }
  })

  it("lets @kikojs/signal createSignal() reuse a signal from the global registry", () => {
    const key = Symbol.for("kiko:hmr")
    const g = globalThis as Record<symbol, unknown>
    const saved = g[key]
    let calls = 0
    g[key] = {
      takeSignal(initial: unknown) {
        calls++
        return new Signal.State((initial as number) + 100)
      },
    }
    try {
      const signal = createSignalFromSignal(1)
      expect(calls).toBe(1)
      expect(signal.get()).toBe(101)
    } finally {
      g[key] = saved
    }
  })

  it("keeps module-level signal identity and value across re-evaluation", () => {
    const { hmr } = setup()
    hmr.beginModule("store.ts")
    const first = createSignal(1)
    hmr.endModule("store.ts")
    hmr.beginModule("store.ts")
    const second = createSignal(999)
    hmr.endModule("store.ts")
    expect(second).toBe(first)
    expect(second.get()).toBe(1)
  })

  it("returns null from takeSignal outside module/instance scopes", () => {
    const { hmr } = setup()
    // 普通 createSignal 不经 HMR：返回真实信号且不被作用域污染。
    const signal = createSignal(7)
    expect(signal.get()).toBe(7)
    expect(hmr.takeSignal(7)).toBeNull()
  })
})

describe("hmr registry — component hot swap", () => {
  it("hot-swaps a component in place and restores internal signal values", async () => {
    const { hmr, container } = setup()
    const AppV1 = () => {
      const count = createSignal(5)
      return jsx("div", {
        children: [jsx("h1", { children: "v1" }), jsx("p", { children: ["count: ", count] })],
      })
    }
    const AppV2 = () => {
      const count = createSignal(0) // 初始值变了，但应恢复为 5
      return jsx("section", {
        children: [jsx("h2", { children: "v2" }), jsx("p", { children: ["count: ", count] })],
      })
    }

    hmr.beginModule("app.tsx")
    const wrapper = hmr.ref("app.tsx", "App", AppV1)
    hmr.endModule("app.tsx")
    render(jsx(wrapper as never, {}), container)
    expect(container.querySelector("h1")?.textContent).toBe("v1")
    expect(container.textContent).toContain("count: 5")

    hmr.beginModule("app.tsx")
    hmr.ref("app.tsx", "App", AppV2)
    hmr.endModule("app.tsx")
    hmr.moduleUpdated("app.tsx", null)
    await flushMicro()
    expect(container.querySelector("h1")).toBeNull()
    expect(container.querySelector("h2")?.textContent).toBe("v2")
    expect(container.textContent).toContain("count: 5")
  })

  it("restores multiple internal signals in creation order", async () => {
    const { hmr, container } = setup()
    const V1 = () => {
      const count = createSignal(1)
      const label = createSignal("a")
      return jsx("p", { children: [label, ":", count] })
    }
    const V2 = () => {
      const count = createSignal(999)
      const label = createSignal("zzz")
      return jsx("p", { children: [label, ":", count] })
    }
    hmr.beginModule("order.tsx")
    const wrapper = hmr.ref("order.tsx", "C", V1) as never
    hmr.endModule("order.tsx")
    render(jsx(wrapper, {}), container)
    expect(container.textContent).toBe("a:1")

    hmr.beginModule("order.tsx")
    hmr.ref("order.tsx", "C", V2)
    hmr.endModule("order.tsx")
    hmr.moduleUpdated("order.tsx", null)
    await flushMicro()
    // 两个信号都按创建顺序恢复旧值，而不是交换 / 重置。
    expect(container.textContent).toBe("a:1")
  })

  it("preserves nested child component state via instance claiming", async () => {
    const { hmr, container } = setup()
    // counter 模块：内部信号 + 版本化实现
    const CounterV1 = () => {
      const count = createSignal(0)
      return jsx("div", { children: ["counter v1: ", count] })
    }
    const CounterV2 = () => {
      const count = createSignal(0)
      return jsx("div", { children: ["counter v2: ", count] })
    }
    // 入口模块：App 引用 counter 的包装（等价编译产物）
    const wCounter = hmr.ref("counter.tsx", "Counter", CounterV1)
    const App = () =>
      jsx("main", { children: [jsx("h1", { children: "app" }), jsx(wCounter as never, {})] })

    hmr.beginModule("counter.tsx")
    hmr.ref("counter.tsx", "Counter", CounterV1)
    hmr.endModule("counter.tsx")
    hmr.beginModule("client.tsx")
    const wApp = hmr.ref("client.tsx", "App", App)
    hmr.endModule("client.tsx")
    render(jsx(wApp as never, {}), container)

    // counter 模块更新：v2 实现换入
    hmr.beginModule("counter.tsx")
    hmr.ref("counter.tsx", "Counter", CounterV2)
    hmr.endModule("counter.tsx")
    hmr.moduleUpdated("counter.tsx", null)
    await flushMicro()
    expect(container.textContent).toContain("counter v2: 0")

    // 入口更新：render 重跑路径，App + Counter 全部认领
    const AppV2 = () =>
      jsx("main", { children: [jsx("h2", { children: "app2" }), jsx(wCounter as never, {})] })
    hmr.beginModule("client.tsx")
    hmr.ref("client.tsx", "App", AppV2)
    hmr.endModule("client.tsx")
    hmr.moduleUpdated("client.tsx", null)
    await flushMicro()
    expect(container.querySelector("h2")?.textContent).toBe("app2")
    expect(container.textContent).toContain("counter v2: 0")
  })

  it("reuses the child instance when a parent adds a sibling component", async () => {
    const { hmr, container } = setup()
    const signals: Signal.State<number>[] = []
    const CounterV1 = ({ label }: { label: string }) => {
      const n = createSignal(0)
      signals.push(n)
      return jsx("p", { children: [label, ": ", n] })
    }
    hmr.beginModule("counter-add.tsx")
    const wCounter = hmr.ref("counter-add.tsx", "Counter", CounterV1) as never
    hmr.endModule("counter-add.tsx")
    const AppV1 = () => jsx("main", { children: jsx(wCounter, { label: "A" }) })
    hmr.beginModule("app-add.tsx")
    const wApp = hmr.ref("app-add.tsx", "App", AppV1) as never
    hmr.endModule("app-add.tsx")
    render(jsx(wApp, {}), container)
    signals[0]!.set(5)
    await flushMicro()
    expect(container.textContent).toBe("A: 5")

    // 父组件更新后多了一个同组件实例：旧的 A 被认领（值保留），B 是全新实例。
    const AppV2 = () =>
      jsx("main", { children: [jsx(wCounter, { label: "A" }), jsx(wCounter, { label: "B" })] })
    hmr.beginModule("app-add.tsx")
    hmr.ref("app-add.tsx", "App", AppV2)
    hmr.endModule("app-add.tsx")
    hmr.moduleUpdated("app-add.tsx", null)
    await flushMicro()
    expect(container.textContent).toBe("A: 5B: 0")
    // 旧 A 被认领后按旧值恢复（新信号对象、值仍是 5），新 B 拿到初始值 0。
    expect(signals.map(signal => signal.get())).toEqual([5, 5, 0])
  })

  it("swaps sibling instances without mixing their state", async () => {
    const { hmr, container } = setup()
    const Counter = ({ label }: { label: string }) => {
      const count = createSignal(0)
      return jsx("div", { children: [`${label}: `, count] })
    }
    hmr.beginModule("counter.tsx")
    const wrapper = hmr.ref("counter.tsx", "Counter", Counter) as never
    hmr.endModule("counter.tsx")
    render(
      jsx("main", { children: [jsx(wrapper, { label: "A" }), jsx(wrapper, { label: "B" })] }),
      container,
    )
    expect(container.textContent).toContain("A: 0")
    expect(container.textContent).toContain("B: 0")

    const CounterV2 = ({ label }: { label: string }) => {
      const count = createSignal(0)
      return jsx("span", { children: [`${label}! `, count] })
    }
    hmr.beginModule("counter.tsx")
    hmr.ref("counter.tsx", "Counter", CounterV2)
    hmr.endModule("counter.tsx")
    hmr.moduleUpdated("counter.tsx", null)
    await flushMicro()
    expect(container.textContent).toContain("A! 0")
    expect(container.textContent).toContain("B! 0")
    expect(container.querySelectorAll("div").length).toBe(0)
  })

  it("unmounts instances of removed components", async () => {
    const { hmr, container } = setup()
    const App = () => jsx("p", { children: "app" })
    hmr.beginModule("app.tsx")
    const wrapper = hmr.ref("app.tsx", "App", App)
    hmr.endModule("app.tsx")
    render(jsx(wrapper as never, {}), container)
    expect(container.textContent).toBe("app")

    hmr.beginModule("app.tsx") // 重新求值但不再注册 App
    hmr.endModule("app.tsx")
    hmr.moduleUpdated("app.tsx", null)
    await flushMicro()
    expect(container.innerHTML).toBe("")
  })

  it("disposes component-body effects when a component is removed", async () => {
    const { hmr, container } = setup()
    const sig = createSignal(0)
    let runs = 0
    const App = () => {
      effect(() => {
        sig.get()
        runs++
      })
      return jsx("p", { children: "hi" })
    }
    hmr.beginModule("removed.tsx")
    const wrapper = hmr.ref("removed.tsx", "App", App) as never
    hmr.endModule("removed.tsx")
    render(jsx(wrapper, {}), container)
    await flushMicro()
    expect(runs).toBe(1)

    hmr.beginModule("removed.tsx")
    hmr.endModule("removed.tsx")
    hmr.moduleUpdated("removed.tsx", null)
    await flushMicro()
    expect(container.innerHTML).toBe("")
    sig.set(1)
    await flushMicro()
    // 组件被删除后其 effect 不再响应信号。
    expect(runs).toBe(1)
  })

  it("resets internal state when the signal kind changes", async () => {
    const { hmr, container } = setup()
    const V1 = () => {
      const value = createSignal(42)
      return jsx("p", { children: ["v: ", value] })
    }
    const V2 = () => {
      const value = createSignal("str") // 类型指纹变化 → 全新信号
      return jsx("p", { children: ["v: ", value] })
    }
    hmr.beginModule("app.tsx")
    const wrapper = hmr.ref("app.tsx", "App", V1)
    hmr.endModule("app.tsx")
    render(jsx(wrapper as never, {}), container)
    expect(container.textContent).toContain("v: 42")

    hmr.beginModule("app.tsx")
    hmr.ref("app.tsx", "App", V2)
    hmr.endModule("app.tsx")
    hmr.moduleUpdated("app.tsx", null)
    await flushMicro()
    expect(container.textContent).toContain("v: str")
  })

  it("disposes component-body effects when a hot swap replaces the instance", async () => {
    const { hmr, container } = setup()
    const count = createSignal(0)
    let runs = 0
    const AppV1 = () => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("div", { children: "v1" })
    }
    const AppV2 = () => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("div", { children: "v2" })
    }
    hmr.beginModule("effects.tsx")
    const wrapper = hmr.ref("effects.tsx", "App", AppV1) as never
    hmr.endModule("effects.tsx")
    const dispose = render(jsx(wrapper, {}), container)
    await flushMicro()
    expect(runs).toBe(1)

    hmr.beginModule("effects.tsx")
    hmr.ref("effects.tsx", "App", AppV2)
    hmr.endModule("effects.tsx")
    hmr.moduleUpdated("effects.tsx", null)
    await flushMicro()
    expect(container.textContent).toContain("v2")
    // 旧实例的 effect 随热替换释放：信号变化只驱动新实例的一个 effect
    count.set(1)
    await flushMicro()
    expect(runs).toBe(3)

    dispose()
    count.set(2)
    await flushMicro()
    expect(runs).toBe(3)
  })

  it("reports a component that throws during a hot update and keeps the old UI", async () => {
    const { hmr, container } = setup()
    const reporter = captureReportError()
    try {
      const V1 = () => jsx("p", { children: "ok" })
      const V2 = () => {
        throw new Error("boom")
      }
      hmr.beginModule("throw.tsx")
      const wrapper = hmr.ref("throw.tsx", "C", V1) as never
      hmr.endModule("throw.tsx")
      render(jsx(wrapper, {}), container)

      hmr.beginModule("throw.tsx")
      hmr.ref("throw.tsx", "C", V2)
      hmr.endModule("throw.tsx")
      hmr.moduleUpdated("throw.tsx", null)
      await flushMicro()
      expect(reporter.errors.length).toBe(1)
      expect((reporter.errors[0] as Error).message).toBe("boom")
      expect(container.textContent).toBe("ok")
    } finally {
      reporter.restore()
    }
  })

  it("warns instead of reloading when an unknown module is updated without a location", async () => {
    const { hmr } = setup()
    // Other test files may have installed a process-wide `location`; this case
    // exercises the no-location fallback, so remove it just for this test.
    const g = globalThis as { location?: unknown }
    const savedLocation = g.location
    delete g.location
    const warnings: unknown[][] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => warnings.push(args)
    try {
      hmr.moduleUpdated("never-loaded.tsx", null)
      expect(warnings.length).toBe(1)
      expect(String(warnings[0]![0])).toContain("unknown module update: never-loaded.tsx")
    } finally {
      console.warn = originalWarn
      if (savedLocation === undefined) delete g.location
      else g.location = savedLocation
    }
  })

  it("calls location.reload() for an unknown module update when a location exists", () => {
    const { hmr } = setup()
    const g = globalThis as { location?: { reload?: () => void } }
    const saved = g.location
    let reloads = 0
    g.location = { reload: () => reloads++ }
    try {
      hmr.moduleUpdated("never-loaded-2.tsx", null)
      expect(reloads).toBe(1)
    } finally {
      if (saved === undefined) delete g.location
      else g.location = saved
    }
  })

  it("defers an update that arrives before endModule", async () => {
    const { hmr, container } = setup()
    const V1 = () => {
      const n = createSignal(3)
      return jsx("p", { children: ["v1 ", n] })
    }
    hmr.beginModule("pending.tsx")
    const wrapper = hmr.ref("pending.tsx", "C", V1) as never
    hmr.endModule("pending.tsx")
    render(jsx(wrapper, {}), container)

    const V2 = () => {
      const n = createSignal(0)
      return jsx("p", { children: ["v2 ", n] })
    }
    hmr.beginModule("pending.tsx")
    hmr.ref("pending.tsx", "C", V2)
    // 更新通知先于模块求值结束到达：挂起，endModule 后补触发。
    hmr.moduleUpdated("pending.tsx", null)
    hmr.endModule("pending.tsx")
    await flushMicro()
    expect(container.textContent).toBe("v2 3")
  })

  it("batches multiple modules updated in the same wave", async () => {
    const { hmr, container } = setup()
    const V1 = () => jsx("p", { children: "a v1" })
    const W1 = () => jsx("span", { children: "b v1" })
    hmr.beginModule("batch-a.tsx")
    const wa = hmr.ref("batch-a.tsx", "A", V1) as never
    hmr.endModule("batch-a.tsx")
    hmr.beginModule("batch-b.tsx")
    const wb = hmr.ref("batch-b.tsx", "B", W1) as never
    hmr.endModule("batch-b.tsx")
    render(jsx("main", { children: [jsx(wa, {}), jsx(wb, {})] }), container)
    expect(container.textContent).toBe("a v1b v1")

    const V2 = () => jsx("p", { children: "a v2" })
    const W2 = () => jsx("span", { children: "b v2" })
    hmr.beginModule("batch-a.tsx")
    hmr.ref("batch-a.tsx", "A", V2)
    hmr.endModule("batch-a.tsx")
    hmr.beginModule("batch-b.tsx")
    hmr.ref("batch-b.tsx", "B", W2)
    hmr.endModule("batch-b.tsx")
    // 两个模块在同一批里被更新：两次通知合并为同一轮批次，两个都换入。
    hmr.moduleUpdated("batch-a.tsx", null)
    hmr.moduleUpdated("batch-b.tsx", null)
    await flushMicro()
    expect(container.textContent).toBe("a v2b v2")
  })

  it("handles an update to a module that only holds module-level signals", async () => {
    const { hmr } = setup()
    // 只含模块级信号的模块（没有组件）：更新时不应报 unknown module。
    hmr.beginModule("store-only.ts")
    const first = createSignal(42)
    hmr.endModule("store-only.ts")
    hmr.beginModule("store-only.ts")
    const second = createSignal(0)
    hmr.endModule("store-only.ts")
    const warnings: unknown[][] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => warnings.push(args)
    try {
      hmr.moduleUpdated("store-only.ts", null)
      await flushMicro()
    } finally {
      console.warn = originalWarn
    }
    expect(second).toBe(first)
    expect(second.get()).toBe(42)
    expect(warnings).toEqual([])
  })
})

describe("hmr registry — async components", () => {
  it("hot-updates an async component in place and restores its signal", async () => {
    const { hmr, container } = setup()
    let v1Runs = 0
    let v2Runs = 0
    const AppV1 = async () => {
      v1Runs++
      const count = createSignal(7)
      await flushAsync(5)
      return jsx("p", { children: ["v1 ", count] })
    }
    const AppV2 = async () => {
      v2Runs++
      const count = createSignal(0)
      await flushAsync(5)
      return jsx("p", { children: ["v2 ", count] })
    }
    hmr.beginModule("async-app.tsx")
    const wrapper = hmr.ref("async-app.tsx", "App", AppV1) as never
    hmr.endModule("async-app.tsx")
    render(
      jsx(Suspend as never, {
        fallback: jsx("span", { children: "loading" }),
        children: jsx(wrapper, {}),
      }),
      container,
    )
    await flushAsync()
    expect(container.textContent).toBe("v1 7")
    expect(v1Runs).toBe(1)

    hmr.beginModule("async-app.tsx")
    hmr.ref("async-app.tsx", "App", AppV2)
    hmr.endModule("async-app.tsx")
    hmr.moduleUpdated("async-app.tsx", null)
    await flushAsync(80)
    expect(container.textContent).toBe("v2 7")
    expect(v2Runs).toBe(1)
  })

  it("reports an async component rejection and disposes its owner effects", async () => {
    const { hmr, container } = setup()
    const reporter = captureReportError()
    const sig = createSignal(0)
    let runs = 0
    try {
      const App = async () => {
        effect(() => {
          sig.get()
          runs++
        })
        await flushAsync(5)
        throw new Error("async boom")
      }
      hmr.beginModule("async-reject.tsx")
      const wrapper = hmr.ref("async-reject.tsx", "App", App) as never
      hmr.endModule("async-reject.tsx")
      render(
        jsx(Suspend as never, {
          fallback: jsx("span", { children: "loading" }),
          children: jsx(wrapper, {}),
        }),
        container,
      )
      await flushAsync()
      expect(reporter.errors.length).toBe(1)
      expect((reporter.errors[0] as Error).message).toBe("async boom")
      expect(container.textContent).toBe("loading")
      expect(runs).toBe(1)

      // 组件体在 await 前创建的 effect 必须随 reject 释放，否则永久泄漏。
      sig.set(1)
      await flushAsync()
      expect(runs).toBe(1)
    } finally {
      reporter.restore()
    }
  })

  it("reports a rejected async remount and keeps the previous UI", async () => {
    const { hmr, container } = setup()
    const reporter = captureReportError()
    try {
      const V1 = async () => {
        await flushAsync(5)
        return jsx("p", { children: "good v1" })
      }
      hmr.beginModule("async-remount-reject.tsx")
      const wrapper = hmr.ref("async-remount-reject.tsx", "App", V1) as never
      hmr.endModule("async-remount-reject.tsx")
      render(
        jsx(Suspend as never, {
          fallback: jsx("span", { children: "loading" }),
          children: jsx(wrapper, {}),
        }),
        container,
      )
      await flushAsync()
      expect(container.textContent).toBe("good v1")

      const V2 = async () => {
        await flushAsync(5)
        throw new Error("remount boom")
      }
      hmr.beginModule("async-remount-reject.tsx")
      hmr.ref("async-remount-reject.tsx", "App", V2)
      hmr.endModule("async-remount-reject.tsx")
      hmr.moduleUpdated("async-remount-reject.tsx", null)
      await flushAsync(80)
      expect(reporter.errors.length).toBe(1)
      expect((reporter.errors[0] as Error).message).toBe("remount boom")
      // 失败的异步重跑保留旧 UI，不把页面清空。
      expect(container.textContent).toBe("good v1")
    } finally {
      reporter.restore()
    }
  })

  it("attaches an async component's owner to its resolved nodes", async () => {
    const { hmr, container } = setup()
    const sig = createSignal(0)
    let runs = 0
    const App = async () => {
      effect(() => {
        sig.get()
        runs++
      })
      await flushAsync(5)
      return jsx("p", { children: "async done" })
    }
    hmr.beginModule("async-owner.tsx")
    const wrapper = hmr.ref("async-owner.tsx", "App", App) as never
    hmr.endModule("async-owner.tsx")
    const dispose = render(
      jsx(Suspend as never, {
        fallback: jsx("span", { children: "loading" }),
        children: jsx(wrapper, {}),
      }),
      container,
    )
    await flushAsync()
    expect(container.textContent).toBe("async done")
    sig.set(1)
    await flushAsync()
    expect(runs).toBe(2)
    dispose()
    sig.set(2)
    await flushAsync()
    expect(runs).toBe(2)
  })

  it("swaps in a component that starts returning a promise after the update", async () => {
    const { hmr, container } = setup()
    const V1 = () => jsx("p", { children: "sync v1" })
    hmr.beginModule("sync-to-async.tsx")
    const wrapper = hmr.ref("sync-to-async.tsx", "C", V1) as never
    hmr.endModule("sync-to-async.tsx")
    render(jsx(wrapper, {}), container)

    let runs = 0
    const V2 = async () => {
      runs++
      await flushAsync(5)
      return jsx("p", { children: "async v2" })
    }
    hmr.beginModule("sync-to-async.tsx")
    hmr.ref("sync-to-async.tsx", "C", V2)
    hmr.endModule("sync-to-async.tsx")
    hmr.moduleUpdated("sync-to-async.tsx", null)
    await flushAsync(80)
    // 异步重跑在 promise 解析后原位换入；旧 UI 在等待期间保留。
    expect(runs).toBe(1)
    expect(container.textContent).toBe("async v2")
  })

  it("keeps the old UI when an async remount's old nodes were detached", async () => {
    const { hmr, container } = setup()
    const V1 = async () => {
      await flushAsync(5)
      return jsx("p", { children: "async detached v1" })
    }
    hmr.beginModule("async-detached.tsx")
    const wrapper = hmr.ref("async-detached.tsx", "C", V1) as never
    hmr.endModule("async-detached.tsx")
    render(
      jsx(Suspend as never, {
        fallback: jsx("span", { children: "loading" }),
        children: jsx(wrapper, {}),
      }),
      container,
    )
    await flushAsync()
    const node = container.querySelector("p")!
    node.parentNode!.removeChild(node)

    const V2 = async () => {
      await flushAsync(5)
      return jsx("p", { children: "async detached v2" })
    }
    hmr.beginModule("async-detached.tsx")
    hmr.ref("async-detached.tsx", "C", V2)
    hmr.endModule("async-detached.tsx")
    hmr.moduleUpdated("async-detached.tsx", null)
    await flushAsync(80)
    // 旧节点已脱离文档：无法原位换入，保留旧节点身份，不产生游离的新节点。
    expect(node.textContent).toBe("async detached v1")
    expect(container.querySelector("p")).toBeNull()
  })
})

describe("hmr registry — entry re-evaluation and claim scoping", () => {
  it("lets an entry module re-evaluation claim instances rendered into the same container", async () => {
    const { hmr, container } = setup()
    const CounterV1 = () => {
      const count = createSignal(7)
      return jsx("p", { children: ["v1 ", count] })
    }
    hmr.beginModule("entry.tsx")
    const wrapper = hmr.ref("entry.tsx", "Counter", CounterV1) as never
    hmr.endModule("entry.tsx")
    render(jsx(wrapper, {}), container)
    expect(container.textContent).toBe("v1 7")

    // 模拟入口模块热重求值：模块体里重新 render()，必须认领同一容器里的旧实例。
    const CounterV2 = () => {
      const count = createSignal(0)
      return jsx("p", { children: ["v2 ", count] })
    }
    hmr.beginModule("entry.tsx")
    hmr.ref("entry.tsx", "Counter", CounterV2)
    render(jsx(wrapper, {}), container)
    hmr.endModule("entry.tsx")
    expect(container.textContent).toBe("v2 7")
  })

  it("does not let a fresh render claim an instance from another container", async () => {
    const { hmr } = setup()
    const a = document.createElement("div")
    const b = document.createElement("div")
    document.body.append(a, b)
    const App = (props: { tag: string }) => {
      const n = createSignal(props.tag)
      return jsx("p", { children: n })
    }
    hmr.beginModule("scope.tsx")
    const wrapper = hmr.ref("scope.tsx", "App", App) as never
    hmr.endModule("scope.tsx")
    render(jsx(wrapper, { tag: "A" }), a)

    // 另一个模块处于热求值窗口（updating=true）时，全新 render 到 b 不能抢走 a 的实例。
    hmr.beginModule("other.tsx")
    hmr.ref("other.tsx", "Other", () => jsx("i", { children: "x" }))
    hmr.endModule("other.tsx")
    hmr.beginModule("other.tsx")
    render(jsx(wrapper, { tag: "B" }), b)
    hmr.endModule("other.tsx")
    await flushMicro()
    expect(a.textContent).toBe("A")
    expect(b.textContent).toBe("B")
    a.remove()
    b.remove()
  })

  it("a fresh render after initial load does not claim the old instance", () => {
    const { hmr, container } = setup()
    const App = (props: { init: number }) => {
      const n = createSignal(props.init)
      return jsx("div", { children: n })
    }
    hmr.beginModule("fresh.tsx")
    const wrapper = hmr.ref("fresh.tsx", "App", App) as never
    hmr.endModule("fresh.tsx")
    render(jsx(wrapper, { init: 5 }), container)
    expect(container.textContent).toBe("5")
    render(jsx(wrapper, { init: 999 }), container)
    expect(container.textContent).toBe("999")
  })

  it("does not leak the claim window when module evaluation aborts before endModule", async () => {
    const { hmr } = setup()
    const a = document.createElement("div")
    const b = document.createElement("div")
    document.body.append(a, b)
    const V1 = () => {
      const n = createSignal(5)
      return jsx("p", { children: n })
    }
    hmr.beginModule("abort.tsx")
    const wrapper = hmr.ref("abort.tsx", "C", V1) as never
    hmr.endModule("abort.tsx")
    render(jsx(wrapper, {}), a)

    // 热重求值开始后中断（没有 endModule）：微任务兜底必须清掉作用域与认领窗口。
    hmr.beginModule("abort.tsx")
    await Promise.resolve()
    await Promise.resolve()
    const V2 = () => {
      const n = createSignal(999)
      return jsx("p", { children: n })
    }
    hmr.beginModule("abort.tsx")
    hmr.ref("abort.tsx", "C", V2)
    hmr.endModule("abort.tsx")
    // 全新 render 到 b 必须新建实例，不能认领 a 的旧实例。
    render(jsx(wrapper, {}), b)
    expect(a.textContent).toBe("5")
    expect(b.textContent).toBe("999")
    a.remove()
    b.remove()
  })

  it("clears a claimed instance left behind when no update follows", async () => {
    const { hmr, container } = setup()
    let runs = 0
    const V1 = () => {
      runs++
      const n = createSignal(7)
      return jsx("p", { children: ["v1 ", n] })
    }
    hmr.beginModule("stale-claim.tsx")
    const wrapper = hmr.ref("stale-claim.tsx", "C", V1) as never
    hmr.endModule("stale-claim.tsx")
    render(jsx(wrapper, {}), container)
    expect(runs).toBe(1)

    // 入口热求值重跑 render 并认领实例，但随后没有 moduleUpdated 到达。
    const V2 = () => {
      runs++
      const n = createSignal(0)
      return jsx("p", { children: ["v2 ", n] })
    }
    hmr.beginModule("stale-claim.tsx")
    hmr.ref("stale-claim.tsx", "C", V2)
    render(jsx(wrapper, {}), container)
    hmr.endModule("stale-claim.tsx")
    await flushMicro()
    expect(container.textContent).toBe("v2 7")
    expect(runs).toBe(2)

    // 稍后真正的更新通知到达：残留 claimed 已清，实例仍能被正常 remount。
    hmr.moduleUpdated("stale-claim.tsx", null)
    await flushMicro()
    expect(container.textContent).toBe("v2 7")
    expect(runs).toBe(3)
  })

  it("an old wrapper mounts the latest implementation after an update", async () => {
    const { hmr, container } = setup()
    const other = document.createElement("div")
    document.body.appendChild(other)
    const v1 = () => jsx("p", { children: "v1" })
    const v2 = () => jsx("p", { children: "v2" })
    hmr.beginModule("stale.tsx")
    const wrapper = hmr.ref("stale.tsx", "C", v1) as never
    hmr.endModule("stale.tsx")
    render(jsx(wrapper, {}), container)
    hmr.beginModule("stale.tsx")
    hmr.ref("stale.tsx", "C", v2)
    hmr.endModule("stale.tsx")
    hmr.moduleUpdated("stale.tsx", null)
    await flushMicro()
    render(jsx(wrapper, {}), other)
    expect(other.textContent).toBe("v2")
    other.remove()
  })

  it("preserves props.children node identity when a parent re-renders", async () => {
    const { hmr, container } = setup()
    const Child = () => {
      const n = createSignal(9)
      return jsx("span", { children: n })
    }
    hmr.beginModule("child-props.tsx")
    const wChild = hmr.ref("child-props.tsx", "Child", Child) as never
    hmr.endModule("child-props.tsx")
    const App = (props: { children: unknown }) => jsx("section", { children: props.children })
    hmr.beginModule("app-props.tsx")
    const wApp = hmr.ref("app-props.tsx", "App", App) as never
    hmr.endModule("app-props.tsx")
    render(jsx(wApp, { children: jsx(wChild, {}) }), container)
    const span = container.querySelector("span")!

    const AppV2 = (props: { children: unknown }) => jsx("article", { children: props.children })
    hmr.beginModule("app-props.tsx")
    hmr.ref("app-props.tsx", "App", AppV2)
    hmr.endModule("app-props.tsx")
    hmr.moduleUpdated("app-props.tsx", null)
    await flushMicro()
    expect(container.querySelector("article")).not.toBeNull()
    // props.children 经由 realizeLazy 记忆化：节点身份不变，子组件状态不丢。
    expect(container.querySelector("span")).toBe(span)
    expect(container.textContent).toBe("9")
  })

  it("keeps the old UI when the old nodes were detached before a remount", async () => {
    const { hmr, container } = setup()
    const V1 = () => jsx("p", { children: "detached v1" })
    hmr.beginModule("detached.tsx")
    const wrapper = hmr.ref("detached.tsx", "C", V1) as never
    hmr.endModule("detached.tsx")
    render(jsx(wrapper, {}), container)
    const node = container.firstChild as Node
    node.parentNode!.removeChild(node)

    const V2 = () => jsx("p", { children: "detached v2" })
    hmr.beginModule("detached.tsx")
    hmr.ref("detached.tsx", "C", V2)
    hmr.endModule("detached.tsx")
    hmr.moduleUpdated("detached.tsx", null)
    await flushMicro()
    // 无法原位换入：保留旧节点身份，不回写已脱离的 DOM。
    expect((node as HTMLElement).textContent).toBe("detached v1")
    expect(container.innerHTML).toBe("")
  })
})
