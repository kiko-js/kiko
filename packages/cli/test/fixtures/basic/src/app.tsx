/** @jsxImportSource @kikojs/dom */
import { Link, Outlet, Router } from "@kikojs/router"
import type { RouteRecord, RouterInstance } from "@kikojs/router"

function Home() {
  return (
    <main>
      <h1>kiko fixture home</h1>
      <Link to="/about">About</Link>
    </main>
  )
}

function About() {
  return (
    <main>
      <h1>kiko fixture about</h1>
    </main>
  )
}

function NotFound() {
  return (
    <main>
      <h1>fixture 404</h1>
    </main>
  )
}

export const routes: RouteRecord[] = [
  { path: "/", head: { title: "Fixture Home" }, component: Home },
  { path: "/about", head: { title: "Fixture About" }, component: About },
  { path: "*", component: NotFound },
]

export function render(router: RouterInstance) {
  return (
    <Router router={router}>
      <Outlet />
    </Router>
  )
}
