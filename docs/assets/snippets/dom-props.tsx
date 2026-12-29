/** @jsxImportSource @kikojs/dom */
import { createSignal } from "@kikojs/dom"

const theme = createSignal("dark")

const view = (
  <div
    class="card" // 静态 class
    // 对象 style：camelCase 与 --custom-properties 都会转换成 CSS 属性名
    style={{ color: "#4cc38a", fontSize: "14px", "--brand": "#4cc38a" }}
    data-theme="dark" // 任意属性
    dataset={{ userId: "42" }} // → data-user-id="42"；signal 更新时消失的键会被移除
    onClick={(e) => console.log(e.currentTarget)} // 委托 handler：currentTarget 是持有该 handler 的元素
  >
    {"字符串子节点"}
    {42}
    {theme} // signal 子节点 → 文本细粒度更新
  </div>
)
