/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll } from "bun:test"
import { jsx, Fragment, type AsyncComponent, type Component, type JSX } from "../src/jsx-runtime"
import { realizeLazy as realize } from "../src/lazy-node"
import { createSignal } from "../src/signal"
import { Show, For } from "../src/flow"
import { render } from "../src/render"
import type { MaybeSignal } from "../src/jsx-types"
import type { MaybeSignal as MaybeSignalFromIndex, Renderable, ReactiveAccessor } from "../src"

beforeAll(async () => {
  await import("./setup")
})

// This file is a compile-time contract as much as a runtime one: the JSX below
// must type-check against `JSX.IntrinsicElements` and the generic `Component`,
// and the `@ts-expect-error` cases must stay errors (if the type surface
// regresses to `any`, the directive itself fails the build).
describe("JSX types", () => {
  it("types an intrinsic element with attrs, children, ref, and events", () => {
    const ref: { current: HTMLInputElement | null } = { current: null }
    const el = (
      <input
        ref={ref}
        type="text"
        placeholder="Name"
        disabled={false}
        onClick={(_e: MouseEvent) => {}}
      >
        hi
      </input>
    ) as HTMLInputElement
    expect(el.tagName).toBe("INPUT")
    expect(ref.current).toBe(el)
  })

  it("rejects a wrongly typed event handler at the call site", () => {
    // @ts-expect-error onClick must be a MouseEvent handler, not a number
    const bad: NonNullable<JSX.IntrinsicElements["div"]["onClick"]> = 123
    void bad
  })

  it("rejects a component called with missing required props", () => {
    type Needs = { name: string }
    // @ts-expect-error missing `name`
    const bad: Parameters<Component<Needs>>[0] = {}
    void bad
  })

  it("rejects a class component (kiko only has function components)", () => {
    class Legacy {
      render(): Node {
        return document.createTextNode("x")
      }
    }
    // @ts-expect-error class components are not valid JSX element types
    const bad = <Legacy />
    void bad
  })

  it("rejects an invalid `when`/`children` mismatch on Show", () => {
    const user = createSignal<{ name: string } | null>(null)
    // @ts-expect-error `u` is inferred as { name: string }, so `.nope` does not exist
    const bad = Show({ when: user, children: (u: { name: string }) => u.nope })
    void bad
  })

  it("types an SVG element with svg-specific props", () => {
    const svg = (
      <svg viewBox="0 0 10 10" width={10}>
        <circle cx={5} cy={5} r={4} fill="red" />
      </svg>
    ) as SVGSVGElement
    expect(svg.namespaceURI).toBe("http://www.w3.org/2000/svg")
  })

  it("types a generic function component", () => {
    type GreetProps = { name: string }
    const Greet: Component<GreetProps> = props => jsx("span", { children: `Hi ${props.name}` })

    const el = realize(jsx(Greet, { name: "World" })) as HTMLElement
    expect(el.textContent).toBe("Hi World")
  })

  it("types a Fragment with children", () => {
    const frag = Fragment({
      children: [jsx("span", { children: "A" }), jsx("span", { children: "B" })],
    })
    expect(frag.childNodes.length).toBe(2)
  })

  it("accepts a signal child", () => {
    const count = createSignal(0)
    const el = jsx("span", { children: count }) as HTMLElement
    expect(el.textContent).toBe("0")
  })

  it("infers Show children param from a signal `when` (no annotation needed)", () => {
    interface SessionUser {
      name: string
    }
    const user = createSignal<SessionUser | null>({ name: "Ada" })
    // `u` must infer as SessionUser: an implicit-any here fails typecheck (TS7006).
    const frag = Show({ when: user, children: u => jsx("span", { children: u.name }) })
    expect(frag.textContent).toBe("Ada")
  })

  it("infers the keyed For item accessor type from `each`", () => {
    const rows = createSignal<{ id: number; label: string }[]>([])
    const frag = For({
      each: rows,
      getKey: row => row.id,
      children: row => jsx("span", { children: row().label }),
    })
    expect(frag.childNodes.length).toBe(1)
  })

  it("rejects `key` on intrinsic elements (no reconciliation)", () => {
    // @ts-expect-error key is not a kiko prop
    const bad = <div key="k" />
    void bad
  })

  it("types JSX.Element as Renderable and allows components to return any renderable", () => {
    const Text: Component = () => "text"
    const Num: Component = () => 42
    const Nothing: Component = () => null
    const Sig: Component = () => createSignal(0)
    const Arr: Component = () => [jsx("span", { children: "a" }), "b"]
    const LazyChild: Component = () => jsx(Text, null)

    const el: JSX.Element = <Text />
    const shapes: JSX.Element[] = ["text", 42, null, createSignal(0), [el], <div />]
    expect(shapes.length).toBe(6)

    const container = document.createElement("div")
    render(
      jsx("div", {
        children: [
          jsx(Text, null),
          jsx(Num, null),
          jsx(Nothing, null),
          jsx(Sig, null),
          jsx(Arr, null),
          jsx(LazyChild, null),
        ],
      }),
      container,
    )
    expect(container.textContent).toBe("text420abtext")
  })

  it("exports Renderable / MaybeSignal / ReactiveAccessor types from the package index", () => {
    const sig: MaybeSignal<string> = createSignal("x")
    const fromIndex: MaybeSignalFromIndex<number> = createSignal(1)
    const renderable: Renderable = "text"
    const accessor: ReactiveAccessor<number> | null = null
    void [sig, fromIndex, renderable, accessor]
  })

  it("allows async components to resolve to any renderable", () => {
    const Loaded: AsyncComponent = async () => "loaded"
    const el: JSX.Element = <Loaded />
    expect(el).toBeDefined()
  })
})
