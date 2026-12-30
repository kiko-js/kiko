# Repository Guidelines

## Project Overview

**kiko** is a reactive DOM library built on `signal-polyfill` (TC39 Signals proposal). Custom JSX runtime compiles to real DOM nodes (no virtual DOM, no reconciliation). Component functions execute **exactly once** — signals create per-binding watchers for fine-grained updates.

Monorepo: `@kikojs/signal` (signal toolkit), `@kikojs/dom` (DOM + SSR), `@kikojs/router` (router). `@kikojs/dom` is self-contained (re-implements signal wrappers over `signal-polyfill`, does not depend on `@kikojs/signal`).

## Core Constraints

### Signal Compatibility

- `createSignal<T>()` returns plain `Signal.State<T>`; `computed`/`derived` return `Signal.Computed<T>`. Standard TC39 interface — no brand symbols.
- `createSignal` is instrumented for SSR signal serialization (capture/restore modes). Don't break the global ordering contract.

### Architecture Invariants

- **No re-render cycle**: components run once; signals in children/props create watchers, and signal children resolving to `Node`/array trigger marker-anchored subtree swaps.
- **Cleanup is recursive**: cleanup lives in `WeakMap<Node, Set<Watcher>>` and is discovered via `Signal.subtle.introspectSources` (never `watcher.unwatch()` with no args — a no-op in signal-polyfill v0.2).
- **SSR ↔ Client alignment**: hydration uses `PendingNode` lazy alignment (adoption order == document order); signal creation order must match between server and client.
- **Marker protocol is centralized**: all comment-marker spellings (control-flow anchors, signal markers, scope prefixes) live in `packages/dom/src/markers.ts` — never hardcode them elsewhere; hydration alignment breaks silently on mismatch.
- **Shared engines, no forks**: `For` (`for-engine.ts`), `Suspend` settling (`shared.ts`), and branch retention/cleanup for Show / Suspend / ErrorBoundary (`branch-engine.ts`) each have one implementation shared by client and hydration — never reimplement them per renderer.
- **SSR control flow is single-sourced**: `ssr-engine.ts` owns the chunk IR and Show / For / ErrorBoundary / Suspend semantics; `ssr.ts` and `ssr-stream.ts` are just two walkers over it — never copy control-flow semantics into either walker. Element serialization stays per-mode.
- **HMR state is single-instance and split from transports**: registry and apply client install once under `Symbol.for("kiko:hmr")` / `Symbol.for("kiko:hmr:client")` and must be resolved via those symbols, not direct imports. Shared `@kikojs/hmr` code stays browser/SSR-safe (no `oxc-parser`/`node:fs`) and path-agnostic (no `/hmr` hardcoding); runtime wiring belongs in integration entries (`bun/`, `vite/`, `node/`, `@kikojs/dom/hmr`), not branches in shared code. The runtime is renderer-agnostic via injected `HmrDomAdapters`; update-batch instance claiming follows creation-order slots.
- **Hydration state is per-root**: each `hydrate()` root owns its `HydrateContext` (cursor, cleanups, mismatch policy, signal restore slot); roots never share state and never hydrate concurrently. `Style` scope ids are deconflicted by scanning `data-kiko-vN`. Server SSR runtime and signal capture/restore slots are isolated per request via `withSSRScope` — concurrent SSR requests must each run inside it.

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
