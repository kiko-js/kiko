import { describe, it, expect, beforeAll, afterAll } from "bun:test"
// 接线后的运行时（`@kikojs/dom/hmr` 把 DOM 适配器注入 `@kikojs/hmr` 并安装）；
// 刻意走包名导入，覆盖发布后的真实解析路径（dist 接线 + 单例共享）。
import { installHmr } from "@kikojs/dom/hmr"
import { getHmrRegistry, type KikoHmrRegistry } from "@kikojs/hmr"
import { createSignal } from "@kikojs/dom"
import { effect } from "@kikojs/signal"
import { render } from "@kikojs/dom"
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

interface Harness {
  hmr: KikoHmrRegistry
  container: HTMLElement
}

function setup(): Harness {
  const container = document.createElement("div")
  document.body.appendChild(container)
  return { hmr: installHmr(), container }
}

describe("hmr registry", () => {
  it("installs a singleton via the global symbol", () => {
    expect(getHmrRegistry()).toBe(installHmr())
  })

  it("exposes the optional render-scope hooks on the registry", () => {
    const hmr = installHmr()
    expect(typeof hmr.beginRenderScope).toBe("function")
    expect(typeof hmr.endRenderScope).toBe("function")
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
})

describe("hmr registry — stale-instance regressions", () => {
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
})
