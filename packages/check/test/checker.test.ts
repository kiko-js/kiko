import { describe, expect, it } from "bun:test"
import { checkSource, formatDiagnostics, type CheckDiagnostic } from "../src/index"

const FILE = "fixture.tsx"

function diagnose(source: string, file = FILE): CheckDiagnostic[] {
  return checkSource(file, source)
}

function byCode(source: string, code: string, file = FILE): CheckDiagnostic[] {
  return diagnose(source, file).filter(diagnostic => diagnostic.code === code)
}

describe("useReactHook", () => {
  it("reports React Hook imports and calls with kiko replacement hints", () => {
    const source = `import { useState, useEffect as useFx } from "react"

export function App() {
  const [count, setCount] = useState(0)
  useFx(() => {})
  return <div>{count}</div>
}`
    const diagnostics = byCode(source, "useReactHook")
    expect(diagnostics).toHaveLength(4)
    expect(diagnostics.every(diagnostic => diagnostic.severity === "error")).toBe(true)
    expect(diagnostics.some(diagnostic => diagnostic.message.includes("useState"))).toBe(true)
    expect(diagnostics.some(diagnostic => diagnostic.message.includes("useEffect"))).toBe(true)
    expect(diagnostics.some(diagnostic => diagnostic.hint.includes("createSignal"))).toBe(true)
    expect(diagnostics.some(diagnostic => diagnostic.hint.includes("effect("))).toBe(true)
    const importDiagnostic = diagnostics.find(diagnostic => diagnostic.line === 1)
    expect(importDiagnostic?.line).toBe(1)
    expect(importDiagnostic?.column).toBe(10)
  })

  it("covers every listed hook as a direct call even without an import", () => {
    const hooks = [
      "useState",
      "useEffect",
      "useMemo",
      "useCallback",
      "useContext",
      "useReducer",
      "useRef",
      "useLayoutEffect",
    ]
    for (const hook of hooks) {
      const diagnostics = byCode(
        `export function App() { ${hook}(); return <div/> }`,
        "useReactHook",
      )
      expect(diagnostics, hook).toHaveLength(1)
      expect(diagnostics[0]?.severity).toBe("error")
      expect(diagnostics[0]?.message).toContain(hook)
    }
  })

  it("recognises React namespace and default bindings but not unrelated objects", () => {
    const namespace = `import * as React from "react"
export function App() { React.useState(0); return <div/> }`
    expect(byCode(namespace, "useReactHook")).toHaveLength(1)

    const defaultImport = `import React from "react"
export function App() { React.useEffect(() => {}); return <div/> }`
    expect(byCode(defaultImport, "useReactHook")).toHaveLength(1)

    const unrelated = `const api = { useState: () => 1 }
export function App() { api.useState(); return <div/> }`
    expect(byCode(unrelated, "useReactHook")).toHaveLength(0)
  })

  it("ignores type-only imports from react", () => {
    const declaration = `import type { useState } from "react"
export const value = 1`
    expect(byCode(declaration, "useReactHook")).toHaveLength(0)
    const inline = `import { type useState } from "react"
export const value = 1`
    expect(byCode(inline, "useReactHook")).toHaveLength(0)
  })
})

describe("signalGetInJsx", () => {
  it("warns on .get() in JSX children and attribute expressions", () => {
    const source = `import { createSignal } from "@kikojs/dom"

export function App() {
  const count = createSignal(0)
  return <div title={count.get()}>{count.get()}</div>
}`
    const diagnostics = byCode(source, "signalGetInJsx")
    expect(diagnostics).toHaveLength(2)
    expect(diagnostics.every(diagnostic => diagnostic.severity === "warning")).toBe(true)
    expect(diagnostics.map(diagnostic => [diagnostic.line, diagnostic.column])).toEqual([
      [5, 22],
      [5, 36],
    ])
    expect(diagnostics[0]?.hint).toContain("computed")
  })

  it("does not warn inside event handlers, computed callbacks, or non-zero-arg .get()", () => {
    const source = `import { createSignal } from "@kikojs/dom"
import { computed } from "@kikojs/signal"

export function App(props: { map: Map<string, number> }) {
  const count = createSignal(0)
  const handler = () => count.set(count.get() + 1)
  return (
    <div onClick={handler}>
      <button onClick={() => count.set(count.get() + 1)}>{count}</button>
      <span>{computed(() => count.get())}</span>
      <p>{props.map.get(1)}</p>
    </div>
  )
}`
    expect(byCode(source, "signalGetInJsx")).toHaveLength(0)
  })
})

