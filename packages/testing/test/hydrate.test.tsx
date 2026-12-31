/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, afterAll } from "bun:test"
import { createSignal } from "@kikojs/dom"
import {
  HydrateStrictError,
  cleanupTestDOM,
  fireEvent,
  hydrateStrict,
  installTestDOM,
  renderHTML,
  tick,
} from "../src/index"

installTestDOM()
import type { HydrateStrictMismatch } from "../src/index"

afterAll(() => {
  cleanupTestDOM()
})

describe("hydrateStrict — success", () => {
  it("hydrates SSR output, restores state and attaches event listeners", async () => {
    const Counter = () => {
      const count = createSignal(5)
      return <button onClick={() => count.set(count.get() + 1)}>count: {count}</button>
    }
    const page = await renderHTML(() => <Counter />)
    const result = await hydrateStrict(page, () => <Counter />, {
      stateScript: page.stateScript,
    })
    expect(result.mismatches).toEqual([])
    expect(result.text).toBe("count: 5")
    const button = result.query("button")!
    expect(button).toBeTruthy()
    fireEvent(button, "click")
    await tick()
    expect(result.text).toBe("count: 6")
    result.dispose()
    expect(result.html).toBe("")
    expect(result.container.parentNode).toBeNull()
  })

  it("accepts state / a state script inline in html", async () => {
    const Server = () => {
      const count = createSignal(7)
      return <span>{count}</span>
    }
    const Client = () => {
      const count = createSignal(0)
      return <span>{count}</span>
    }
    const page = await renderHTML(() => <Server />)

    const viaState = await hydrateStrict(page.html, () => <Client />, { state: page.stateScript })
    expect(viaState.mismatches).toEqual([])
    expect(viaState.text).toBe("7")
    viaState.dispose()

    const viaInline = await hydrateStrict(page.html + page.stateScript, () => <Client />)
    expect(viaInline.mismatches).toEqual([])
    expect(viaInline.text).toBe("7")
    viaInline.dispose()
  })

  it("hydrates into a provided container and keeps it in the document after dispose", async () => {
    const container = document.createElement("div")
    container.id = "hydrate-container"
    document.body.appendChild(container)
    const page = await renderHTML(() => <div>hi</div>)
    const result = await hydrateStrict(page.html, () => <div>hi</div>, { container })
    expect(result.container).toBe(container)
    expect(result.mismatches).toEqual([])
    expect(result.query("div")?.textContent).toBe("hi")
    result.dispose()
    expect(container.innerHTML).toBe("")
    expect(container.isConnected).toBe(true)
    container.remove()
  })

  it("does not treat a marker-free page as a mismatch", async () => {
    const page = await renderHTML(() => (
      <main>
        <h1>Static</h1>
        <p>body</p>
      </main>
    ))
    const result = await hydrateStrict(page.html, () => (
      <main>
        <h1>Static</h1>
        <p>body</p>
      </main>
    ))
    expect(result.mismatches).toEqual([])
    expect(result.query("h1")?.textContent).toBe("Static")
    result.dispose()
  })
})

describe("hydrateStrict — DOM mismatches", () => {
  it("throws on a tag mismatch with a structured list", async () => {
    const page = await renderHTML(() => (
      <article>
        <h1>Title</h1>
      </article>
    ))
    const error = await hydrateStrict(page.html, () => (
      <section>
        <h1>Title</h1>
      </section>
    )).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(HydrateStrictError)
    const hydrateError = error as HydrateStrictError
    expect(hydrateError.mismatches.length).toBeGreaterThan(0)
    const first = hydrateError.mismatches[0]!
    expect(first.kind).toBe("tag")
    expect(first.source).toBe("dom")
    expect(first.expected).toBe("<section>")
    expect(first.found).toContain("ARTICLE")
    expect(first.raw).toBeDefined()
    expect(first.strict).toBe(true)
    expect(hydrateError.message).toContain("tag mismatch")
    expect(hydrateError.html).toContain("<article>")
  })

  it("throws on a text mismatch and reports expected/found", async () => {
    const page = await renderHTML(() => <p>server text</p>)
    const seen: HydrateStrictMismatch[] = []
    const error = await hydrateStrict(page.html, () => <p>client text</p>, {
      onMismatch: mismatch => seen.push(mismatch),
    }).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(HydrateStrictError)
    const hydrateError = error as HydrateStrictError
    expect(seen).toHaveLength(1)
    expect(seen[0]?.kind).toBe("text")
    const first = hydrateError.mismatches[0]!
    expect(first.kind).toBe("text")
    expect(first.expected).toBe("client text")
    expect(first.found).toBe("server text")
    expect(first.path).toBe("p")
    expect(hydrateError.mismatches.filter(m => m.kind === "text")).toHaveLength(1)
  })

  it("throws on unmatched extra nodes", async () => {
    const page = await renderHTML(() => (
      <div>
        <span>a</span>
        <span>extra</span>
      </div>
    ))
    const error = await hydrateStrict(page.html, () => (
      <div>
        <span>a</span>
      </div>
    )).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(HydrateStrictError)
    expect((error as HydrateStrictError).mismatches.some(m => m.kind === "extra")).toBe(true)
  })
})

