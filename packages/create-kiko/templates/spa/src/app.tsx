/** @jsxImportSource @kikojs/dom */
import type { KikoDocumentContext } from "@kikojs/app"
import { For } from "@kikojs/dom"
import { Link, Outlet, Router } from "@kikojs/router"
import type { RouteRecord, RouterInstance } from "@kikojs/router"
import { computed, createSignal } from "@kikojs/signal"
import css from "./style.css" with { type: "text" }

export const title = "kiko todo"

function Home() {
  const count = createSignal(0)
  const draft = createSignal("")
  const todos = createSignal<string[]>(["Say hello to signals", "Edit src/app.tsx"])

  const addTodo = (): void => {
    const title = draft.get().trim()
    if (title === "") return
    todos.set([...todos.get(), title])
    draft.set("")
  }

  return (
    <section class="card">
      <h1>kiko todo</h1>
      <p>
        A single-page starter with client-side signals. Click count = <strong>{count}</strong>.
      </p>
      <p>
        <button onClick={() => count.set(count.get() + 1)}>+1</button>{" "}
        <button class="secondary" onClick={() => count.set(0)}>
          Reset
        </button>
      </p>
      <form
        class="row"
        onSubmit={event => {
          event.preventDefault()
          addTodo()
        }}
      >
        {/* function children are rejected on plain elements; bind the signal directly */}
        <input
          placeholder="New todo"
          value={draft}
          onInput={event => draft.set((event.target as HTMLInputElement).value)}
        />
        <button type="submit">Add</button>
      </form>
      <ul class="todos">
        <For each={todos} getKey={todo => todo}>
          {todo => (
            <li>
              <span>{todo}</span>
              <button
                class="secondary"
                onClick={() => todos.set(todos.get().filter(item => item !== todo()))}
              >
                Remove
              </button>
            </li>
          )}
        </For>
      </ul>
      <p class="muted">{computed(() => (todos.get().length === 0 ? "All done." : ""))}</p>
      <p>
        <Link to="/about">About this template</Link>
      </p>
    </section>
  )
}

function About() {
  return (
    <section class="card">
      <h2>About</h2>
      <p>
        This template is client-state only: no loaders or actions. Routes still render on the server
        once and hydrate on the client.
      </p>
      <p>
        <Link to="/">Back home</Link>
      </p>
    </section>
  )
}

function NotFound() {
  return (
    <section class="card">
      <h2>404</h2>
      <p>That page does not exist.</p>
      <p>
        <Link to="/">Back home</Link>
      </p>
    </section>
  )
}

function Layout() {
  return (
    <div class="shell">
      <header class="nav">
        <strong>kiko todo</strong>
        <nav>
          <Link to="/" exact>
            Home
          </Link>
          <Link to="/about">About</Link>
        </nav>
      </header>
      <main>
        <Outlet />
      </main>
      <footer class="muted">Single-page kiko starter.</footer>
    </div>
  )
}

export const routes: RouteRecord[] = [
  { path: "/", head: { title: "Home · kiko todo" }, component: Home },
  { path: "/about", head: { title: "About · kiko todo" }, component: About },
  { path: "*", component: NotFound },
]

export function render(router: RouterInstance) {
  return (
    <Router router={router}>
      <Layout />
    </Router>
  )
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
}

export function document(ctx: KikoDocumentContext): string {
  const clientEntry = typeof ctx.clientEntry === "string" ? ctx.clientEntry : ""
  const clientScript =
    clientEntry === "" ? "" : `<script type="module" src="${escapeHtml(clientEntry)}"></script>`
  const titleTag = /<\s*title(?:\s|>)/i.test(ctx.head)
    ? ""
    : `<title>${escapeHtml(ctx.title === "" ? title : ctx.title)}</title>`
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    ${titleTag}
    ${ctx.head}
    <style>${css}</style>
  </head>
  <body>
    <div id="root">${ctx.html}</div>
    ${ctx.stateScript}
    ${ctx.routerScript}
    ${clientScript}
  </body>
</html>`
}
