/** @jsxImportSource @kikojs/dom */
import { createSignal } from "@kikojs/dom"
export function Counter() {
  const count = createSignal(0)
  return <button onClick={() => count.set(count.get() + 1)}>{count}</button>
}
