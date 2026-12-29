/** @jsxImportSource @kikojs/dom */
import { Show, createSignal } from "@kikojs/dom"

const ready = createSignal(false)

const view = (
  // 静态 children 换出期间保留绑定与副作用，换回复用；
  // 函数 fallback 每次 when 通知重跑，并收到当前假值。
  <Show when={ready} fallback={(value) => <p>加载中…（{String(value)}）</p>}>
    <p>内容已就绪</p>
  </Show>
)

setTimeout(() => ready.set(true), 1000)
