import { computed } from "@kikojs/signal"
import { useParams } from "@kikojs/router"

export function Page() {
  const id = computed(() => useParams().id)
  return <p>{id}</p>
}
