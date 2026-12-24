/** @jsxImportSource @kikojs/dom */
import "./setup"
import { describe, it, expect } from "bun:test"
import { jsx, render, Show, For } from "../src"
import { createSignal, createResource, effect, onCleanup } from "@kikojs/signal"

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

describe("component lifecycle ownership", () => {
  it("disposes a component-body effect when render() is disposed", async () => {
    const count = createSignal(0)
    let runs = 0
    const App = () => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("div", { children: "app" })
    }
    const container = document.createElement("div")
    const dispose = render(jsx(App, null), container)
    expect(runs).toBe(1)
    dispose()
    count.set(1)
    await flush()
    expect(runs).toBe(1)
  })

  it("runs component-body onCleanup when render() is disposed", () => {
    let cleaned = 0
    const App = () => {
      onCleanup(() => {
        cleaned++
      })
      return jsx("div", { children: "app" })
    }
    const container = document.createElement("div")
    const dispose = render(jsx(App, null), container)
    expect(cleaned).toBe(0)
    dispose()
    expect(cleaned).toBe(1)
  })

  it("disposes an effect in a nested component returning null on render dispose", async () => {
    const count = createSignal(0)
    let runs = 0
    const Empty = () => {
      effect(() => {
        count.get()
        runs++
      })
      return null as unknown as Node
    }
    const App = () => jsx("div", { children: jsx(Empty, null) })
    const container = document.createElement("div")
    const dispose = render(jsx(App, null), container)
    expect(runs).toBe(1)
    dispose()
    count.set(1)
    await flush()
    expect(runs).toBe(1)
  })

  it("disposes a component effect when a Show branch is swapped out", async () => {
    const on = createSignal(true)
    const count = createSignal(0)
    let runs = 0
    const Child = () => {
      effect(() => {
        count.get()
        runs++
      })
      return jsx("span", { children: "on" })
    }
    const container = document.createElement("div")
    // 函数 children 换出时完整清理（静态 children 按 Show 契约保留）
    const dispose = render(
      Show({
        when: on,
        fallback: jsx("span", { children: "off" }),
        children: () => jsx(Child, null),
      }),
      container,
    )
    expect(runs).toBe(1)
    on.set(false)
    await flush()
    expect(container.textContent).toBe("off")
    count.set(1)
    await flush()
    expect(runs).toBe(1)
    dispose()
  })

  it("disposes a component effect when a keyed For entry is removed", async () => {
    const list = createSignal([{ id: 1 }, { id: 2 }])
    const count = createSignal(0)
    const runs = new Map<number, number>()
    const Row = (props: { id: number }) => {
      effect(() => {
        count.get()
        runs.set(props.id, (runs.get(props.id) ?? 0) + 1)
      })
      return jsx("li", { children: String(props.id) })
    }
    const container = document.createElement("div")
    const dispose = render(
      For({
        each: list,
        getKey: item => item.id,
        children: item => jsx(Row, { id: item().id }),
      }),
      container,
    )
    expect(container.textContent).toBe("12")
    list.set([{ id: 2 }])
    await flush()
    expect(container.textContent).toBe("2")
    count.set(1)
    await flush()
    expect(runs.get(1)).toBe(1)
    expect(runs.get(2)).toBe(2)
    dispose()
  })

  it("auto-disposes a createResource created in a component on unmount", async () => {
    const source = createSignal(0)
    let fetches = 0
    let resource!: ReturnType<typeof createResource<string>>
    const App = () => {
      resource = createResource(async () => {
        fetches++
        source.get()
        return "data"
      })
      return jsx("div", { children: "app" })
    }
    const container = document.createElement("div")
    const dispose = render(jsx(App, null), container)
    await flush()
    expect(fetches).toBe(1)
    dispose()
    expect(resource.loading.get()).toBe(false)
    source.set(1)
    await flush()
    expect(fetches).toBe(1)
  })

  it("disposes a null-returning component created inside a For children function", async () => {
    const list = createSignal([1])
    const count = createSignal(0)
    let runs = 0
    const Empty = () => {
      effect(() => {
        count.get()
        runs++
      })
      return null as unknown as Node
    }
    const container = document.createElement("div")
    const dispose = render(For({ each: list, children: () => jsx(Empty, null) }), container)
    expect(runs).toBe(1)
    // 条目存活期间（即便组件返回 null）effect 必须保持响应
    count.set(1)
    await flush()
    expect(runs).toBe(2)
    list.set([])
    await flush()
    count.set(2)
    await flush()
    expect(runs).toBe(2)
    dispose()
  })

  it("disposes a null-returning component created inside a Show children function", async () => {
    const when = createSignal(true)
    const count = createSignal(0)
    let runs = 0
    const Empty = () => {
      effect(() => {
        count.get()
        runs++
      })
      return null as unknown as Node
    }
    const container = document.createElement("div")
    const dispose = render(
      Show({ when, fallback: "off", children: () => jsx(Empty, null) }),
      container,
    )
    expect(runs).toBe(1)
    count.set(1)
    await flush()
    expect(runs).toBe(2)
    when.set(false)
    await flush()
    count.set(2)
    await flush()
    expect(runs).toBe(2)
    dispose()
  })

  it("disposes effects in nested component subtrees", async () => {
    const count = createSignal(0)
    let parentRuns = 0
    let childRuns = 0
    const Child = () => {
      effect(() => {
        count.get()
        childRuns++
      })
      return jsx("span", { children: "child" })
    }
    const Parent = () => {
      effect(() => {
        count.get()
        parentRuns++
      })
      return jsx("div", { children: jsx(Child, null) })
    }
    const container = document.createElement("div")
    const dispose = render(jsx(Parent, null), container)
    expect(parentRuns).toBe(1)
    expect(childRuns).toBe(1)
    dispose()
    count.set(1)
    await flush()
    expect(parentRuns).toBe(1)
    expect(childRuns).toBe(1)
  })
})
