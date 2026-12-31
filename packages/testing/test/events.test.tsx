/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, afterAll } from "bun:test"
import { createSignal } from "@kikojs/dom"
import { cleanupTestDOM, fireEvent, installTestDOM, mount, tick } from "../src/index"

installTestDOM()

afterAll(() => {
  cleanupTestDOM()
})

describe("fireEvent", () => {
  it("dispatches MouseEvent for click with sensible defaults and bubbles", () => {
    const handle = mount(
      <div>
        <button>go</button>
      </div>,
    )
    const button = handle.query("button")!
    let bubbleSeen = false
    handle.container.addEventListener("click", () => {
      bubbleSeen = true
    })
    let received: Event | undefined
    button.addEventListener("click", event => {
      received = event
    })
    const event = fireEvent(button, "click")
    expect(received).toBe(event)
    expect(bubbleSeen).toBe(true)
    expect(event).toBeInstanceOf(MouseEvent)
    expect(event.type).toBe("click")
    expect(event.bubbles).toBe(true)
    expect(event.cancelable).toBe(true)
    expect((event as MouseEvent).button).toBe(0)
    handle.dispose()
  })

  it("dispatches KeyboardEvent, InputEvent, FocusEvent and CustomEvent by type", () => {
    const handle = mount(
      <form>
        <input />
        <button>ok</button>
      </form>,
    )
    const input = handle.query("input")!
    const button = handle.query("button")!

    const key = fireEvent(button, "keydown", { key: "Enter", code: "Enter" })
    expect(key).toBeInstanceOf(KeyboardEvent)
    expect((key as KeyboardEvent).key).toBe("Enter")
    expect((key as KeyboardEvent).code).toBe("Enter")
    expect(key.bubbles).toBe(true)
    expect(key.cancelable).toBe(true)

    const inputEvent = fireEvent(input, "input", { data: "a", inputType: "insertText" })
    expect(inputEvent).toBeInstanceOf(InputEvent)
    expect((inputEvent as InputEvent).data).toBe("a")
    expect(inputEvent.bubbles).toBe(true)
    expect(inputEvent.cancelable).toBe(false)

    let focused = false
    button.addEventListener("focus", () => {
      focused = true
    })
    const focus = fireEvent(button, "focus")
    expect(focus).toBeInstanceOf(FocusEvent)
    expect(focus.bubbles).toBe(false)
    expect(focused).toBe(true)

    const custom = fireEvent(button, "app:ready", { detail: { id: 7 } })
    expect(custom).toBeInstanceOf(CustomEvent)
    expect((custom as CustomEvent<{ id: number }>).detail).toEqual({ id: 7 })
    expect(custom.bubbles).toBe(true)
    expect(custom.cancelable).toBe(true)
    handle.dispose()
  })

  it("honours init overrides and supports preventDefault", () => {
    const handle = mount(
      <div>
        <button>go</button>
      </div>,
    )
    const button = handle.query("button")!
    const nonBubbling = fireEvent(button, "click", { bubbles: false, cancelable: false })
    expect(nonBubbling.bubbles).toBe(false)
    expect(nonBubbling.cancelable).toBe(false)
    let prevented: boolean | undefined
    button.addEventListener("click", event => {
      event.preventDefault()
      prevented = event.defaultPrevented
    })
    const cancelable = fireEvent(button, "click")
    expect(prevented).toBe(true)
    expect(cancelable.defaultPrevented).toBe(true)
    handle.dispose()
  })

  it("wires handlers and updates DOM from a typed event", async () => {
    const handle = mount(() => {
      const text = createSignal("")
      return (
        <div>
          <input onInput={event => text.set((event.target as HTMLInputElement).value)} />
          <span>{text}</span>
        </div>
      )
    })
    const input = handle.query("input") as HTMLInputElement
    input.value = "kiko"
    fireEvent(input, "input", { data: "kiko", inputType: "insertText" })
    await tick()
    expect(handle.query("span")?.textContent).toBe("kiko")
    handle.dispose()
  })
})
