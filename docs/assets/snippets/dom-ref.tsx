/** @jsxImportSource @kikojs/dom */
const view = (
  <div
    ref={(el: HTMLElement) => {
      // 子节点已追加、文档尚未连接；需要已连接文档的初始化请用 onMount
      const observer = new ResizeObserver((entries) => console.log(entries))
      observer.observe(el)
      // 返回清理函数：卸载（Show 切换 / dispose / 结构替换）时自动调用
      return () => observer.disconnect()
    }}
  />
)

// 对象 ref：卸载时会把 current 清回 null（仅当它仍指向该元素）
const host = { current: null as HTMLDivElement | null }
const withObjectRef = <div ref={host} />