describe("hydrateStrict — signal state mismatches", () => {
  it("throws on signal count mismatch reported by stopSignalRestore", async () => {
    const Server = () => {
      const first = createSignal(1)
      createSignal(2) // extra server signal, not rendered
      return <p>{first}</p>
    }
    const Client = () => {
      const first = createSignal(1)
      return <p>{first}</p>
    }
    const page = await renderHTML(() => <Server />)
    const error = await hydrateStrict(page, () => <Client />, {
      stateScript: page.stateScript,
    }).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(HydrateStrictError)
    const signalMismatch = (error as HydrateStrictError).mismatches.find(
      m => m.kind === "signal-count",
    )
    expect(signalMismatch).toBeDefined()
    expect(signalMismatch?.source).toBe("console")
    expect(signalMismatch?.message).toContain("server serialized 2 signals")
  })

  it("throws on signal count mismatch when the client creates extra signals", async () => {
    const Server = () => {
      const first = createSignal(1)
      return <p>{first}</p>
    }
    const Client = () => {
      const first = createSignal(1)
      createSignal(2) // extra client signal
      return <p>{first}</p>
    }
    const page = await renderHTML(() => <Server />)
    const error = await hydrateStrict(page, () => <Client />, {
      stateScript: page.stateScript,
    }).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(HydrateStrictError)
    const signalMismatch = (error as HydrateStrictError).mismatches.find(
      m => m.kind === "signal-count",
    )
    expect(signalMismatch).toBeDefined()
    expect(signalMismatch?.message).toContain("client created 2")
  })

  it("throws on signal type/order mismatch", async () => {
    const Server = () => {
      const value = createSignal<unknown>([1, 2])
      void value
      return <p>ok</p>
    }
    const Client = () => {
      const value = createSignal<unknown>({ a: 1 })
      void value
      return <p>ok</p>
    }
    const page = await renderHTML(() => <Server />)
    const error = await hydrateStrict(page, () => <Client />, {
      stateScript: page.stateScript,
    }).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(HydrateStrictError)
    const signalMismatch = (error as HydrateStrictError).mismatches.find(
      m => m.kind === "signal-type",
    )
    expect(signalMismatch).toBeDefined()
    expect(signalMismatch?.message).toContain("signal state type mismatch")
  })
})

describe("hydrateStrict — diagnostics plumbing", () => {
  it("captures [kiko hydrate] errors reported through reportError", async () => {
    const page = await renderHTML(() => <p>ok</p>)
    const error = await hydrateStrict(page.html, () => {
      globalThis.reportError(new Error("[kiko hydrate] synthetic reportError mismatch"))
      return <p>ok</p>
    }).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(HydrateStrictError)
    const reported = (error as HydrateStrictError).mismatches.find(m => m.source === "reportError")
    expect(reported).toBeDefined()
    expect(reported?.message).toContain("synthetic reportError mismatch")
  })

  it("forwards unrelated console.error calls and does not count them", async () => {
    const page = await renderHTML(() => <p>ok</p>)
    const forwarded: string[] = []
    const original = console.error
    console.error = (...args: unknown[]) => {
      forwarded.push(args.map(String).join(" "))
    }
    try {
      const result = await hydrateStrict(page.html, () => {
        console.error("app message", { code: 1 })
        return <p>ok</p>
      })
      expect(result.mismatches).toEqual([])
      expect(forwarded).toHaveLength(1)
      expect(forwarded[0]).toContain("app message")
      result.dispose()
    } finally {
      console.error = original
    }
  })
})

describe("hydrateStrict — collect-only mode", () => {
  it("returns structured mismatches instead of throwing when throwOnMismatch is false", async () => {
    const page = await renderHTML(() => <p>server text</p>)
    const result = await hydrateStrict(page.html, () => <p>client text</p>, {
      strict: false,
      throwOnMismatch: false,
    })
    try {
      expect(result.mismatches.length).toBeGreaterThan(0)
      const textMismatches = result.mismatches.filter(m => m.kind === "text")
      expect(textMismatches).toHaveLength(1)
      expect(textMismatches[0]?.source).toBe("dom")
      expect(result.text).toBe("client text")
    } finally {
      result.dispose()
    }
  })
})
