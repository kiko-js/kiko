/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll } from "bun:test"
import { jsx, cleanupWatchers } from "../src/jsx-runtime"
import { Show, For, Suspend, ErrorBoundary } from "../src/flow"
import { Signal } from "signal-polyfill"
import { createSignal } from "../src/signal"
import { effect } from "@kikojs/signal"
import { isReactiveNode } from "../src/reactive"

beforeAll(async () => {
  await import("./setup")
})

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  queueMicrotask(resolve)
  return promise
}

describe("signal child — structural", () => {
  it("renders a signal whose value is an Element", async () => {
    const spanA = jsx("span", { id: "a", children: "A" })
    const spanB = jsx("span", { id: "b", children: "B" })
    const which = createSignal<Node>(spanA)
    const el = jsx("div", { children: which }) as HTMLElement
    expect(el.querySelector("#a")?.textContent).toBe("A")
    which.set(spanB)
    await flush()
    expect(el.querySelector("#a")).toBeNull()
    expect(el.querySelector("#b")?.textContent).toBe("B")
  })

  it("swaps nodes and cleans up the old inner watchers", async () => {
    const node = createSignal<Node>(jsx("p", { children: "first" }))
    const el = jsx("div", { children: node }) as HTMLElement
    expect(el.textContent).toBe("first")
    node.set(jsx("p", { children: "second" }))
    await flush()
    expect(el.textContent).toBe("second")
  })

  it("cleans up inner watchers when the swapped-out node is replaced", async () => {
    const which = createSignal(true)
    const inner = createSignal("hello")
    const p = jsx("p", { children: inner })
    const gone = jsx("p", { children: "gone" })
    const node = createSignal<Node>(p)
    const el = jsx("div", { children: node }) as HTMLElement
    expect(el.textContent).toBe("hello")
    inner.set("world")
    await flush()
    expect(el.textContent).toBe("world")
    node.set(gone)
    await flush()
    expect(el.textContent).toBe("gone")
    // old inner-watcher is gone: mutating inner must not affect DOM
    inner.set("x")
    await flush()
    expect(el.textContent).toBe("gone")
    void which
  })

  it("renders a signal whose value is null as nothing", async () => {
    const v = createSignal<unknown>(null)
    const el = jsx("div", { children: v }) as HTMLElement
    expect(el.textContent).toBe("")
    v.set("text")
    await flush()
    expect(el.textContent).toBe("text")
    v.set(null)
    await flush()
    expect(el.textContent).toBe("")
  })

  it("renders a signal whose value is an array in order", async () => {
    const v = createSignal<unknown[]>([
      jsx("span", { children: "x" }),
      jsx("span", { children: "y" }),
      jsx("span", { children: "z" }),
    ])
    const el = jsx("div", { children: v }) as HTMLElement
    expect(Array.from(el.children).map(c => c.textContent)).toEqual(["x", "y", "z"])
    v.set([jsx("p", { children: "z" })])
    await flush()
    expect(el.children.length).toBe(1)
    expect(el.querySelector("p")?.textContent).toBe("z")
  })
})

