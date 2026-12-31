# kiko

A fine-grained reactive DOM library built on [signal-polyfill](https://github.com/nicolo-ribaudo/signal-polyfill) (the polyfill for the TC39 Signals proposal). JSX compiles directly to real DOM nodes, component functions run exactly once, and a signal change updates only the node that read it.

The repository also ships a full-stack toolchain: `@kikojs/app` (SSR / SSG runtime), the `kiko` CLI (`@kikojs/cli`), the `create-kiko` scaffolder, dev-time introspection and MCP (`@kikojs/devtools`), static checks (`@kikojs/check`) and a headless test suite (`@kikojs/testing`).

> **Project status**: kiko is in **early development** (`v0.0.1`). The public API is not yet stable and breaking changes may land at any time. Pin your dependency to an exact version and review upgrades carefully.

> 中文版本：[README.md](./README.md)

## Features

- **No virtual DOM, no diff** — JSX compiles to real nodes; reactivity comes from signal bindings.
- **Fine-grained reactivity** — a signal in props/children creates a watcher at its read site and updates only that node; when a signal value resolves to a node/array, the whole subtree is swapped.
- **Standard signal interface** — every signal is a standard TC39 `Signal.State` / `Signal.Computed`, so any library consuming those interfaces works unchanged.
- **Unified reactive nodes** — `createSignal` (identical in `@kikojs/signal` and `@kikojs/dom`), `createStore` nodes, `For` `item`/`index` accessors and router snapshots are all reactive sources recognised by `isSignal`, usable directly in JSX / `Show` / `For` / props.
- **SSR + hydration + SSG** — `@kikojs/dom/server` renders to strings and the client `hydrate` aligns against existing DOM; `@kikojs/app` wires the router data layer / head / status codes / security headers into a request-scoped Fetch handler, with `prerender` / `generateStatic` producing hydratable static pages.
- **Full-stack CLI** — `kiko dev / build / start / generate / preview / check` drives the `src/app.tsx` + `src/client.tsx` convention; `create-kiko` scaffolds SSR / SPA templates (`bun create kiko my-app`).
- **Router data loop** — route `loader` / `action`, `useSubmit` / `useNavigation`, `errorComponent` / route `errors`, `invalidate` / `prefetch` and automatic hash scrolling.
- **Scoped CSS** — the `<style>` inline element is a scoped-style component, giving Vue-style scoped css without a template compiler.
- **Control-flow components** — `Show` / `For` / `ErrorBoundary` / `Suspend` / `NoSSR` / `lazy`, including nested async components, async error boundaries and `captureOwner()`.
- **Static checks** — `@kikojs/check` / `kiko-check` catch React habits that fail silently in kiko (hooks, `key` prop, functional `set`, `when={() => ...}`, JSX conditional expressions, direct store assignment, etc.).
- **Dev introspection + MCP** — `@kikojs/devtools` exposes `/__kiko/*` (inspect / errors / mismatches / state / health / overlay) and a stateless MCP endpoint; `kiko dev` wires it in automatically and injects an error overlay.
- **Test suite** — `@kikojs/testing` auto-installs happy-dom and provides `mount` / `renderHTML` / `hydrateStrict` (structured mismatch assertions) / `tick` / `waitFor` / `fireEvent`.
- **React bridge** — `ReactPortal` embeds React components into kiko trees.
- **HMR** — React Fast Refresh semantics: components hot-swap in place while component-internal and module-level signal state is preserved (`@kikojs/hmr/bun`, `@kikojs/hmr/vite` plugins).

## Packages

| Package            | Entry                                                                                   | Purpose                                                                                                                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@kikojs/signal`   | `@kikojs/signal`                                                                        | `createSignal` / `computed` / `effect` / `batch` / `untrack` / `on` / `createStore` / `createResource` / `createEmitter`                                                                                    |
| `@kikojs/dom`      | `@kikojs/dom`, `/server`, `/hmr`, `/hydrate`, `/jsx-runtime`, `/react-portal`           | JSX factory, `render` / `hydrate`, `onMount`, `captureOwner`, control-flow components, `lazy` / `realize`, `Style`, `createPortal`, `ReactPortal`, SSR and hydration entries                                |
| `@kikojs/router`   | `@kikojs/router`, `/server`                                                             | `createRouter`, `Router` / `Link` / `Outlet` / `Navigate`, hooks, loader / action / errorComponent, guards, invalidate / prefetch, SSR and hydration                                                        |
| `@kikojs/hmr`      | `@kikojs/hmr`, `/client`, `/server`, `/transform`, `/watcher`, `/bun`, `/vite`, `/node` | HMR runtime + standalone `/hmr` endpoint (SSE / WebSocket over the Fetch API, framework-agnostic) + shared transform / watcher + Bun, Vite and Node integrations; `@kikojs/dom/hmr` is the DOM wiring layer |
| `@kikojs/app`      | `@kikojs/app`                                                                           | Request runtime `createRequestHandler` (SSR + router data / head / status / security headers / error pages) + `prerender` / `generateStatic` (SSG)                                                          |
| `@kikojs/cli`      | `kiko` executable, `@kikojs/cli`                                                        | `kiko dev / build / start / generate / preview / check`; project convention `src/app.tsx` / `src/client.tsx` / `kiko.config.ts`                                                                             |
| `create-kiko`      | `create-kiko` executable (`bun create kiko`)                                            | Scaffolder: `ssr` (routes + loader / action + hydration) and `spa` templates                                                                                                                                |
| `@kikojs/check`    | `@kikojs/check`, `kiko-check` executable                                                | Static checks over oxc-parser: React anti-patterns, signal / control-flow / store / router-snapshot / JSX conditional expression rules                                                                      |
| `@kikojs/devtools` | `@kikojs/devtools`                                                                      | Dev introspection: `/__kiko/*` JSON endpoints, error / mismatch collection, state / health, overlay script and MCP (Streamable HTTP)                                                                        |
| `@kikojs/testing`  | `@kikojs/testing`, `@kikojs/testing/setup`                                              | Headless tests: auto happy-dom install, `mount`, `renderHTML`, `hydrateStrict`, `tick` / `waitFor`, `fireEvent`                                                                                             |

`@kikojs/dom` does **not** depend on `@kikojs/signal` — it carries its own thin signal-polyfill wrapper to stay self-contained.

`signal-polyfill` is a **peer dependency** of every package (auto-installed by `bun add` / `npm install`); only one instance may exist per runtime, and package entries check `globalThis[Symbol.for("kiko:signal-polyfill")]` at load time — a duplicate copy throws immediately (duplicates silently break watcher/effect tracking). `@kikojs/hmr` is an **optional peer** of `@kikojs/dom` (needed only when using the HMR wiring layer), `oxc-parser` is an optional peer of `@kikojs/hmr` (needed only when `@kikojs/hmr/transform` or a bundler plugin rewrites modules; loaded lazily on first use), and `vite` is also an optional peer of `@kikojs/hmr` (needed only for `@kikojs/hmr/vite`, range `>= 5`). `@kikojs/devtools` has zero framework runtime dependencies; `@kikojs/dom` / `@kikojs/router` / `@kikojs/signal` are optional peers. `@kikojs/check` uses `oxc-parser`, and `@kikojs/testing` uses `happy-dom`.

Effects, `createResource` and `onCleanup` created in a component body are owned by that component: they are released when `render` / `hydrate` tears down, a `For` entry is removed, a `Show` function-children branch swaps out, or a route changes (static `Show` children / static fallback keep their bindings while swapped out and are reused on return; function children / function fallback re-run on every `when` notification and are disposed on swap). `onMount(fn)` runs in a microtask after the render/insert stack; the callback re-enters its owner, so effects / resources / cleanups it creates and its returned cleanup are released with the owner. Effects / `createResource` created in async callbacks (after `await`, event handlers) are outside the component owner and need their returned `dispose()`; to attach effects created after `await` to the original component, capture the owner first with `captureOwner()` and run the callback through the returned executor. During the SSR render window `effect`, `createResource` auto-fetch and `onMount` do not run; direct (non-delegated) event listeners are removed with node cleanup.

## Behaviour notes

- **Show**: `when` uses JS truthiness (`NaN` / `0n` are falsy) and must be a value or a signal/reactive node — a getter function throws. Static children / fallback are retained while hidden (bindings and effects stay alive) and reused on return; function children and function fallback re-run on every `when` notification and are disposed on swap; a function fallback receives the current falsy value.
- **For**: in keyed mode both `item` and `index` are reactive accessors — callable, `.get()`, or bound directly via `{item}` / `{index}`; use `computed(() => item().field)` for object fields to stay reactive. Duplicate keyed keys throw `TypeError`; in non-keyed mode `index` is reactive and updates on reorder.
- **Signal / Store**: `Signal.State.set` **does not support functional updates** — `sig.set(v => v + 1)` stores the function itself; compute from the old value as `sig.set(sig.get() + 1)` or use `computed`. Store nodes are usable directly in JSX / `Show` / `For` / props (`isSignal` recognises them); `.signal` / `.get()` remain available; the initial input is deep-cloned (the caller's object is not frozen); `ref()` nodes are not signal-tracked. Opaque terminals (Map / Set / Date / class instances, `ref()`) use whole-value `.get()` / `.set()`; arg-taking `.get(key)` / multi-arg `.set(k, v)` and `delete store.x` throw `TypeError` (there is no `produce`).
- **Events and props**: delegated handlers see `e.currentTarget` as the element owning the handler; `style` accepts camelCase and `--custom-properties`; `dataset` maps to `data-*`; `checked` / `selected` use the IDL property while keeping the attribute in sync; `class` / `className` accept strings, numbers, nested arrays and truthy-key objects normalized identically on client / SSR; `children` accept `Set` / generator / other iterables (plain objects throw `TypeError`); `innerHTML` is a raw content slot (declaring it owns the slot and ignores children, SSR omits the attribute, content is not escaped, XSS responsibility is the caller's); custom `onMyEvent` keeps its casing and uses a direct listener; JSX types cover form / global props without a broad index signature and can be extended by module augmentation; `key` is removed from the JSX types (kiko does no reconciliation).
- **Async**: `Suspend` handles async components nested inside elements / arrays (anchor placeholders replaced in place, all settle before swapping, stale generations disposed); rejections route to the nearest `ErrorBoundary` along the owner chain (otherwise `reportError` and keep fallback). `ErrorBoundary` catches async-path errors and supports `reset` retry; `captureOwner()` re-enters the original owner after `await`.
- **Router data**: route `action` runs on the leaf route during `router.submit` / `useSubmit` and re-runs loaders; `useNavigation()` distinguishes `loading` / `submitting`; `router.errors` + `errorComponent` / `useRouteError` render error states; `invalidate()` revalidates in place and `prefetch()` pre-fetches by fullPath; unmatched / `notFound()` is 404.
- **Lifecycle**: `ref` runs after children are appended and before document connection; object refs are cleared back to `null` on dispose; `onMount` runs in a microtask (post-render). During the SSR window `effect`, `createResource` auto-fetch and `onMount` are skipped.
- **batch / createResource**: `batch()` merges writes, but the flush is still a microtask (effects have not run synchronously when `batch()` returns); `createResource`'s `manual` only disables auto-fetch, and `autoDispose` defaults to `true` (still released with the owner).
- **Router snapshots**: field reads on `useParams()` / `useQuery()` etc. are point-in-time; use `computed(() => useParams().id)` for reactivity. The snapshot itself is accepted as a reactive source for `Show` / `For` / bindings.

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

`createSignal` behaves identically in `@kikojs/signal` and `@kikojs/dom`: both participate in SSR signal capture/restore and HMR reuse, so components whose state comes from `@kikojs/signal` are serialized by SSR and restored on hydration too. Signals created across async boundaries or in a different order can pass `createSignal(initial, { key })` for a stable restore identity (see [async restore design](./docs/design/signal-restore-async.md)).

### Full-stack apps (CLI + SSR + SSG)

Scaffold with `create-kiko`, or follow the convention by hand: `src/app.tsx` exports `routes` / `render(router)` (optionally `document(ctx)` / `getStaticPaths()`), and `src/client.tsx` creates the client router and hydrates:

```bash
bun create kiko my-app            # ssr template (default); --template spa for a client-only template
cd my-app
bun install
bun run dev                       # http://localhost:3000; full-page reload on change + devtools introspection
bun run build                     # client -> dist/client (client-<hash>.js + manifest.json)
bun run generate                  # SSG: static routes ∪ getStaticPaths() -> dist/static
bun run start                     # production SSR server + dist/client static assets
bun run check                     # @kikojs/check static diagnostics
```

- `@kikojs/app`'s `createRequestHandler({ ...app })` handles GET/HEAD page SSR: per-request router + `withSSRRouter` + `renderToPage`, emitting `#root`, `#kiko-state`, `#kiko-router-data` and the hashed `clientEntry`; guard / loader redirects return `302`, unmatched / `notFound()` returns 404, loader / guard / render failures return 500, other methods 405. `prerender` / `generateStatic` run the same handler to produce static pages identical to online responses (2xx pages only, directory-style path mapping).
- `kiko dev` uses **full-page reload** (SSE `/__kiko/hmr`); for component-level state-preserving hot swap, use the `@kikojs/hmr` Bun / Vite / Node integrations (see the HMR section and `skills/kiko/hmr`). `kiko dev` wires in `@kikojs/devtools`, injects the error overlay and exposes `window.__kikoReportMismatch` automatically (forward `onMismatch` from `hydrate` to report hydration mismatches).
- `@kikojs/devtools` is for dev/test only and must never be exposed publicly (no auth, permissive CORS): `GET /__kiko/inspect|routes|errors|mismatches|state|health`, `GET /__kiko/overlay.js`, `POST /__kiko/errors|mismatches` and `POST /__kiko/mcp` (MCP Streamable HTTP; `.mcp.json` uses `{ "type": "http", "url": "http://localhost:3000/__kiko/mcp" }`). Tools: `get_routes` / `get_errors` / `get_hydration_mismatches` / `get_ssr_state` / `get_health`, plus `get_component_tree` / `get_signal_graph` when the corresponding state keys exist.
- Docs: the [docs tooling page](./docs/tooling.html), [`packages/app/README.md`](./packages/app/README.md), [`packages/cli/README.md`](./packages/cli/README.md), [`packages/devtools/README.md`](./packages/devtools/README.md).

### Testing and static checks

```bash
bun add -D @kikojs/testing @kikojs/check
bunx kiko-check src                # or `kiko check` through the CLI
```

```tsx
/** @jsxImportSource @kikojs/dom */
import { createSignal } from "@kikojs/dom"
import { mount, fireEvent, tick, cleanupTestDOM } from "@kikojs/testing"

const handle = mount(() => {
  const count = createSignal(0)
  return <button onClick={() => count.set(count.get() + 1)}>count: {count}</button>
})
fireEvent(handle.query("button")!, "click")
await tick()
handle.dispose()
cleanupTestDOM()
```

`@kikojs/testing` idempotently installs happy-dom on import (or use the `@kikojs/testing/setup` preload) and provides `mount`, `renderHTML` (markers preserved by default, optional `normalizeMarkers`), `hydrateStrict` (captures `onMismatch`, `console.error` and `reportError` `[kiko hydrate]` diagnostics plus signal count/type mismatches; throws a structured `HydrateStrictError` by default), `tick` / `flush`, `waitFor` / `waitForText`, and `fireEvent`. `@kikojs/check` / `kiko-check` uses low-false-positive AST rules to catch React habits that silently fail in kiko (hooks, `key` prop, functional `set`, `when={() => ...}`, JSX conditional expressions, `store.x = v`, direct router snapshot field reads, etc.); `--json` emits `{ diagnostics, files, errorCount, warningCount }`, with exit codes 0 / 1 / 2. See [`packages/testing/README.md`](./packages/testing/README.md) and [`packages/check/README.md`](./packages/check/README.md).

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

The plugin rewrites top-level components into registry-backed wrappers and injects `import.meta.hot` glue plus endpoint registration (eliminated in production builds). Editing a component file re-runs it with the new implementation and swaps the DOM in place; component-internal signals restore their previous values by creation order and module-level signals reuse the previous signal objects — state survives (both `@kikojs/signal` and `@kikojs/dom` `createSignal` take part). Hosts without `import.meta.hot` let the endpoint re-import modules by URL. Two runnable demos: a frontend-only SPA (`examples/hmr-spa`, `bun run dev`, port 3003; browser-side hot replacement only) and a full-stack app (`examples/hmr-fullstack`, `bun run dev`, port 3004; client hot replacement + `bun --hot` server soft reload + `/hmr`-driven full page reload). See the HMR page in the docs site for the API reference.

Node integrates through the same shared code (protocol / hub / client / `@kikojs/hmr/transform` / `@kikojs/hmr/watcher`):

```ts
import { createServer } from "node:http"
import { createNodeHmr, toNodeListener } from "@kikojs/hmr/node"

const hmr = createNodeHmr({ watch: ["src"] })
createServer(toNodeListener(hmr)).listen(3000)
// optional: wss.on("connection", socket => hmr.bindSocket(socket))
```

For the Vite dev server, use the `@kikojs/hmr/vite` plugin (install the optional peers `oxc-parser` and `vite`):

```ts
import { defineConfig } from "vite"
import { kikoHmr } from "@kikojs/hmr/vite"

export default defineConfig({
  plugins: [kikoHmr()],
})
```

The plugin is dev-only (`apply: "serve"`) and runs before Vite's built-in TSX transform (`enforce: "pre"`): it rewrites top-level components inside the Vite root and injects `import.meta.hot.accept` self-accept glue, so Vite's native HMR re-evaluates the module and hands the new module to kiko's registry for an in-place swap that preserves component-internal and module-level signal state. It also mounts the standalone `/hmr` endpoint on Vite middleware (default `/hmr`; pass `path: false` to disable it and skip endpoint client registration). Only sources inside the Vite `root` are rewritten; `node_modules` and framework sources outside the root are left untouched.

### Using with Tailwind CSS

kiko's JSX renders real DOM with a native `class` attribute, so Tailwind CSS v4 needs no adapter: `class` and `className` are equivalent, and both accept static utilities or signal / `computed` bindings (only the attribute updates; the component body never re-runs). Vite is the recommended setup:

```bash
bun add -D tailwindcss @tailwindcss/vite @kikojs/hmr oxc-parser
```

```ts
import { defineConfig } from "vite"
import tailwindcss from "@tailwindcss/vite"
import { kikoHmr } from "@kikojs/hmr/vite"

export default defineConfig({
  plugins: [kikoHmr(), tailwindcss()],
})
```

Put `@import "tailwindcss";` in your CSS entry and import it from the app entry (`import "./style.css"`). Tailwind v4 scans project sources automatically — no `tailwind.config.js` needed. Common pitfalls:

- **Runtime-interpolated class names are not scanned**: `` `bg-${tone}-500` `` never gets generated. Use a lookup map of complete class strings (returned from `computed`), or add `@source` for extra directories / `@source inline("...")` to generate specific utilities.
- **`@apply` cannot live inside kiko's `<style>`**: its contents are runtime JS strings that never pass through Vite / Tailwind, so `@apply` is ignored there. Put `@apply` in a CSS file; inside `<style>` write plain CSS or use utilities directly.
- **Cascade order**: Tailwind v4 utilities live in `@layer utilities`, while kiko's `<style>` (`adoptedStyleSheets`) is unlayered. Unlayered rules beat layered rules for the same property; if utilities should override custom styles, move custom CSS into `@layer components` in a CSS file (or stop declaring the same property in `<style>`).
- **Without Vite**: Bun's built-in bundler does not process Tailwind directives — compile CSS with `@tailwindcss/cli` (`bunx @tailwindcss/cli -i src/style.css -o dist/style.css --watch`) or run Vite under Bun (`bunx --bun vite`).

SSR / SSG works the same way: `class` serializes as a normal DOM attribute, hydration preserves it, and you only need to include the compiled Tailwind CSS in the page. See the [Tailwind CSS section of the docs guide](./docs/src/pages/guide.tsx) for the full walkthrough and snippets.

## Examples

| Example                  | Description                                                                                                                  |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `examples/basic`         | Counter, Bun bundler + dev server                                                                                            |
| `examples/spa`           | SPA: dom + signal + router (with tutorial)                                                                                   |
| `examples/htm`           | `dom` / `htm` tagged-template runtime (buildless JSX)                                                                        |
| `examples/react-portal`  | ReactPortal bridge for React components                                                                                      |
| `examples/ssr`           | Full-stack Bun SSR + client hydration                                                                                        |
| `examples/hmr-spa`       | Frontend-only SPA HMR: in-place component swap + state preservation                                                          |
| `examples/hmr-fullstack` | Full-stack HMR: client hot swap + server soft reload + `/hmr`                                                                |
| `examples/fullstack`     | Full-stack app: `kiko dev / build / start / generate / preview / check` (loader / action / SSR / hydration / SSG / devtools) |

## Documentation

Visit the project site: **https://kiko-js.github.io/kiko/**

The site source lives in `docs/` (static HTML entrypoints plus client-rendered kiko pages in `src/pages`, with `guide.html` / `tutorial.html` / `signal.html` / `dom.html` / `router.html` / `hmr.html` / `tooling.html` / `examples.html` / `api.html`), built and deployed to GitHub Pages via GitHub Actions.

Design and implementation-boundary notes live in [`docs/design/`](./docs/design/) (including [`productivity-loop.md`](./docs/design/productivity-loop.md): full-stack toolchain, check / devtools / testing, router data loop and async correctness); package details follow `packages/*/README.md` and the docs site.

## AI Agents and Skills

The repository maintains kiko usage skills in [Agent Skills](./skills/kiko/SKILL.md) format so AI coding agents can load them before generating or changing kiko code:

- Start at [`skills/kiko/SKILL.md`](./skills/kiko/SKILL.md), then follow its Quick Decision Tree into the sub-skills: `signals` / `store` / `async` / `dom-rendering` / `control-flow` / `ssr` / `router` / `hmr` / `testing` / `app` / `check` (located at `skills/kiko/<name>/SKILL.md`).
- Skills are kept in sync with the current implementation: API semantics, lifecycle ownership, SSR / hydration boundaries, the router data layer, React anti-patterns and common pitfalls. When behaviour, docs, or examples change, update the affected skill too.
- Tool entry points for agents: static checks via `kiko-check` / `kiko check` (`--json` for machine-readable output; rules in `skills/kiko/check`); dev introspection and AI tooling via the `__kiko/*` endpoints and `/__kiko/mcp` (Streamable HTTP) exposed by `kiko dev` for routes / errors / hydration mismatches / SSR state.

You can give an AI agent a prompt such as:

> Before modifying any kiko-related code or example, read `skills/kiko/SKILL.md`, then load the relevant sub-skill for the task and follow its semantics and pitfalls; verify with `kiko-check` and `@kikojs/testing`.

In other projects, point the agent at this repository's `skills/kiko/SKILL.md`, or copy / link `skills/kiko/` into the agent's skills directory (frontmatter names are `kiko` and `kiko/<name>`, and `requires` lists prerequisite skills).

## Development

```bash
bun install             # install deps (workspaces: packages/*, examples/*, docs)
bun run build           # build all workspace packages into dist/ (JS + .d.ts)
bun run typecheck       # typecheck every package tsconfig (including examples)
bun run docs:typecheck  # typecheck docs site pages and snippets
bun run test            # run all tests (build first)
bun run lint            # oxlint
bun run check           # kiko static diagnostics (kiko-check rules for silent-failure patterns)
bun run fmt             # format with oxfmt
bun run site:build      # build the docs site (auto-builds first)
```

> Package entry points point at the `dist/` build output when published, so tests, examples and the docs site need a build first. Only `bun run site:build` builds automatically (via its `presite:build` hook); for `bun run test`, run `bun run build` first. `@kikojs/testing` works directly in source tests (`bun test --isolate`); per-package build/test commands are in each `packages/*/README.md`.

## License

MIT
