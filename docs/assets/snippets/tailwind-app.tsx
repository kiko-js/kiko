/** @jsxImportSource @kikojs/dom */
import { For, Show, createSignal } from "@kikojs/dom"
import { computed } from "@kikojs/signal"

type Filter = "all" | "active" | "done"

interface Todo {
  id: number
  text: string
  done: boolean
}

const filters: Filter[] = ["all", "active", "done"]

const filterLabels: Record<Filter, string> = {
  all: "全部",
  active: "进行中",
  done: "已完成",
}

const todos = createSignal<Todo[]>([
  { id: 1, text: "安装 @kikojs/dom", done: true },
  { id: 2, text: "用 Tailwind 写样式", done: false },
])

const filter = createSignal<Filter>("all")

// 列表与空态都由 computed 派生，再交给 For / Show 消费。
const visible = computed(() => {
  const current = filter.get()
  if (current === "all") return todos.get()
  return todos.get().filter(todo => (current === "done" ? todo.done : !todo.done))
})

function FilterButton(props: { value: Filter; label: string }) {
  // 选中态是 signal 驱动的 computed 类名：只更新 class 属性，组件体不会重跑。
  // 类名都写成完整字符串（不要拼接 `bg-${...}`），Tailwind 才扫描得到。
  const cls = computed(() =>
    filter.get() === props.value
      ? "rounded-md bg-blue-600 px-3 py-1 text-sm font-medium text-white"
      : "rounded-md px-3 py-1 text-sm text-slate-600 hover:bg-slate-100",
  )

  return (
    <button type="button" class={cls} onClick={() => filter.set(props.value)}>
      {props.label}
    </button>
  )
}

export function TodoApp() {
  const activeCount = computed(() => visible.get().length)

  return (
    // className 与 class 等价，都会映射到 DOM 的 class 属性
    <div className="mx-auto max-w-md space-y-4 p-6">
      <div class="flex gap-2">
        <For each={filters}>
          {value => <FilterButton value={value} label={filterLabels[value]} />}
        </For>
      </div>

      <ul class="divide-y divide-slate-200 rounded-lg border border-slate-200">
        <For each={visible} getKey={todo => todo.id}>
          {(item, index) => {
            // keyed For 的 item 是响应式访问器，computed 读取字段保持细粒度更新
            const rowClass = computed(() =>
              item().done
                ? "flex items-center gap-3 px-4 py-2 text-slate-400 line-through"
                : "flex items-center gap-3 px-4 py-2 text-slate-700",
            )
            return (
              <li class={rowClass}>
                <span class="w-5 text-xs tabular-nums text-slate-400">{index}</span>
                <span>{item().text}</span>
              </li>
            )
          }}
        </For>
      </ul>

      <Show
        when={computed(() => activeCount.get() === 0)}
        fallback={<p class="text-sm text-slate-500">共 {activeCount} 项</p>}
      >
        <p class="text-sm text-slate-500">没有符合条件的条目</p>
      </Show>
    </div>
  )
}
