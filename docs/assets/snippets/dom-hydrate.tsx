/** @jsxImportSource @kikojs/dom */
import { hydrate, Show } from "@kikojs/dom"
import { computed, createSignal } from "@kikojs/signal"
// 服务端已用 renderToFragment 产出 HTML 并内联到页面；
// 客户端用同一组件树水合：采纳现有 DOM，挂上事件与信号绑定，不重建。
// @kikojs/signal 的 createSignal 与 @kikojs/dom 一样参与 SSR 捕获/恢复。
const count = createSignal(1)
// Show 的 when 需为信号（或 computed 派生），否则为一次性快照，更新不会响应
const visible = computed(() => count.get() > 0)

const dispose = hydrate(
  // root 可以是节点或 thunk；这里用 thunk 延迟到水合上下文建立后执行
  () => (
    <main>
      <p>{count}</p>
      <Show when={visible}>visible</Show>
    </main>
  ),
  document.getElementById("app")!,
)

// 水合后信号照常驱动更新；dispose() 卸载并清理
count.set(2)
