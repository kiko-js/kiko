/** @jsxImportSource @kikojs/dom */
import { For, createSignal } from "@kikojs/dom"
import { computed } from "@kikojs/signal"

interface Todo {
  id: number
  text: string
  done: boolean
}

const todos = createSignal<Todo[]>([
  { id: 1, text: "学习 signal", done: false },
  { id: 2, text: "写 kiko 组件", done: false },
])

// 非 keyed：item 是值，index 是响应式访问器（重排时也会更新）
const list = (
  <ul>
    <For each={todos}>
      {(todo, index) => (
        <li>
          {index()}. {todo.text}
        </li>
      )}
    </For>
  </ul>
)

// keyed：item / index 都是响应式访问器，可直接绑定；
// 对象字段用 computed(() => item().field) 保持响应式。重复 key 会抛 TypeError。
const keyed = (
  <ul>
    <For each={todos} getKey={todo => todo.id}>
      {(item, index) => {
        const label = computed(() => `${index() + 1}. ${item().text}`)
        return <li class={computed(() => (item().done ? "done" : ""))}>{label}</li>
      }}
    </For>
  </ul>
)