describe("showForGetter", () => {
  it("reports arrow/function getters on Show.when and For.each", () => {
    const source = `import { Show, For } from "@kikojs/dom"

export function App(props: { items: number[]; open: boolean }) {
  return (
    <div>
      <Show when={() => props.open}><p>open</p></Show>
      <For each={function () { return props.items }}><li>item</li></For>
      <Show when={props.open}><p>ok</p></Show>
      <For each={props.items}><li>ok</li></For>
    </div>
  )
}`
    const diagnostics = byCode(source, "showForGetter")
    expect(diagnostics).toHaveLength(2)
    expect(diagnostics.every(diagnostic => diagnostic.severity === "error")).toBe(true)
    expect(diagnostics[0]?.line).toBe(6)
    expect(diagnostics[1]?.line).toBe(7)
    expect(diagnostics[0]?.message).toContain("Show")
    expect(diagnostics[1]?.message).toContain("For")
    expect(diagnostics[0]?.hint).toContain("when={signal}")
  })

  it("resolves aliased and namespaced control-flow components", () => {
    const aliased = `import { Show as Visibility } from "@kikojs/dom"
export function App() { return <Visibility when={() => true}><p/></Visibility> }`
    expect(byCode(aliased, "showForGetter")).toHaveLength(1)

    const namespaced = `import * as Dom from "@kikojs/dom"
export function App() { return <Dom.For each={() => []}><p/></Dom.For> }`
    expect(byCode(namespaced, "showForGetter")).toHaveLength(1)
  })

  it("does not report identifiers or reactive values", () => {
    const source = `import { Show, For } from "@kikojs/dom"
import { computed } from "@kikojs/signal"
export function App(props: { open: boolean; items: number[]; getter: () => boolean }) {
  return <div><Show when={props.getter}><p/></Show><Show when={computed(() => props.open)}><p/></Show><For each={props.items}><li/></For></div>
}`
    expect(byCode(source, "showForGetter")).toHaveLength(0)
  })
})

describe("functionChildren", () => {
  it("reports function children on ordinary elements, fragments, style and Style", () => {
    const source = `import { Fragment, Style } from "@kikojs/dom"

export function App() {
  return (
    <div>
      <section>{() => <span>bad</span>}</section>
      <article children={() => <span>bad</span>} />
      <>{() => <span>bad</span>}</>
      <style>{() => ""}</style>
      <Style>{() => ""}</Style>
      <Fragment>{() => <span>bad</span>}</Fragment>
    </div>
  )
}`
    const diagnostics = byCode(source, "functionChildren")
    expect(diagnostics).toHaveLength(6)
    expect(diagnostics.every(diagnostic => diagnostic.severity === "error")).toBe(true)
    expect(diagnostics.every(diagnostic => diagnostic.hint.includes("Show"))).toBe(true)
  })

  it("allows render thunks for control-flow components and custom components", () => {
    const source = `import { Show, For, ErrorBoundary, Suspend, NoSSR } from "@kikojs/dom"

export function App(props: { open: boolean; items: number[] }) {
  return (
    <div>
      <Show when={props.open}>{() => <span>ok</span>}</Show>
      <Show when={props.open} children={() => <span>ok</span>} />
      <For each={props.items}>{item => <li>{item}</li>}</For>
      <ErrorBoundary fallback={() => <p>err</p>}>{() => <span>ok</span>}</ErrorBoundary>
      <Suspend fallback={<p>wait</p>}>{() => <span>ok</span>}</Suspend>
      <NoSSR>{() => <span>ok</span>}</NoSSR>
      <Router>{() => <span>ok</span>}</Router>
      <Card>{() => <span>ok</span>}</Card>
    </div>
  )
}`
    expect(byCode(source, "functionChildren")).toHaveLength(0)
  })
})

describe("keyProp", () => {
  it("warns on key attributes on elements and components", () => {
    const source = `export function App() {
  return <div key="a"><span key={1} /><Card key="c" /></div>
}`
    const diagnostics = byCode(source, "keyProp")
    expect(diagnostics).toHaveLength(3)
    expect(diagnostics.every(diagnostic => diagnostic.severity === "warning")).toBe(true)
    expect(diagnostics[0]?.hint).toContain("getKey")
    expect(diagnostics[0]?.line).toBe(2)
  })

  it("does not warn without a key attribute", () => {
    expect(byCode(`export function App() { return <div id="x"/> }`, "keyProp")).toHaveLength(0)
  })
})

