/** @jsxImportSource @kikojs/dom */
import { computed } from "@kikojs/signal"
import { createRouter, Router, Outlet, useLoaderData, notFound } from "@kikojs/router"
import type { RouteRecord } from "@kikojs/router"

interface User {
  name: string
}

const routes: RouteRecord[] = [
  {
    path: "/users/:id",
    // loader 在导航提交前并行执行并阻塞本次导航；signal 随新导航 / dispose abort
    loader: async ({ params, signal }) => {
      const res = await fetch(`/api/users/${params.id}`, { signal })
      if (!res.ok) throw notFound({ id: params.id }) // 以 404 落定并渲染 catch-all
      return (await res.json()) as User
    },
    // head 父→子合并；函数形式在 loader 完成后执行，可读取本路由数据
    head: ({ data }) => ({ title: `${(data as User).name} - kiko` }),
    component: UserPage,
  },
  { path: "/users", component: () => <h1>Users</h1> },
  { path: "*", component: () => <h1>404</h1> },
]

function UserPage() {
  const user = useLoaderData<User>()
  const name = computed(() => user()?.name ?? "")
  // 参数 / query 变化时 loader 会重跑并更新快照，但组件函数不会重跑
  return <h1>用户 {name}</h1>
}

const router = createRouter({ mode: "memory", routes })
const app = (
  <Router router={router}>
    <Outlet />
  </Router>
)
