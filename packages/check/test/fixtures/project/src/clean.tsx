/** @jsxImportSource @kikojs/dom */
import { createSignal } from "@kikojs/dom"
import { computed } from "@kikojs/signal"

export function Clean() {
  const count = createSignal(1)
  const doubled = computed(() => count.get() * 2)
  return <p>{doubled}</p>
}