describe("paramsSnapshot", () => {
  it("warns on immediate field reads from router snapshot hooks", () => {
    const source = `import { useParams, useQuery, useLocation, useRoute } from "@kikojs/router"

export function Page() {
  const a = useParams().id
  const b = useQuery().tab
  const c = useLocation().pathname
  const d = useRoute().params.id
  return <div>{a}{b}{c}{d}</div>
}`
    const diagnostics = byCode(source, "paramsSnapshot")
    expect(diagnostics).toHaveLength(4)
    expect(diagnostics.every(diagnostic => diagnostic.severity === "warning")).toBe(true)
    expect(diagnostics.map(diagnostic => diagnostic.line)).toEqual([4, 5, 6, 7])
    expect(diagnostics[0]?.hint).toContain("computed(() => useParams().id)")
    expect(diagnostics[3]?.message).toContain("useRoute().params")
  })

  it("supports aliases, namespace imports and JSX reads", () => {
    const aliased = `import { useParams as params } from "@kikojs/router"
export function Page() { return <p>{params().id}</p> }`
    expect(byCode(aliased, "paramsSnapshot")).toHaveLength(1)

    const namespace = `import * as Router from "@kikojs/router"
export function Page() { return <p>{Router.useQuery().tab}</p> }`
    expect(byCode(namespace, "paramsSnapshot")).toHaveLength(1)
  })

  it("does not warn in computed/effect callbacks or when the snapshot is field-read later", () => {
    const source = `import { useParams } from "@kikojs/router"
import { computed, effect } from "@kikojs/signal"

export function Page() {
  const snapshot = useParams()
  const id = snapshot.id
  const reactiveId = computed(() => useParams().id)
  effect(() => { void useParams().id })
  const whole = useParams().get()
  return <div>{id}{reactiveId}{whole}</div>
}`
    expect(byCode(source, "paramsSnapshot")).toHaveLength(0)
  })
})

describe("signalSetUpdater", () => {
  it("warns when set() receives an arrow/function expression", () => {
    const source = `import { createSignal } from "@kikojs/dom"

export function App() {
  const count = createSignal(0)
  const onClick = () => {
    count.set(c => c + 1)
    count.set(function (c) { return c + 1 })
    count.set(count.get() + 1)
    const map = new Map<string, number>()
    map.set("k", 1)
    count.set(() => 1, true)
  }
  return <button onClick={onClick}>{count}</button>
}`
    const diagnostics = byCode(source, "signalSetUpdater")
    expect(diagnostics).toHaveLength(2)
    expect(diagnostics.every(diagnostic => diagnostic.severity === "warning")).toBe(true)
    expect(diagnostics.map(diagnostic => diagnostic.line)).toEqual([6, 7])
    expect(diagnostics[0]?.hint).toContain("sig.set(sig.get() + 1)")
    expect(diagnostics[0]?.hint).toContain("computed")
  })
})

describe("jsxConditional", () => {
  it("warns on static && and ternary expressions returning JSX", () => {
    const source = `export function App(props: { loading: boolean; user: { name: string } | null }) {
  return (
    <div>
      {props.loading && <p>loading</p>}
      {props.user ? <b>{props.user.name}</b> : <i>anon</i>}
      {1 === 1 && <span>comparison</span>}
      {true && <span>static</span>}
      {false ? <span>a</span> : <span>b</span>}
      {true ? <span>a</span> : null}
    </div>
  )
}`
    const diagnostics = byCode(source, "jsxConditional")
    expect(diagnostics).toHaveLength(3)
    expect(diagnostics.every(diagnostic => diagnostic.severity === "warning")).toBe(true)
    expect(diagnostics.map(diagnostic => diagnostic.line)).toEqual([4, 5, 6])
    expect(diagnostics[0]?.hint).toContain("<Show")
  })

  it("does not warn inside map callbacks, computed callbacks or control-flow children thunks", () => {
    const source = `import { Show, For } from "@kikojs/dom"
import { computed } from "@kikojs/signal"

export function App(props: { loading: boolean; items: { done: boolean }[] }) {
  return (
    <div>
      {props.items.map(item => item.done ? <li>done</li> : <li>todo</li>)}
      {computed(() => props.loading ? <b>loading</b> : <i>idle</i>)}
      <Show when={props.loading}>{() => <div>{props.loading && <span>inside</span>}</div>}</Show>
      <For each={props.items}>{item => <li>{item.done && <b>done</b>}</li>}</For>
    </div>
  )
}`
    expect(byCode(source, "jsxConditional")).toHaveLength(0)
  })

  it("still reports conditionals in static children of control-flow components", () => {
    const source = `import { Show } from "@kikojs/dom"
export function App(props: { loading: boolean }) {
  return <Show when={props.loading}>{props.loading && <span>static child</span>}</Show>
}`
    expect(byCode(source, "jsxConditional")).toHaveLength(1)
  })
})

