/** @jsxImportSource @kikojs/dom */
import { Show, createSignal, render } from "@kikojs/dom"
import { createResource, effect, onCleanup } from "@kikojs/signal"

const visible = createSignal(true)

function Panel() {
  const count = createSignal(0)

  // 组件体里直接创建：随组件卸载 / 分支换出 / 路由切换自动释放
  effect(() => {
    console.log("count", count.get())
  })
  onCleanup(() => console.log("panel removed"))
  createResource(async () => "data")

  return <button onClick={() => count.set(count.get() + 1)}>{count}</button>
}

const dispose = render(
  <Show when={visible} fallback={<p>已隐藏</p>}>
    {() => <Panel />}
  </Show>,
  document.getElementById("app")!,
)

// 函数 children 的分支换出会完整清理：effect / resource / onCleanup 一起释放。
// （静态 children 按 Show 契约保留绑定，换回时复用，Show 自身 dispose 时释放。）
visible.set(false)
dispose()
