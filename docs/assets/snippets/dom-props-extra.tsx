/** @jsxImportSource @kikojs/dom */
import { createSignal } from "@kikojs/dom"

const active = createSignal(true)

// class：字符串 / 数字 / 嵌套数组 / truthy-key 对象，客户端与 SSR 归一化一致
export const card = (
  <div class={["card", { active: true, off: false }, ["nested", 1]]}>
    {/* Set / Generator 等可迭代对象按数组一样展开 */}
    {new Set(["a", "b"])}
    {/* innerHTML 接管内容槽并忽略 children；内容不转义（XSS 责任在调用方） */}
    <section innerHTML={"<strong>raw</strong>"}>ignored</section>
    {/* 自定义事件保留大小写、走直连监听 */}
    <button onMyEvent={event => console.log(event.type)}>emit</button>
  </div>
)

// 自定义事件可用 CustomEvent 触发；class 绑定随信号更新
export const classes = <div class={active}>on</div>
