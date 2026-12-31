/** @jsxImportSource @kikojs/dom */
import { hydrate } from "@kikojs/dom"
import { createRouter } from "@kikojs/router"
import { render, routes } from "./app"

const router = createRouter({ mode: "path", routes })
const root = document.getElementById("root")
if (root) hydrate(() => render(router), root)
