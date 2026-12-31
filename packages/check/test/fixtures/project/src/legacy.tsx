import { useState } from "react"

export function Legacy() {
  const [count] = useState(0)
  return <div>{count}</div>
}
