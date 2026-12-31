/** @jsxImportSource @kikojs/dom */
import type { KikoDocumentContext } from "@kikojs/app"
import { For, Show } from "@kikojs/dom"
import {
  Link,
  Outlet,
  Router,
  notFound,
  redirect,
  useActionData,
  useLoaderData,
  useNavigation,
  useSubmit,
} from "@kikojs/router"
import type { RouteRecord, RouterInstance } from "@kikojs/router"
import { computed } from "@kikojs/signal"
import css from "./style.css" with { type: "text" }

export const title = "kiko notes"

interface Note {
  id: string
  title: string
  summary: string
  body: string
}

const notes: readonly Note[] = [
  {
    id: "signals",
    title: "Signals, not a virtual DOM",
    summary: "Components run once; bindings update in place.",
    body: "kiko components execute exactly once. Signals create per-binding watchers, so updates touch only the nodes that depend on them.",
  },
  {
    id: "ssr",
    title: "SSR that hydrates",
    summary: "The same routes render on the server and hydrate in the browser.",
    body: "src/app.tsx renders on the server through @kikojs/app; src/client.tsx builds a router from the same routes and hydrates the markup without re-creating it.",
  },
  {
    id: "data",
    title: "Route data with loaders and actions",
    summary: "Loaders block navigation; actions handle form submissions.",
    body: "Searching the list below submits the form to the /notes action, which validates input and redirects to a filtered URL; the loader then re-runs with the new query.",
  },
]

function findNote(id: string): Note | undefined {
  return notes.find(note => note.id === id)
}

function searchNotes(query: string): Note[] {
  const needle = query.trim().toLowerCase()
  if (needle === "") return [...notes]
  return notes.filter(note =>
    `${note.title} ${note.summary} ${note.body}`.toLowerCase().includes(needle),
  )
}

function Home() {
  const data = useLoaderData<{ total: number; latest: string }>()
  return (
    <section class="card">
      <h1>kiko notes</h1>
      <p>
        A fullstack example with route loaders, a form action, SSR, hydration and a 404 catch-all.
        Sources live in <code>src/app.tsx</code> and <code>src/client.tsx</code>.
      </p>
      <p>
        <strong>{computed(() => data.get()?.total ?? 0)}</strong> notes ready · latest:{" "}
        <strong>{computed(() => data.get()?.latest ?? "")}</strong>
      </p>
      <p>
        <Link to="/notes">Browse the notes</Link>
      </p>
    </section>
  )
}

function NotesPage() {
  const data = useLoaderData<{ notes: Note[]; query: string }>()
  const actionData = useActionData<{ error?: string }>()
  const navigation = useNavigation()
  const submit = useSubmit()
  const list = computed(() => data.get()?.notes ?? [])
  const query = computed(() => data.get()?.query ?? "")
  const error = computed(() => actionData.get()?.error ?? "")
  const submitting = computed(() => navigation.get() === "submitting")
  const countLabel = computed(() => {
    const count = list.get().length
    const q = query.get()
    if (q === "") return `${count} ${count === 1 ? "note" : "notes"}`
    return `${count} ${count === 1 ? "match" : "matches"} for "${q}"`
  })

  return (
    <section class="card">
      <h2>Notes</h2>
      <form
        class="row"
        onSubmit={event => {
          event.preventDefault()
          const form = event.currentTarget as HTMLFormElement
          void submit("/notes", { formData: new FormData(form) })
        }}
      >
        <input name="q" type="search" placeholder="Search notes" value={query} />
        <button type="submit" disabled={submitting}>
          {computed(() => (submitting.get() ? "Searching…" : "Search"))}
        </button>
      </form>
      <Show when={computed(() => error.get() !== "")}>
        <p class="error" role="alert">
          {error}
        </p>
      </Show>
      <p class="muted">{countLabel}</p>
      <ul class="notes">
        <For each={list} getKey={note => note.id}>
          {note => (
            <li>
              <Link to={`/notes/${note().id}`}>
                <strong>{computed(() => note().title)}</strong>
              </Link>
              <span class="muted">{computed(() => note().summary)}</span>
            </li>
          )}
        </For>
      </ul>
    </section>
  )
}

function NotePage() {
  const data = useLoaderData<Note>()
  return (
    <article class="card">
      <p class="muted">
        <Link to="/notes">← All notes</Link>
      </p>
      <h2>{computed(() => data.get()?.title ?? "")}</h2>
      <p>{computed(() => data.get()?.body ?? "")}</p>
    </article>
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
        <strong>kiko notes</strong>
        <nav>
          <Link to="/" exact>
            Home
          </Link>
          <Link to="/notes">Notes</Link>
        </nav>
      </header>
      <main>
        <Outlet />
      </main>
      <footer class="muted">Rendered with kiko SSR + hydration.</footer>
    </div>
  )
}

export const routes: RouteRecord[] = [
  {
    path: "/",
    loader: () => ({ total: notes.length, latest: notes[notes.length - 1]?.title ?? "" }),
    head: { title: "Home · kiko notes" },
    component: Home,
  },
  {
    path: "/notes",
    loader: ({ query }) => {
      const raw = query.q
      const value = Array.isArray(raw) ? (raw[0] ?? "") : (raw ?? "")
      return { notes: searchNotes(value), query: value }
    },
    action: async ({ request }) => {
      const form = await request.formData()
      const q = String(form.get("q") ?? "").trim()
      if (q === "") return { error: "Enter a search term first (try “SSR”)." }
      throw redirect(`/notes?q=${encodeURIComponent(q)}`)
    },
    head: { title: "Notes · kiko notes" },
    component: NotesPage,
  },
  {
    path: "/notes/:id",
    loader: ({ params }) => {
      const note = findNote(params.id ?? "")
      if (!note) throw notFound()
      return note
    },
    head: ({ data }) => ({ title: `${(data as Note | undefined)?.title ?? "Note"} · kiko notes` }),
    component: NotePage,
  },
  {
    path: "*",
    component: NotFound,
  },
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
