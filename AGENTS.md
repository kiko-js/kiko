# Repository Guidelines

## Project Overview

**kiko** is a reactive DOM library built on `signal-polyfill` (TC39 Signals proposal). Custom JSX runtime compiles to real DOM nodes (no virtual DOM, no reconciliation). Component functions execute **exactly once** — signals create per-binding watchers for fine-grained updates.

Monorepo: `@kikojs/signal` (signal toolkit), `@kikojs/dom` (DOM + SSR), `@kikojs/router` (router). `@kikojs/dom` is self-contained (re-implements signal wrappers over `signal-polyfill`, does not depend on `@kikojs/signal`).

## Core Constraints

### Signal Compatibility

- `createSignal<T>()` returns plain `Signal.State<T>`; `computed`/`derived` return `Signal.Computed<T>`. Standard TC39 interface — no brand symbols.
- `createSignal` is instrumented for SSR signal serialization (capture/restore modes). Don't break the global ordering contract.

### Architecture Invariants

- **No re-render cycle**: Component functions run once. Signals in children/props create watchers; signal children resolving to `Node`/array trigger marker-anchored subtree swaps.
- **Cleanup is recursive**: `WeakMap<Node, Set<Watcher>>`-based. Uses `Signal.subtle.introspectSources` (not `watcher.unwatch()` with no args — that's a no-op in signal-polyfill v0.2).
- **SSR ↔ Client alignment**: Hydration relies on `PendingNode` lazy alignment (adoption order == document order). Signal creation order must match between server and client.
- **Marker protocol is centralized**: all comment-marker spellings (control-flow anchors, `/suspend` end marker, signal `<!---->`, scope prefixes) live in `packages/dom/src/markers.ts` — never hardcode them elsewhere; hydration alignment breaks silently on mismatch.
- **Shared engines, no forks**: `For` reconciles through `for-engine.ts` (`createForCore` — client and hydration share entry creation, reorder, and update paths; hydration only injects a `render` hook for cursor adoption); `Suspend` promise collection goes through `shared.ts` `settleChildren`; branch retention/cleanup (Show / Suspend / ErrorBoundary) goes through `branch-engine.ts` `createBranchManager` (cached fallback/static branches keep node identity, hidden retained branches are cleaned at dispose). Do not reimplement any of this per renderer.
- **SSR control flow is single-sourced**: `ssr-engine.ts` owns the chunk IR, leaf serialization (`streamValue`), and Show / For / ErrorBoundary / Suspend semantics; `ssr.ts` (string mode → `renderToFragment`) and `ssr-stream.ts` (streaming → `renderToStream`) are two walkers over one chunk tree. Element serialization stays per-mode (scoped `<Style>` needs opening-tag retro-rewriting, impossible when streaming). Never copy control-flow semantics into either walker.
- **HMR state is single-instance**: the registry (`hmr.ts`) installs once under `globalThis[Symbol.for("kiko:hmr")]` (`contract.ts`); `createSignal`'s reuse hook and the `@kikojs/hmr/bun` plugin glue both resolve it through that symbol, never through a direct module import — dual-package loads must share one registry. The runtime itself is renderer-agnostic: DOM primitives enter through an injected `HmrDomAdapters` (`runtime.ts`); `@kikojs/dom/hmr` is the thin DOM wiring layer (adapters + install). Instance claiming during update batches follows creation-order slots (same heuristic class as hooks order); `realizeLazy` memoizes per lazy object so re-rendered props.children keep node identity. The transport layer stays separate and path-agnostic: `@kikojs/hmr` exposes a Fetch-API hub (`server.ts` `createHmrHub`, SSE built in, any long connection via `HmrSink`) and a pluggable-transport client (`client.ts` `connectHmr`, SSE/WS). The package splits **shared code** from **integrations**: shared = protocol/hub/client/runtime at the root (browser- and SSR-safe, must never pull `oxc-parser` or `node:fs`) plus `transform.ts` (`@kikojs/hmr/transform`) and `watcher.ts` (`@kikojs/hmr/watcher`) behind separate entries; integrations = `bun/` (`@kikojs/hmr/bun` maps a configurable path onto `Bun.serve`'s `fetch`/`websocket` and opts into bundler glue via `transformForHmr(..., { bundler: "bun" })`) and `node/` (`@kikojs/hmr/node`: `createNodeHmr` fetch handler, `toNodeListener` for `node:http`, `bindSocket` for `ws`; no bundler glue). Add a new runtime by adding an integration entry, not by branching inside shared code. The hub never inspects `request.url` paths and module ids remain opaque strings — integrations own routing and path normalization (never hardcode `/hmr` in core). The apply client is likewise a global singleton (`Symbol.for("kiko:hmr:client")`) and must not re-import modules that bundler HMR (`import.meta.hot`) already manages.
- **Hydration state is per-root**: each `hydrate()` root owns a `HydrateContext` (adoption cursor, `onHydrateCleanup` registrations, `strict`/`recover`/`onMismatch`, and its own signal restore slot in `signal-serialize.ts`); sequential roots never share cursor or cleanups, and a nested `hydrate()` reuses the outer restore window unless it passes its own `state`. Each `hydrate()` / render is still one synchronous stack — never run two hydration roots concurrently. `hydrate()` scans existing `data-kiko-vN` scope ids before evaluating so client-created `<Style>` elements never collide with SSR ids. Server-side, SSR runtime + signal capture/restore slots live behind `ssr-mode.ts`/`signal-serialize.ts` scope hooks; `@kikojs/dom/server` installs the AsyncLocalStorage request scope (`ssr-scope.ts` `withSSRScope`) — concurrent SSR requests must each run inside `withSSRScope` or state cross-contaminates.

