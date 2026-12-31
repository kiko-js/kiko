/** @jsxImportSource @kikojs/dom */
import type { KikoDocumentContext } from "@kikojs/app"
import { For } from "@kikojs/dom"
import { Outlet, Router } from "@kikojs/router"
import type { RouteRecord, RouterInstance } from "@kikojs/router"

function Home() {
  return (
    <main>
      <h1>kiko custom doc home</h1>
      <ul>
        <For each={["one", "two"]}>{item => <li>{item}</li>}</For>
      </ul>
    </main>
  )
}

function Extra() {
  return (
    <main>
      <h1>kiko custom doc extra</h1>
    </main>
  )
}

export const routes: RouteRecord[] = [
  { path: "/", component: Home },
  { path: "/extra", component: Extra },
  {
    path: "*",
    component: () => (
      <main>
        <h1>custom 404</h1>
      </main>
    ),
  },
]

export function render(router: RouterInstance) {
  return (
    <Router router={router}>
      <Outlet />
    </Router>
  )
}

export function getStaticPaths(): string[] {
  return ["/extra"]
}

export function document(ctx: KikoDocumentContext): string {
  const entry = typeof ctx.clientEntry === "string" ? ctx.clientEntry : ""
  const script = entry === "" ? "" : `<script type="module" src="${entry}"></script>`
  return `<!doctype html>
<html lang="en" data-doc="custom">
  <head>
    <meta charset="utf-8" />
    <title>${ctx.title}</title>
    ${ctx.head}
  </head>
  <body>
    <div id="root">${ctx.html}</div>
    ${ctx.stateScript}
    ${ctx.routerScript}
    ${script}
  </body>
</html>`
}
