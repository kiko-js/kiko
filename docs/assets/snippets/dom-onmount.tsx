/** @jsxImportSource @kikojs/dom */
import { createSignal, onMount } from "@kikojs/dom"

function Panel() {
  const width = createSignal(0)
  const host = { current: null as HTMLDivElement | null }

  // onMount 在当前同步渲染/插入栈之后的微任务运行：此时元素已插入文档。
  // 返回的清理函数随组件 owner 释放；SSR 渲染窗口内 onMount 不执行。
  onMount(() => {
    const el = host.current
    if (!el) return
    const observer = new ResizeObserver((entries) => {
      width.set(Math.round(entries[0]?.contentRect.width ?? 0))
    })
    observer.observe(el)
    return () => observer.disconnect()
  })

  return (
    <div ref={host}>
      <span>{width}</span>px
    </div>
  )
}
