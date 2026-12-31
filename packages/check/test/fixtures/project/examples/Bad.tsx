/** @jsxImportSource @kikojs/dom */
import { Show } from "@kikojs/dom"

export function Bad() {
  return (
    <Show when={() => true}>
      <p>bad</p>
    </Show>
  )
}
