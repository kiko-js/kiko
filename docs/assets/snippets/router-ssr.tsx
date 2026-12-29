/** @jsxImportSource @kikojs/dom */
import { hydrate } from "@kikojs/dom"
import { renderToFragment } from "@kikojs/dom/server"
import {
  createRouter,
  createMemoryHistory,
  Router,
  Outlet,
  renderHead,
  renderRouterDataScript,
} from "@kikojs/router"
import { withSSRRouter } from "@kikojs/router/server"

const routes = [{ path: "/", component: () => <h1>Home</h1> }]

async function render(requestUrl: string) {
  // 服务端必须用 memory history；path / hash history 会读取 window
  const router = createRouter({ history: createMemoryHistory(requestUrl), routes })
  // 渲染前等待初始守卫 / 重定向 / loader 落定
  const ready = await router.ready
  const html = await withSSRRouter(router, () => renderToFragment(() => <Outlet />))
  return {
    html,
    head: renderHead(router), // 注入页面 <head>
    dataScript: renderRouterDataScript(router), // 注入 #kiko-router-data
    status: ready.status, // 200 / 404 等，服务端据此设置响应状态
  }
}

function hydrateClient() {
  // 客户端按真实 URL 重建 router；自动扫描 #kiko-router-data 采用 loader / head / status
  // 路径与匹配链一致时跳过重复 loader，也可显式传 hydrationData
  const router = createRouter({ mode: "path", routes })
  return hydrate(
    () => (
      <Router router={router}>
        <Outlet />
      </Router>
    ),
    document.getElementById("app")!,
  )
}
