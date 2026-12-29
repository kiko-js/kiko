/** @jsxImportSource @kikojs/dom */
import "./setup"
import { describe, it, expect } from "bun:test"
import { jsx, render, Show, For, ErrorBoundary, onMount } from "../src"
import { createSignal, createResource, effect, onCleanup } from "@kikojs/signal"
import { setSSRRuntime } from "../src/ssr-mode"
import { renderToFragment, ssrRuntime } from "../src/ssr"
import { captureConsoleError } from "./console-capture"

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

describe("component lifecycle — ownership edge cases", () => {
  it("disposes effects of a component returning an array on render dispose", async () => {
    const count = createSignal(0)
    let runs = 0
    const Pair = () => {
      effect(() => {
        count.get()
        runs++
      })
      return [jsx("span", { children: "a" }), jsx("span", { children: "b" })] as unknown as Node
    }
    const container = document.createElement("div")
    const dispose = render(jsx("div", { children: jsx(Pair, null) }) as Node, container)
    expect(container.textContent).toBe("ab")
    expect(runs).toBe(1)
    count.set(1)
    await flush()
    expect(runs).toBe(2)
    dispose()
    count.set(2)
    await flush()
    expect(runs).toBe(2)
  })

  it("keeps a text-returning component's effect owned until render dispose", async () => {
    const count = createSignal(0)
    let runs = 0
    let cleaned = 0
    const Text = () => {
      effect(() => {
        count.get()
        runs++
      })
      onCleanup(() => {
        cleaned++
      })
      return "txt" as unknown as Node
    }
    const container = document.createElement("div")
    const dispose = render(jsx("div", { children: jsx(Text, null) }) as Node, container)
    expect(container.textContent).toBe("txt")
    expect(runs).toBe(1)
    expect(cleaned).toBe(0)
    count.set(1)
    await flush()
    expect(runs).toBe(2)
    dispose()
    expect(cleaned).toBe(1)
    count.set(2)
    await flush()
    expect(runs).toBe(2)
  })

  it("disposes a component's effect when the component throws after creating it", () => {
    const count = createSignal(0)
    let runs = 0
    let cleaned = 0
    const Bad = () => {
      effect(() => {
        count.get()
        runs++
      })
      onCleanup(() => {
        cleaned++
      })
      throw new Error("boom")
    }
    const container = document.createElement("div")
    const { errors } = captureConsoleError(() => {
      expect(() => render(jsx("div", { children: jsx(Bad, null) }) as Node, container)).toThrow(
        "boom",
      )
    })
    expect(errors).toEqual([])
    expect(runs).toBe(1)
    // The half-rendered owner was disposed immediately on the throw path.
    expect(cleaned).toBe(1)
    count.set(1)
    return flush().then(() => {
      expect(runs).toBe(1)
    })
  })

  it("a throwing component inside an ErrorBoundary releases its partial effect", async () => {
    const count = createSignal(0)
    let runs = 0
    const Bad = () => {
      effect(() => {
        count.get()
        runs++
      })
      throw new Error("boom")
    }
    const container = document.createElement("div")
    render(
      jsx("div", {
        children: ErrorBoundary({ fallback: "fb", children: () => jsx(Bad, null) }),
      }) as Node,
      container,
    )
    expect(container.textContent).toBe("fb")
    const initial = runs
    count.set(1)
    await flush()
    expect(runs).toBe(initial)
  })

  it("a component effect that throws is reported and keeps reacting", async () => {
    const count = createSignal(0)
    let runs = 0
    const errors: unknown[] = []
    const prev = globalThis.reportError
    globalThis.reportError = (e: unknown) => errors.push(e)
    try {
      const App = () => {
        effect(() => {
          count.get()
          runs++
          if (count.get() === 1) throw new Error("effect boom")
        })
        return jsx("div", { children: "app" })
      }
      const container = document.createElement("div")
      const dispose = render(jsx(App, null), container)
      count.set(1)
      await flush()
      await flush()
      expect(errors.length).toBe(1)
      expect((errors[0] as Error).message).toBe("effect boom")
      // The effect's watcher still re-arms after the throw.
      count.set(2)
      await flush()
      expect(runs).toBe(3)
      dispose()
    } finally {
      globalThis.reportError = prev
    }
  })
})

