/** @jsxImportSource @kikojs/dom */
import type { RouteRecord } from "@kikojs/router"

// 同一层路由按「静态段 > 可选参数 > 必选参数 > 通配」排序，与声明顺序无关：
const routes: RouteRecord[] = [
  { path: "/:slug", component: () => <h1>动态页面</h1> },
  { path: "/about", component: () => <h1>关于</h1> }, // /about 优先于 /:slug
  { path: "/users/:id", component: () => <h1>用户</h1> },
  { path: "/users/new", component: () => <h1>新建用户</h1> }, // 静态段优先
  { path: "/u/:id?", component: () => <h1>可选参数</h1> }, // 匹配 /u、/u/ 与 /u/42
  { path: "*", component: () => <h1>404</h1> }, // 通配永远最后，作为兜底
]

void routes