### TypeScript

- Strict mode: `noUncheckedIndexedAccess`, `noImplicitOverride`
- `verbatimModuleSyntax: true` — use `import type` for type-only imports
- Module resolution: `bundler` (Bun-native)
- JSX: `react-jsx` with `jsxImportSource: "@kikojs/dom"`

### Code Style

- `camelCase` variables/functions, `PascalCase` components/types, `kebab-case.ts` files
- Lint: `oxlint .`, Format: `oxfmt --write .`

### Testing

- Framework: `bun:test` (Jest-compatible API)
- DOM: `happy-dom` v20 (injected via `test/setup.ts`)
- JSX tests need `/** @jsxImportSource @kikojs/dom */` pragma
- DOM tests: `beforeAll(async () => { await import('./setup') })`

### Development Workflow

- **Commit granularity is the smallest verifiable unit**: each commit should be one small, self-contained change that can be verified on its own (its focused test or check passes). Split larger work into a series of such commits; never bundle unrelated changes or a large batch of edits into one commit.
- Commit promptly once a change is complete, verified, and cleaned up — do not leave finished work uncommitted or let changes pile up.
- **MUST run `bun run typecheck` (tsc) and get it clean BEFORE every commit** — enforced by `.husky/pre-commit`; NEVER commit with type errors or with `--no-verify`.
- **Do NOT `git push`** unless the user explicitly asks to push; leave commits local and report the commit hash.

### Release

- Changesets auto-generated from conventional commits (`feat:` → minor, `fix:` → patch)
- **v0 policy: `BREAKING CHANGE` is clamped to minor** (`scripts/auto-changeset.ts` bumpLevel, and `scripts/v0-release-policy.ts` for changesets' peer-dependency major bumps) — 0.x releases never jump to 1.0.0; revert to major once packages reach 1.x
- Push to main → CI runs quality gates only (no release)
- Release: manually dispatch "Release PR" workflow → auto-changeset + `changeset version`, opens/updates the `chore: release` PR (gated by CI like any PR) → merge → "Publish" workflow auto-publishes to npm via OIDC trusted publishing (no NPM_TOKEN)

- **NEVER hand-edit `bun.lock`** — all dependency changes via `bun install` / `bun add` / `bun remove` / `bun update`
