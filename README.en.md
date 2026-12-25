# kiko

A fine-grained reactive DOM library built on [signal-polyfill](https://github.com/nicolo-ribaudo/signal-polyfill) (the polyfill for the TC39 Signals proposal). JSX compiles directly to real DOM nodes, component functions run exactly once, and a signal change updates only the node that read it.

> **Project status**: kiko is in **early development** (`v0.0.1`). The public API is not yet stable and breaking changes may land at any time. Pin your dependency to an exact version and review upgrades carefully.

> 中文版本：[README.md](./README.md)

## Features

- **No virtual DOM, no diff** — JSX compiles to real nodes; reactivity comes from signal bindings.
- **Fine-grained reactivity** — a signal in props/children creates a watcher at its read site and updates only that node; when a signal value resolves to a node/array, the whole subtree is swapped.
- **Standard signal interface** — every signal is a standard TC39 `Signal.State` / `Signal.Computed`, so any library consuming those interfaces works unchanged.
- **SSR + hydration** — `@kikojs/dom/server` renders to strings; the client `hydrate` aligns against existing DOM.
- **Scoped CSS** — the `<style>` inline element is a scoped-style component, giving Vue-style scoped css without a template compiler.
- **Control-flow components** — `Show` / `For` / `ErrorBoundary` / `Suspend` / `lazy`.
- **React bridge** — `ReactPortal` embeds React components into kiko trees.
- **HMR** — React Fast Refresh semantics: components hot-swap in place while component-internal and module-level signal state is preserved (`@kikojs/hmr/bun` plugin).

## Packages

| Package          | Entry                                                                          | Purpose                                                                                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@kikojs/signal` | `@kikojs/signal`                                                               | `createSignal` / `computed` / `effect` / `batch` / `untrack` / `on` / `createStore` / `createResource` / `createEmitter`                                                                              |
| `@kikojs/dom`    | `@kikojs/dom`, `@kikojs/dom/jsx-runtime`, `@kikojs/dom/server`                 | JSX factory, `render` / `hydrate`, control-flow components, `lazy`, `Style`, `createPortal`, SSR entry                                                                                                |
| `@kikojs/router` | `@kikojs/router`                                                               | `createRouter`, `Router` / `Link` / `Outlet` / `Navigate`, hooks, guards                                                                                                                              |
| `@kikojs/hmr`    | `@kikojs/hmr`, `/client`, `/server`, `/transform`, `/watcher`, `/bun`, `/node` | HMR runtime + standalone `/hmr` endpoint (SSE / WebSocket over the Fetch API, framework-agnostic) + shared transform / watcher + Bun and Node integrations; `@kikojs/dom/hmr` is the DOM wiring layer |

`@kikojs/dom` does **not** depend on `@kikojs/signal` — it carries its own thin signal-polyfill wrapper to stay self-contained.

`signal-polyfill` is a **peer dependency** of every package (auto-installed by `bun add` / `npm install`); only one instance may exist per runtime, and package entries check `globalThis[Symbol.for("kiko:signal-polyfill")]` at load time — a duplicate copy throws immediately (duplicates silently break watcher/effect tracking). `@kikojs/hmr` is an **optional peer** of `@kikojs/dom` (needed only when using the HMR wiring layer), and `oxc-parser` is an optional peer of `@kikojs/hmr` (needed only when `@kikojs/hmr/transform` or the Bun plugin rewrites modules; loaded lazily on first use).

Effects, `createResource` and `onCleanup` created in a component body are owned by that component: they are released when `render` / `hydrate` tears down, a `For` entry is removed, a `Show` function-children branch swaps out, or a route changes (static `Show` children keep their bindings while swapped out and are reused on return). See the [upgrade notes](https://kiko-js.github.io/kiko/changelog.html) for hydrate mismatch policy, dependency changes and other upgrade steps.

## Quick Start

```bash
bun add @kikojs/signal @kikojs/dom
```

Add the `jsxImportSource` pragma at the top of your TSX file (or set it in your project tsconfig):

```tsx
/** @jsxImportSource @kikojs/dom */
import { createSignal } from "@kikojs/signal"
import { render } from "@kikojs/dom"

function App() {
  const count = createSignal(0)
  return <button onClick={() => count.set(count.get() + 1)}>{count}</button>
}

const dispose = render(<App />, document.getElementById("app")!)
```

`{count}` drops a `Signal.State` straight into the children — kiko creates a watcher for that binding, so clicking updates only that text node.

### Hot Module Replacement

HMR's transport layer is a **standalone endpoint**: clients connect to `/hmr` (path configurable) and receive updates over **SSE or WebSocket**. The core hub only depends on the Fetch API (`Request` / `Response` / `ReadableStream`) — it parses no routes and depends on no framework, so Bun / Deno / Cloudflare Workers / Node 18+ can all host it; hosts push updates with `publish()`.

With Bun's full-stack dev server (`Bun.serve` + `development: { hmr: true }`), enable the plugin in `bunfig.toml`:

```toml
[serve.static]
plugins = ["@kikojs/hmr/bun"]
```

Then wire `createBunHmr`'s fetch / websocket entry into `Bun.serve` (`watch` starts a file watcher):

```ts
import { createBunHmr } from "@kikojs/hmr/bun"

const hmr = createBunHmr({ watch: ["src"] })

Bun.serve({
  fetch: (request, server) =>
    hmr.fetch(request, server) ?? new Response("Not Found", { status: 404 }),
  websocket: hmr.websocket,
})
```

The plugin rewrites top-level components into registry-backed wrappers and injects `import.meta.hot` glue plus endpoint registration (eliminated in production builds). Editing a component file re-runs it with the new implementation and swaps the DOM in place; component-internal signals restore their previous values by creation order and module-level signals reuse the previous signal objects — state survives. Hosts without `import.meta.hot` let the endpoint re-import modules by URL. Two runnable demos: a frontend-only SPA (`examples/hmr-spa`, `bun run dev`, port 3003; browser-side hot replacement only) and a full-stack app (`examples/hmr-fullstack`, `bun run dev`, port 3004; client hot replacement + `bun --hot` server soft reload + `/hmr`-driven full page reload). See the HMR page in the docs site for the API reference.

Node integrates through the same shared code (protocol / hub / client / `@kikojs/hmr/transform` / `@kikojs/hmr/watcher`):

```ts
import { createServer } from "node:http"
import { createNodeHmr, toNodeListener } from "@kikojs/hmr/node"

const hmr = createNodeHmr({ watch: ["src"] })
createServer(toNodeListener(hmr)).listen(3000)
// optional: wss.on("connection", socket => hmr.bindSocket(socket))
```

## Examples

| Example                  | Description                                                         |
| ------------------------ | ------------------------------------------------------------------- |
| `examples/basic`         | Counter, Bun bundler + dev server                                   |
| `examples/spa`           | SPA: dom + signal + router (with tutorial)                          |
| `examples/htm`           | `dom` / `htm` tagged-template runtime (buildless JSX)               |
| `examples/react-portal`  | ReactPortal bridge for React components                             |
| `examples/ssr`           | Full-stack Bun SSR + client hydration                               |
| `examples/hmr-spa`       | Frontend-only SPA HMR: in-place component swap + state preservation |
| `examples/hmr-fullstack` | Full-stack HMR: client hot swap + server soft reload + `/hmr`       |

## Documentation

Visit the project site: **https://kiko-js.github.io/kiko/**

The site source lives in `docs/` (static HTML, with `guide.html` / `tutorial.html` / `signal.html` / `dom.html` / `router.html` / `hmr.html` / `changelog.html` / `examples.html` / `api.html`), built and deployed to GitHub Pages via GitHub Actions. See the [upgrade notes](https://kiko-js.github.io/kiko/changelog.html) for breaking changes and upgrade steps since the last release.

## Development

```bash
bun install          # install deps (workspaces: packages/*, examples/*, docs)
bun run build        # build the three packages into dist/ (JS + .d.ts)
bun run test         # run all tests (auto-builds first)
bun run lint         # oxlint
bun run fmt          # format with oxfmt
bun run site:build   # build the docs site (auto-builds first)
```

> Package entry points point at the `dist/` build output when published, so tests, examples and the docs site need a build first. Only `bun run site:build` builds automatically (via its `presite:build` hook); for `bun run test`, run `bun run build` first.

## License

MIT
