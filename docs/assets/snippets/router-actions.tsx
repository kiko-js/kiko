/** @jsxImportSource @kikojs/dom */
import { computed } from "@kikojs/signal"
import {
  Outlet,
  Router,
  createRouter,
  redirect,
  useActionData,
  useNavigation,
  useSubmit,
} from "@kikojs/router"
import type { RouteRecord } from "@kikojs/router"

const routes: RouteRecord[] = [
  {
    path: "/notes",
    loader: () => listNotes(),
    action: async ({ request }) => {
      const form = await request.formData()
      const q = String(form.get("q") ?? "").trim()
      if (q === "") return { error: "search term required" } // 返回值 → actionData
      await saveNote(q)
      throw redirect(`/notes?q=${encodeURIComponent(q)}`) // redirect/notFound 走控制流
    },
    errorComponent: ctx => (
      <div role="alert">
        <p>failed: {String((ctx.error() as Error)?.message ?? "")}</p>
        <button onClick={() => void ctx.reset()}>retry</button>
      </div>
    ),
    component: NotesPage,
  },
]

function NotesPage() {
  const actionData = useActionData<{ error?: string }>()
  const navigation = useNavigation()
  const submit = useSubmit()
  return (
    <form
      onSubmit={event => {
        event.preventDefault()
        void submit("/notes", { formData: new FormData(event.currentTarget as HTMLFormElement) })
      }}
    >
      <input name="q" />
      <button disabled={computed(() => navigation() === "submitting")}>Search</button>
      <p>{computed(() => actionData()?.error ?? "")}</p>
    </form>
  )
}

declare function listNotes(): Promise<string[]>
declare function saveNote(q: string): Promise<void>

const router = createRouter({ mode: "memory", routes })
export const app = (
  <Router router={router}>
    <Outlet />
  </Router>
)
