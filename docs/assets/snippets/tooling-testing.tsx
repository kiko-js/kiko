/** @jsxImportSource @kikojs/dom */
import { createSignal } from "@kikojs/dom"
import {
  cleanupTestDOM,
  fireEvent,
  hydrateStrict,
  mount,
  renderHTML,
  tick,
} from "@kikojs/testing"

function Counter() {
  const count = createSignal(0)
  return <button onClick={() => count.set(count.get() + 1)}>count: {count}</button>
}

/** 客户端挂载：导入即安装 happy-dom，无需手写 setup。 */
export async function mountCounter(): Promise<void> {
  const handle = mount(() => <Counter />)
  fireEvent(handle.query("button")!, "click")
  await tick()
  handle.dispose()
  cleanupTestDOM()
}

/** SSR + 严格水合：默认保留 marker，可回灌 hydrateStrict；失配抛 HydrateStrictError。 */
export async function hydrateCounter(): Promise<void> {
  const page = await renderHTML(() => <Counter />)
  const result = await hydrateStrict(page, () => <Counter />, {
    stateScript: page.stateScript,
  })
  fireEvent(result.query("button")!, "click")
  await tick()
  result.dispose()
}