describe("onMount", () => {
  it("runs after render insertion with the subtree connected and children present", async () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const observed: {
      value: { connected: boolean; childCount: number; text: string | null } | null
    } = { value: null }
    const App = (): Node => {
      onMount(() => {
        const el = container.querySelector("div")!
        observed.value = {
          connected: el.isConnected,
          childCount: el.querySelectorAll("span").length,
          text: el.textContent,
        }
      })
      return jsx("div", {
        children: [jsx("span", { children: "a" }), jsx("span", { children: "b" })],
      }) as Node
    }
    const dispose = render(jsx(App, null), container)
    // Deferred to a microtask: not run synchronously during render.
    expect(observed.value).toBeNull()
    await Promise.resolve()
    expect(observed.value).toEqual({ connected: true, childCount: 2, text: "ab" })
    dispose()
    container.remove()
  })

  it("runs the returned cleanup when the owner is disposed", async () => {
    let mounted = 0
    let cleaned = 0
    const App = (): Node => {
      onMount(() => {
        mounted++
        return () => {
          cleaned++
        }
      })
      return jsx("div", { children: "x" }) as Node
    }
    const container = document.createElement("div")
    const dispose = render(jsx(App, null), container)
    await Promise.resolve()
    expect(mounted).toBe(1)
    expect(cleaned).toBe(0)
    dispose()
    expect(cleaned).toBe(1)
  })

  it("re-enters the owner so effects created inside onMount are disposed with it", async () => {
    const count = createSignal(0)
    let runs = 0
    const App = (): Node => {
      onMount(() => {
        effect(() => {
          count.get()
          runs++
        })
      })
      return jsx("div", { children: "x" }) as Node
    }
    const container = document.createElement("div")
    const dispose = render(jsx(App, null), container)
    await flush()
    expect(runs).toBe(1)
    dispose()
    count.set(1)
    await flush()
    expect(runs).toBe(1)
    container.remove()
  })

  it("skips the callback when the owner is disposed before the microtask", async () => {
    let ran = 0
    const App = (): Node => {
      onMount(() => {
        ran++
      })
      return jsx("div", { children: "x" }) as Node
    }
    const container = document.createElement("div")
    const dispose = render(jsx(App, null), container)
    dispose()
    await flush()
    expect(ran).toBe(0)
  })

  it("runs the returned cleanup when a Show branch is swapped out", async () => {
    let mounted = 0
    let cleaned = 0
    const on = createSignal(true)
    const Branch = (): Node => {
      onMount(() => {
        mounted++
        return () => {
          cleaned++
        }
      })
      return jsx("span", { children: "on" }) as Node
    }
    const container = document.createElement("div")
    const dispose = render(
      Show({ when: on, fallback: "off", children: () => jsx(Branch, null) }),
      container,
    )
    await flush()
    expect(mounted).toBe(1)
    on.set(false)
    await flush()
    expect(container.textContent).toBe("off")
    expect(cleaned).toBe(1)
    dispose()
  })

  it("is a no-op under SSR", async () => {
    let ran = 0
    const App = (): Node => {
      onMount(() => {
        ran++
      })
      return jsx("div", { children: "ssr" }) as Node
    }
    setSSRRuntime(ssrRuntime)
    try {
      const html = await renderToFragment(() => jsx(App, null))
      expect(html).toBe("<div>ssr</div>")
      await flush()
      expect(ran).toBe(0)
    } finally {
      setSSRRuntime(null)
    }
  })

  it("still runs without an owner context, but the returned cleanup cannot be registered", async () => {
    let ran = 0
    let cleaned = 0
    onMount(() => {
      ran++
      return () => {
        cleaned++
      }
    })
    await flush()
    expect(ran).toBe(1)
    expect(cleaned).toBe(0)
  })

  it("reports errors thrown by the callback and keeps the app usable", async () => {
    const errors: unknown[] = []
    const prev = globalThis.reportError
    globalThis.reportError = (e: unknown) => errors.push(e)
    try {
      const App = (): Node => {
        onMount(() => {
          throw new Error("mount boom")
        })
        return jsx("div", { children: "app" }) as Node
      }
      const container = document.createElement("div")
      const dispose = render(jsx(App, null), container)
      await flush()
      expect(errors.length).toBe(1)
      expect((errors[0] as Error).message).toBe("mount boom")
      expect(container.textContent).toBe("app")
      dispose()
    } finally {
      globalThis.reportError = prev
    }
  })
})
