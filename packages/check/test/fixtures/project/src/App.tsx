/** @jsxImportSource @kikojs/dom */
import { createSignal } from "@kikojs/dom"

export function App() {
  const count = createSignal(0)
  return <div key="app">{count.get()}</div>
}
