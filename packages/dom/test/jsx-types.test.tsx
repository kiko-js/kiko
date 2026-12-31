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

  it("types class arrays/objects and completed form/input/select/textarea/option/button/img/global props", () => {
    const form = (
      <form
        action="/submit"
        method="post"
        encType="multipart/form-data"
        noValidate
        target="_blank"
        autoComplete="off"
        acceptCharset="utf-8"
      >
        <input
          name="email"
          type="email"
          accept="text/plain"
          src="avatar.png"
          alt="avatar"
          list="ids"
          step="0.1"
          min={0}
          max={10}
          pattern="[a-z]+"
          formAction="/x"
          formMethod="post"
          formNoValidate
          formTarget="_blank"
          required
          readOnly
          placeholder="email"
          class={["field", ["wide"], { active: true, hidden: false }]}
        />
        <textarea
          name="bio"
          value="hi"
          rows={4}
          cols={20}
          placeholder="bio"
          disabled
          readOnly
          required
          maxLength={100}
          wrap="soft"
          autoComplete="off"
        />
        <select name="role" value="admin" multiple required disabled size={3}>
          <option value="admin" selected label="Admin">
            Admin
          </option>
        </select>
        <button type="submit" formAction="/go" formMethod="post" formNoValidate formTarget="_blank">
          go
        </button>
        <img
          src="a.png"
          alt="a"
          srcSet="a.png 1x, b.png 2x"
          sizes="100vw"
          crossOrigin="anonymous"
          decoding="async"
          loading="lazy"
          referrerPolicy="no-referrer"
        />
        <div
          className={["card", { selected: true }]}
          inert
          slot="main"
          part="surface"
          accessKey="k"
          autoCapitalize="off"
          enterKeyHint="done"
          inputMode="text"
          translate="no"
          spellCheck={false}
          itemScope
          itemProp="thing"
        />
      </form>
    ) as HTMLFormElement
    expect(form.tagName).toBe("FORM")
    expect(form.querySelector("input")!.getAttribute("class")).toBe("field wide active")
    expect(form.querySelector("textarea")!.getAttribute("rows")).toBe("4")
    expect(form.querySelector("select")!.hasAttribute("multiple")).toBe(true)
    expect(form.querySelector("option")!.getAttribute("value")).toBe("admin")
    expect(form.querySelector("button")!.getAttribute("formaction")).toBe("/go")
    expect(form.querySelector("img")!.getAttribute("srcset")).toBe("a.png 1x, b.png 2x")
    expect(form.querySelector("div")!.hasAttribute("inert")).toBe(true)
  })

  it("accepts custom onMyEvent handlers (bivariant/Event-typed) while rejecting bad handlers and key", () => {
    let fired = 0
    const button = (
      <button
        onMyEvent={(e: CustomEvent) => {
          void e
          fired++
        }}
        onMyEventCapture={(e: Event) => {
          void e
        }}
      >
        go
      </button>
    ) as HTMLButtonElement
    button.dispatchEvent(new window.CustomEvent("MyEvent", { bubbles: true }))
    expect(fired).toBe(1)

    // @ts-expect-error custom event handlers must still be functions
    const badCustom: JSX.IntrinsicElements["div"] = { onMyEvent: 123 }
    void badCustom

    // @ts-expect-error arbitrary props are rejected (no broad string index signature)
    const bad = <div madeUpProp="x" />
    void bad
  })

  it("allows components to return iterable children (Set / generator)", () => {
    const SetComp: Component = () => new Set(["a", "b"])
    const GenComp: Component = () =>
      (function* () {
        yield "x"
        yield jsx("b", { children: "y" })
      })()
    const container = document.createElement("div")
    render(jsx("div", { children: jsx(SetComp, null) }), container)
    expect(container.textContent).toBe("ab")
    const container2 = document.createElement("div")
    render(jsx("div", { children: jsx(GenComp, null) }), container2)
    expect(container2.textContent).toBe("xy")
  })
})
