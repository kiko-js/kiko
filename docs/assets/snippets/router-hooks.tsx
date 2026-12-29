/** @jsxImportSource @kikojs/dom */
import { computed } from "@kikojs/signal"
import { Show } from "@kikojs/dom"
import { useParams, useQuery, useLocation, useIsActive } from "@kikojs/router"

// 同一路由身份下组件函数只执行一次：query/hash/params 变化不会重跑组件。
// 需要响应式消费时把 hook 放进 computed / effect / signal 绑定。
function UserPage() {
  // 注意：useParams().id 这类字段读取是时点快照，必须放进 computed 才持续响应
  const id = computed(() => useParams().id) // /users/1 -> /users/2 自动更新
  const tab = computed(() => useQuery().tab) // ?tab=posts -> ?tab=replies 自动更新
  const path = computed(() => useLocation().path)
  // 快照本身也可直接作为 Show / For / JSX 绑定的响应式源
  const active = useIsActive("/users")

  return (
    <div>
      <h1>用户 {id}</h1>
      <p>tab: {tab}</p>
      <p>当前路径: {path}</p>
      <Show when={active}>
        <p>在用户区</p>
      </Show>
    </div>
  )
}