describe("Show", () => {
  it("renders children when truthy, fallback when falsy", () => {
    const show = createSignal(true)
    const el = jsx("div", {
      children: Show({ when: show, fallback: "none", children: "yes" }),
    }) as HTMLElement
    expect(el.textContent).toBe("yes")
  })

  it("renders fallback when falsy from the very first render", () => {
    // 回归：此前客户端首次 falsy 渲染为空，而 SSR 输出 fallback —— 语义不一致。
    // 与 ssrShow / hydrateShow 保持一致：falsy 时渲染 fallback。
    const el = jsx("div", {
      children: Show({ when: false, fallback: "none", children: "yes" }),
    }) as HTMLElement
    expect(el.textContent).toBe("none")
  })

  it("renders fallback when the when-signal starts falsy", async () => {
    const show = createSignal(false)
    const el = jsx("div", {
      children: Show({ when: show, fallback: "none", children: "yes" }),
    }) as HTMLElement
    expect(el.textContent).toBe("none")
    show.set(true)
    await flush()
    expect(el.textContent).toBe("yes")
    show.set(false)
    await flush()
    expect(el.textContent).toBe("none")
  })

  it("swaps to fallback when the signal flips false", async () => {
    const show = createSignal(true)
    const el = jsx("div", {
      children: Show({ when: show, fallback: "none", children: "yes" }),
    }) as HTMLElement
    expect(el.textContent).toBe("yes")
    show.set(false)
    await flush()
    expect(el.textContent).toBe("none")
    show.set(true)
    await flush()
    expect(el.textContent).toBe("yes")
  })

  it("passes the truthy value to a function child", () => {
    const user = createSignal<{ name: string } | null>({ name: "Ada" })
    const el = jsx("div", {
      children: Show({
        when: user,
        children: (u: { name: string }) => `Hi ${u.name}`,
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("Hi Ada")
  })

  it("renders nothing when falsy and no fallback", () => {
    const show = createSignal(false)
    const el = jsx("div", {
      children: Show({ when: show, children: "yes" }),
    }) as HTMLElement
    expect(el.textContent).toBe("")
  })

  it("cleans up on dispose", async () => {
    const show = createSignal(true)
    const inner = createSignal("v")
    const container = document.createElement("div")
    const el = jsx("div", {
      children: Show({ when: show, children: jsx("p", { children: inner }) }),
    }) as HTMLElement
    container.appendChild(el)
    inner.set("v2")
    await flush()
    expect(el.textContent).toBe("v2")
    cleanupWatchers(container)
    inner.set("v3")
    await flush()
    expect(el.textContent).toBe("v2")
  })

  it("skips DOM churn when truthiness is unchanged (static children)", async () => {
    const container = document.createElement("div")
    const when = createSignal(1)
    const el = jsx("div", {
      children: Show({ when, fallback: "off", children: "on" }),
    }) as HTMLElement
    container.appendChild(el)
    // 计数换出操作:真值不变(1→2)时静态分支是同批缓存节点,不应重插
    let removed = 0
    const orig = el.removeChild.bind(el)
    // 无害替换:仅计数后转调原实现(类型上需要显式收窄)
    el.removeChild = ((n: Node) => {
      removed++
      return orig(n)
    }) as typeof el.removeChild
    when.set(2)
    await flush()
    expect(removed).toBe(0)
    expect(el.textContent).toBe("on")
    // 真值变化(1→0,falsy)仍正常切换(sanity:计数探针有效)
    when.set(0)
    await flush()
    expect(removed).toBeGreaterThan(0)
    expect(el.textContent).toBe("off")
    cleanupWatchers(container)
  })
})

describe("For", () => {
  it("renders a static list", () => {
    const el = jsx("ul", {
      children: For({
        each: ["a", "b", "c"],
        children: item => jsx("li", { children: item }),
      }),
    }) as HTMLElement
    expect(Array.from(el.querySelectorAll("li")).map(li => li.textContent)).toEqual(["a", "b", "c"])
  })

  it("re-renders when the each-signal changes", async () => {
    const list = createSignal<string[]>(["a", "b"])
    const el = jsx("ul", {
      children: For({
        each: list,
        children: item => jsx("li", { children: item }),
      }),
    }) as HTMLElement
    expect(Array.from(el.querySelectorAll("li")).map(li => li.textContent)).toEqual(["a", "b"])
    list.set(["x", "y", "z"])
    await flush()
    expect(Array.from(el.querySelectorAll("li")).map(li => li.textContent)).toEqual(["x", "y", "z"])
    list.set(["only"])
    await flush()
    expect(Array.from(el.querySelectorAll("li")).map(li => li.textContent)).toEqual(["only"])
  })

  it("reuses nodes for object items on reorder without re-running children", async () => {
    const a = { id: 1 }
    const b = { id: 2 }
    const runs: number[] = []
    const list = createSignal([a, b])
    const el = jsx("ul", {
      children: For({
        each: list,
        children: item => {
          runs.push(item.id)
          return jsx("li", { children: item.id })
        },
      }),
    }) as HTMLElement
    expect(Array.from(el.querySelectorAll("li")).map(li => li.textContent)).toEqual(["1", "2"])
    expect(runs).toEqual([1, 2])
    list.set([b, a])
    await flush()
    // 同一引用换位:节点复用、children 不重跑,顺序跟随数据
    expect(runs).toEqual([1, 2])
    expect(Array.from(el.querySelectorAll("li")).map(li => li.textContent)).toEqual(["2", "1"])
  })

  it("creates nodes only for new object keys and drops removed ones", async () => {
    const a = { id: 1 }
    const b = { id: 2 }
    const c = { id: 3 }
    const runs: number[] = []
    const list = createSignal([a, b])
    jsx("ul", {
      children: For({
        each: list,
        children: item => {
          runs.push(item.id)
          return jsx("li", { children: item.id })
        },
      }),
    })
    list.set([c, a])
    await flush()
    // b 移除、c 新建、a 复用:只有 c 重跑 children
    expect(runs).toEqual([1, 2, 3])
  })

  it("falls back to full re-render for duplicate items (same ref or primitive value)", async () => {
    const shared = { id: 1 }
    const list = createSignal([shared, shared])
    const el = jsx("ul", {
      children: For({
        each: list,
        children: (item: { id: number }) => jsx("li", { children: item.id }),
      }),
    }) as HTMLElement
    expect(Array.from(el.querySelectorAll("li")).map(li => li.textContent)).toEqual(["1", "1"])
    const strings = createSignal(["a", "a", "b"])
    const el2 = jsx("ul", {
      children: For({
        each: strings,
        children: item => jsx("li", { children: item }),
      }),
    }) as HTMLElement
    expect(Array.from(el2.querySelectorAll("li")).map(li => li.textContent)).toEqual([
      "a",
      "a",
      "b",
    ])
    strings.set(["b", "a"])
    await flush()
    expect(Array.from(el2.querySelectorAll("li")).map(li => li.textContent)).toEqual(["b", "a"])
  })

  it("passes an index accessor", () => {
    const seen: [string, number][] = []
    jsx("ul", {
      children: For({
        each: ["a", "b"],
        children: (item, index) => {
          seen.push([item, index()])
          return jsx("li", { children: item })
        },
      }),
    })
    expect(seen).toEqual([
      ["a", 0],
      ["b", 1],
    ])
  })

  it("cleans up item watchers when the list shrinks", async () => {
    const list = createSignal<number[]>([1, 2])
    const itemSig = createSignal("orig")
    const el = jsx("ul", {
      children: For({
        each: list,
        children: () => jsx("li", { children: itemSig }),
      }),
    }) as HTMLElement
    expect(Array.from(el.querySelectorAll("li")).map(li => li.textContent)).toEqual([
      "orig",
      "orig",
    ])
    itemSig.set("new")
    await flush()
    expect(Array.from(el.querySelectorAll("li")).map(li => li.textContent)).toEqual(["new", "new"])
    list.set([1])
    await flush()
    expect(el.querySelectorAll("li").length).toBe(1)
    // remaining item still reactive
    itemSig.set("again")
    await flush()
    expect(el.querySelector("li")?.textContent).toBe("again")
  })

  it("getKey reuses DOM nodes by key and updates in place", async () => {
    const list = createSignal<{ id: number; v: string }[]>([
      { id: 1, v: "a" },
      { id: 2, v: "b" },
    ])
    const el = jsx("ul", {
      children: For({
        each: list,
        getKey: item => item.id,
        children: item => {
          // accessor: the fn runs once per key; a derived computed binds
          // `.v` as a signal child so updates propagate in place.
          const v = new Signal.Computed(() => item().v)
          const li = document.createElement("li") as HTMLElement
          li.appendChild(jsx("span", { children: v }) as HTMLElement)
          return li
        },
      }),
    }) as HTMLElement
    const texts = () => Array.from(el.querySelectorAll("li span")).map(s => s.textContent)
    // Keyed in-place update is two microtasks: For's render sets the entry
    // state, then the span's watcher re-reads the derived accessor.
    const sync = async (): Promise<void> => {
      await flush()
      await flush()
    }
    expect(texts()).toEqual(["a", "b"])

    // Update value of id=1 without changing keys: node reused, fn NOT re-run.
    list.set([
      { id: 1, v: "A" },
      { id: 2, v: "b" },
    ])
    await sync()
    expect(texts()).toEqual(["A", "b"])

    // Reorder: same keys, new order — DOM nodes move, no re-create.
    const liBefore = el.querySelectorAll("li")[1]
    list.set([
      { id: 2, v: "b" },
      { id: 1, v: "A" },
    ])
    await sync()
    expect(texts()).toEqual(["b", "A"])
    expect(el.querySelectorAll("li")[0]).toBe(liBefore)

    // Insert a new key in the middle.
    list.set([
      { id: 2, v: "b" },
      { id: 3, v: "c" },
      { id: 1, v: "A" },
    ])
    await sync()
    expect(texts()).toEqual(["b", "c", "A"])

    // Remove a key — its subtree disposed.
    list.set([{ id: 1, v: "A" }])
    await sync()
    expect(texts()).toEqual(["A"])
  })

  it("getKey index accessor is signalized: reorders update index bindings", async () => {
    // 回归：idx 曾是非信号字段，同一对象引用移动位置时（state.set 相等跳过）
    // 绑定 index 的 computed 不重算，重排后索引显示旧值。
    const items = [
      { id: 1, v: "a" },
      { id: 2, v: "b" },
    ]
    const list = createSignal(items)
    const el = jsx("ul", {
      children: For({
        each: list,
        getKey: item => item.id,
        children: (item, index) => {
          const text = new Signal.Computed(() => `${item().v}:${index()}`)
          const li = document.createElement("li") as HTMLElement
          li.appendChild(jsx("span", { children: text }) as HTMLElement)
          return li
        },
      }),
    }) as HTMLElement
    const texts = () => Array.from(el.querySelectorAll("li span")).map(s => s.textContent)
    const sync = async (): Promise<void> => {
      await flush()
      await flush()
    }
    expect(texts()).toEqual(["a:0", "b:1"])

    // 同一引用交换位置：state 相等跳过，但 idx 信号变化必须驱动重算
    list.set([items[1]!, items[0]!])
    await sync()
    expect(texts()).toEqual(["b:0", "a:1"])

    // 再插入：新 key 占 index 0，原 index 0 → 1
    list.set([{ id: 3, v: "c" }, items[1]!, items[0]!])
    await sync()
    expect(texts()).toEqual(["c:0", "b:1", "a:2"])
  })

  it("D4 — append keeps surviving keyed nodes attached (no detach/reattach)", async () => {
    const list = createSignal<{ id: number }[]>([{ id: 1 }, { id: 2 }, { id: 3 }])
    const container = document.createElement("div")
    document.body.appendChild(container)
    container.appendChild(
      jsx("ul", {
        children: For({
          each: list,
          getKey: item => item.id,
          children: item => jsx("li", { children: String(item().id) }),
        }),
      }) as Node,
    )
    const before = Array.from(container.querySelectorAll("li"))
    expect(before.map(n => n.textContent)).toEqual(["1", "2", "3"])
    // capture a surviving node
    const survivor = before[0]!
    const survivorParent = survivor.parentNode
    // Append a new item at the end.
    list.set([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }])
    await flush()
    await flush()
    const after = Array.from(container.querySelectorAll("li"))
    expect(after.map(n => n.textContent)).toEqual(["1", "2", "3", "4"])
    // The surviving node is the SAME reference and was NOT detached/reattached
    // (its parent element is unchanged — no removeChild/insertBefore happened).
    expect(after[0]).toBe(survivor)
    expect(survivor.parentNode).toBe(survivorParent)
    expect(survivor.isConnected).toBe(true)
    // The appended node is present in the right position (last).
    expect(after[3]!.textContent).toBe("4")
  })

  it("renders children that return arrays of nodes", async () => {
    const container = document.createElement("div")
    const list = createSignal<string[][]>([["a", "b"], ["c"]])
    const el = jsx("div", {
      children: For({
        each: list,
        children: group => group.map(v => jsx("li", { children: v })),
      }),
    }) as HTMLElement
    container.appendChild(el)
    expect(Array.from(container.querySelectorAll("li")).map(n => n.textContent)).toEqual([
      "a",
      "b",
      "c",
    ])
    // 重建身份键:数组引用变化 → 整表重建
    list.set([["x"]])
    await flush()
    expect(Array.from(container.querySelectorAll("li")).map(n => n.textContent)).toEqual(["x"])
  })
})

describe("static branch retention", () => {
  it("Show static children keep signal bindings across toggles", async () => {
    const show = createSignal(true)
    const count = createSignal(1)
    const staticChildren = jsx("span", { children: count })
    const el = jsx("div", {
      children: Show({ when: show, children: staticChildren }),
    }) as HTMLElement
    expect(el.textContent).toBe("1")
    show.set(false)
    await flush()
    expect(el.textContent).toBe("")
    show.set(true)
    await flush()
    expect(el.textContent).toBe("1")
    // 修复前:换出时 cleanupWatchers 删除绑定,重挂载后 count 变化不再更新
    count.set(2)
    await flush()
    expect(el.textContent).toBe("2")
  })

  it("Suspend fallback keeps signal bindings across repeated pendings", async () => {
    const count = createSignal(1)
    const fallback = jsx("span", { children: count })
    const state = createSignal<unknown>(null)
    let resolve1!: (v: unknown) => void
    state.set(
      new Promise<unknown>(r => {
        resolve1 = r
      }),
    )
    const el = jsx("div", {
      children: Suspend({ fallback, children: state }),
    }) as HTMLElement
    expect(el.textContent).toBe("1") // fallback
    resolve1(jsx("b", { children: "one" }))
    await flush()
    await flush()
    expect(el.textContent).toBe("one")
    // 再次挂起:fallback 重新显示,绑定必须仍然存活
    let resolve2!: (v: unknown) => void
    state.set(
      new Promise<unknown>(r => {
        resolve2 = r
      }),
    )
    await flush()
    expect(el.textContent).toBe("1")
    count.set(2)
    await flush()
    expect(el.textContent).toBe("2")
    resolve2(jsx("i", { children: "two" }))
    await flush()
    await flush()
    expect(el.textContent).toBe("two")
  })

  it("ErrorBoundary fallback keeps signal bindings across retries", async () => {
    const count = createSignal(1)
    const fallback = jsx("span", { children: count })
    const reset = new Signal.State(0)
    const flag = createSignal(true)
    const el = jsx("div", {
      children: ErrorBoundary({
        fallback,
        resetSignal: reset,
        children: () => {
          if (flag.get()) throw new Error("boom")
          return jsx("b", { children: "ok" })
        },
      }),
    }) as HTMLElement
    // 初始抛错 → fallback
    expect(el.textContent).toBe("1")
    // 重试成功 → 换出 fallback(保留 watcher)
    flag.set(false)
    reset.set(1)
    await flush()
    await flush()
    expect(el.textContent).toBe("ok")
    // 再次出错 → fallback 重挂载,绑定必须存活
    flag.set(true)
    reset.set(2)
    await flush()
    await flush()
    expect(el.textContent).toBe("1")
    count.set(2)
    await flush()
    expect(el.textContent).toBe("2")
  })
})

describe("Show — D3 lifecycle, fallback thunks, diagnostics", () => {
  it("re-runs function children on truthy -> truthy changes with the new value", async () => {
    const n = createSignal(1)
    const seen: number[] = []
    const el = jsx("div", {
      children: Show({
        when: n,
        fallback: "off",
        children: (v: number) => {
          seen.push(v)
          return jsx("span", { children: `on:${v}` })
        },
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("on:1")
    expect(seen).toEqual([1])
    n.set(2)
    await flush()
    expect(el.textContent).toBe("on:2")
    expect(seen).toEqual([1, 2])
  })

  it("passes the current falsy condition to a function fallback and re-runs it while falsy", async () => {
    const cond = createSignal<number | false | null>(0)
    const seen: unknown[] = []
    const el = jsx("div", {
      children: Show({
        when: cond,
        children: (v: number) => jsx("span", { children: `on:${v}` }),
        fallback: v => {
          seen.push(v)
          return jsx("span", { children: `off:${String(v)}` })
        },
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("off:0")
    cond.set(false)
    await flush()
    expect(el.textContent).toBe("off:false")
    cond.set(null)
    await flush()
    expect(el.textContent).toBe("off:null")
    cond.set(5)
    await flush()
    expect(el.textContent).toBe("on:5")
    cond.set(0)
    await flush()
    expect(el.textContent).toBe("off:0")
    // Falsy -> falsy notifications re-run the fallback thunk (no short-circuit).
    expect(seen).toEqual([0, false, null, 0])
  })

  it("disposes a function fallback's owner when the branch swaps out", async () => {
    const when = createSignal(false)
    const count = createSignal(0)
    let runs = 0
    const el = jsx("div", {
      children: Show({
        when,
        children: "on",
        fallback: () => {
          effect(() => {
            count.get()
            runs++
          })
          return jsx("span", { children: "off" })
        },
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("off")
    expect(runs).toBe(1)
    when.set(true)
    await flush()
    expect(el.textContent).toBe("on")
    count.set(1)
    await flush()
    expect(runs).toBe(1)
  })

  it("disposes a function child's owner when the truthiness flips", async () => {
    const when = createSignal(true)
    const count = createSignal(0)
    let runs = 0
    const el = jsx("div", {
      children: Show({
        when,
        fallback: "off",
        children: () => {
          effect(() => {
            count.get()
            runs++
          })
          return jsx("span", { children: "on" })
        },
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("on")
    expect(runs).toBe(1)
    when.set(false)
    await flush()
    expect(el.textContent).toBe("off")
    count.set(1)
    await flush()
    expect(runs).toBe(1)
  })

  it("keeps a static fallback's bindings alive while a function child toggles", async () => {
    const when = createSignal(true)
    const label = createSignal("a")
    const fallback = jsx("span", { children: label })
    const el = jsx("div", {
      children: Show({
        when,
        fallback,
        children: () => jsx("b", { children: "on" }),
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("on")
    when.set(false)
    await flush()
    expect(el.textContent).toBe("a")
    when.set(true)
    await flush()
    expect(el.textContent).toBe("on")
    when.set(false)
    await flush()
    expect(el.textContent).toBe("a")
    label.set("b")
    await flush()
    expect(el.textContent).toBe("b")
  })

  it("keeps static children's bindings alive when a function fallback is shown in between", async () => {
    const when = createSignal(true)
    const label = createSignal("a")
    const el = jsx("div", {
      children: Show({
        when,
        fallback: () => jsx("i", { children: "fb" }),
        children: jsx("span", { children: label }),
      }),
    }) as HTMLElement
    expect(el.textContent).toBe("a")
    when.set(false)
    await flush()
    expect(el.textContent).toBe("fb")
    when.set(true)
    await flush()
    expect(el.textContent).toBe("a")
    // The static children were retained across the function fallback: their
    // inner signal binding must still be live after re-show.
    label.set("b")
    await flush()
    expect(el.textContent).toBe("b")
    when.set(false)
    await flush()
    expect(el.textContent).toBe("fb")
    when.set(true)
    await flush()
    expect(el.textContent).toBe("b")
  })

  it("uses JS truthiness for when (NaN, 0n, -0, '' are falsy)", () => {
    for (const falsy of [NaN, 0n, -0, "", 0, false, null, undefined]) {
      const el = jsx("div", {
        children: Show({ when: falsy, fallback: "off", children: "on" }),
      }) as HTMLElement
      expect(el.textContent).toBe("off")
    }
    for (const truthy of [1, 1n, "x", true, {}, []]) {
      const el = jsx("div", {
        children: Show({ when: truthy, fallback: "off", children: "on" }),
      }) as HTMLElement
      expect(el.textContent).toBe("on")
    }
  })

  it("rejects a plain getter function as when", () => {
    const s = createSignal(true)
    expect(() => Show({ when: (() => s.get()) as never, children: "x" })).toThrow(
      /<Show> when=\.\.\. received a plain function/,
    )
  })
})

describe("For — D3 accessors, diagnostics, duplicate keys", () => {
  it("keyed children receive branded item/index accessors that bind directly", async () => {
    // String items with a stable prefix key: the item VALUE is renderable, so
    // `{item}` binds directly and updates in place when the key's value changes.
    const list = createSignal(["1:a", "2:b"])
    const shapes: {
      item?: { callable: boolean; branded: boolean; get: string; hasSignal: boolean }
      index?: { callable: boolean; branded: boolean; get: number; hasSignal: boolean }
    } = {}
    const el = jsx("ul", {
      children: For({
        each: list,
        getKey: value => value.slice(0, value.indexOf(":")),
        children: (item, index) => {
          if (shapes.item === undefined) {
            shapes.item = {
              callable: typeof item === "function",
              branded: isReactiveNode(item),
              get: item.get(),
              hasSignal: item.signal.get() !== undefined,
            }
          }
          if (shapes.index === undefined) {
            shapes.index = {
              callable: typeof index === "function",
              branded: isReactiveNode(index),
              get: index.get(),
              hasSignal: index.signal.get() === 0,
            }
          }
          // Direct binding: `{item}` / `{index}` are recognised via isSignal.
          return jsx("li", { children: [item, ":", index] })
        },
      }),
    }) as HTMLElement
    const texts = () => Array.from(el.querySelectorAll("li")).map(li => li.textContent)
    const sync = async (): Promise<void> => {
      await flush()
      await flush()
    }
    expect(texts()).toEqual(["1:a:0", "2:b:1"])
    expect(shapes.item).toEqual({ callable: true, branded: true, get: "1:a", hasSignal: true })
    expect(shapes.index).toEqual({ callable: true, branded: true, get: 0, hasSignal: true })

    // In-place value update: item binding updates, children do not re-run.
    list.set(["1:A", "2:b"])
    await sync()
    expect(texts()).toEqual(["1:A:0", "2:b:1"])

    // Reorder: both item and index bindings update in place.
    list.set(["2:b", "1:A"])
    await sync()
    expect(texts()).toEqual(["2:b:0", "1:A:1"])
  })

  it("keyed item accessor also supports item() and .get() in derived bindings", async () => {
    const list = createSignal([
      { id: 1, v: "a" },
      { id: 2, v: "b" },
    ])
    let accessor: unknown = undefined
    const el = jsx("ul", {
      children: For({
        each: list,
        getKey: item => item.id,
        children: item => {
          if (accessor === undefined) accessor = item
          const text = new Signal.Computed(() => `${item().v}:${item.get().id}`)
          return jsx("li", { children: text })
        },
      }),
    }) as HTMLElement
    const texts = () => Array.from(el.querySelectorAll("li")).map(li => li.textContent)
    const sync = async (): Promise<void> => {
      await flush()
      await flush()
    }
    expect(texts()).toEqual(["a:1", "b:2"])
    list.set([
      { id: 1, v: "A" },
      { id: 2, v: "b" },
    ])
    await sync()
    expect(texts()).toEqual(["A:1", "b:2"])
    // item() and item.get() read the same per-key state.
    const a = accessor as { (): { v: string; id: number }; get(): { v: string; id: number } }
    expect(a()).toEqual({ id: 1, v: "A" })
    expect(a.get()).toEqual({ id: 1, v: "A" })
  })

  it("identity-mode index is reactive and updates on reorder without re-running children", async () => {
    const a = { id: 1 }
    const b = { id: 2 }
    const c = { id: 3 }
    const list = createSignal([a, b])
    const runs: number[] = []
    const itemTypes: string[] = []
    const shapes: {
      index?: { callable: boolean; branded: boolean; get: number; hasSignal: boolean }
    } = {}
    const el = jsx("ul", {
      children: For({
        each: list,
        children: (item, index) => {
          runs.push(item.id)
          itemTypes.push(typeof item)
          if (shapes.index === undefined) {
            shapes.index = {
              callable: typeof index === "function",
              branded: isReactiveNode(index),
              get: index.get(),
              hasSignal: index.signal.get() === 0,
            }
          }
          // item is the raw value; index is directly bindable.
          return jsx("li", { children: [`${item.id}@`, index] })
        },
      }),
    }) as HTMLElement
    const texts = () => Array.from(el.querySelectorAll("li")).map(li => li.textContent)
    const sync = async (): Promise<void> => {
      await flush()
      await flush()
    }
    expect(texts()).toEqual(["1@0", "2@1"])
    expect(runs).toEqual([1, 2])
    expect(itemTypes).toEqual(["object", "object"])
    expect(shapes.index).toEqual({ callable: true, branded: true, get: 0, hasSignal: true })

    // Reorder only: nodes move, index bindings update, children do not re-run.
    list.set([b, a])
    await sync()
    expect(texts()).toEqual(["2@0", "1@1"])
    expect(runs).toEqual([1, 2])

    // Remove a, insert c: only c's children runs; surviving b's index moves.
    list.set([c, b])
    await sync()
    expect(texts()).toEqual(["3@0", "2@1"])
    expect(runs).toEqual([1, 2, 3])
  })

  it("rejects a plain getter function as each", () => {
    const list = createSignal([1])
    expect(() =>
      For({
        each: (() => list.get()) as unknown as number[],
        children: (n: number) => jsx("li", { children: String(n) }),
      }),
    ).toThrow(/<For> each=\.\.\. received a plain function/)
  })

  it("keyed duplicate keys throw a TypeError up front (client render)", () => {
    const list = createSignal([{ id: 1 }, { id: 1 }])
    let childCalls = 0
    expect(() =>
      For({
        each: list,
        getKey: item => item.id,
        children: item => {
          childCalls++
          return jsx("li", { children: String(item().id) })
        },
      }),
    ).toThrow(TypeError)
    expect(childCalls).toBe(0)
    expect(() =>
      For({
        each: list,
        getKey: item => item.id,
        children: item => jsx("li", { children: String(item().id) }),
      }),
    ).toThrow(/duplicate key 1 at index 1 \(first used at index 0\)/)
  })

  it("accepts a keyed item accessor directly as Show.when", async () => {
    const flags = createSignal([true, false])
    const el = jsx("div", {
      children: For({
        each: flags,
        getKey: (_value, i) => i,
        children: item => Show({ when: item, fallback: "off", children: "on" }),
      }),
    }) as HTMLElement
    const sync = async (): Promise<void> => {
      await flush()
      await flush()
    }
    expect(el.textContent).toBe("onoff")
    flags.set([false, true])
    await sync()
    expect(el.textContent).toBe("offon")
  })

  it("accepts a keyed item accessor directly as a nested For.each source", async () => {
    const rows = createSignal([
      ["k1", "a"],
      ["k2", "b"],
    ])
    const el = jsx("div", {
      children: For({
        each: rows,
        getKey: row => row[0],
        children: row =>
          For({
            each: row,
            children: tag => jsx("span", { children: tag }),
          }),
      }),
    }) as HTMLElement
    const sync = async (): Promise<void> => {
      await flush()
      await flush()
    }
    expect(el.textContent).toBe("k1ak2b")
    rows.set([
      ["k1", "A"],
      ["k2", "b"],
    ])
    await sync()
    expect(el.textContent).toBe("k1Ak2b")
  })
})