describe("storeDirectAssign", () => {
  it("warns on assignments and updates through a recognised createStore variable", () => {
    const source = `import { createStore } from "@kikojs/signal"

export function App() {
  const store = createStore({ count: 0, user: { name: "a" }, list: [1, 2] })
  store.count = 1
  store.user.name = "b"
  store.list[0] += 1
  store.count++
  store.count.set(2)
  store.user.set({ name: "c" })
  const other = { count: 0 }
  other.count = 1
  return <div>{store.count}</div>
}`
    const diagnostics = byCode(source, "storeDirectAssign")
    expect(diagnostics).toHaveLength(4)
    expect(diagnostics.every(diagnostic => diagnostic.severity === "warning")).toBe(true)
    expect(diagnostics.map(diagnostic => diagnostic.line)).toEqual([5, 6, 7, 8])
    expect(diagnostics[0]?.message).toContain("store")
    expect(diagnostics[0]?.hint).toContain(".set(")
  })

  it("supports aliased and namespaced createStore and ignores unknown variables", () => {
    const aliased = `import { createStore as makeStore } from "@kikojs/signal"
const state = makeStore({ x: 0 })
state.x = 1`
    expect(byCode(aliased, "storeDirectAssign")).toHaveLength(1)

    const namespaced = `import * as signal from "@kikojs/signal"
const state = signal.createStore({ x: 0 })
state.x = 1`
    expect(byCode(namespaced, "storeDirectAssign")).toHaveLength(1)

    const unknown = `export function update(store: { x: number }) { store.x = 1 }`
    expect(byCode(unknown, "storeDirectAssign")).toHaveLength(0)
  })
})

describe("parse errors and locations", () => {
  it("returns a parseError diagnostic for invalid syntax", () => {
    const diagnostics = diagnose("export function App( {")
    expect(diagnostics.length).toBeGreaterThan(0)
    expect(diagnostics[0]?.code).toBe("parseError")
    expect(diagnostics[0]?.severity).toBe("error")
    expect(diagnostics[0]?.hint).toContain("语法错误")
  })

  it("computes 1-based line/column as UTF-16 offsets after non-ASCII text", () => {
    const source = `// 中文注释😀
import { useState } from "react"
export function App() { return <div>{useState(0)[0]}</div> }`
    const diagnostics = byCode(source, "useReactHook")
    const importDiagnostic = diagnostics.find(diagnostic => diagnostic.line === 2)
    expect(importDiagnostic?.column).toBe(10)
    expect(diagnostics.every(diagnostic => diagnostic.file === FILE)).toBe(true)
  })

  it("sorts diagnostics by line, column and code and keeps file labels intact", () => {
    const source = `export function App() {
  return <div key="a">{count.get()}</div>
}`
    const diagnostics = diagnose(source, "dir/App.tsx")
    expect(diagnostics.map(diagnostic => diagnostic.code)).toEqual(["keyProp", "signalGetInJsx"])
    expect(diagnostics.every(diagnostic => diagnostic.file === "dir/App.tsx")).toBe(true)
  })
})

describe("formatDiagnostics", () => {
  it("formats diagnostics with hint lines and returns empty for clean results", () => {
    const result = {
      diagnostics: [
        {
          code: "keyProp",
          severity: "warning" as const,
          file: "src/App.tsx",
          line: 2,
          column: 3,
          message: "message",
          hint: "use For getKey",
        },
      ],
      files: 1,
      errorCount: 0,
      warningCount: 1,
    }
    expect(formatDiagnostics(result)).toBe(
      "src/App.tsx:2:3 warning keyProp message\n  hint: use For getKey",
    )
    expect(formatDiagnostics({ ...result, diagnostics: [], warningCount: 0 })).toBe("")
  })
})
