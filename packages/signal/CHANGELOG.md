# @kikojs/signal

## 0.3.0

### Minor Changes

- ### @kikojs/dom (minor)
  - sync skills and docs with latest design (2e9f01f)
  - resolve AI-ergonomics audit issues across signal, dom, router and docs (23b5d69)

  ### @kikojs/router (minor)
  - sync skills and docs with latest design (2e9f01f)
  - resolve AI-ergonomics audit issues across signal, dom, router and docs (23b5d69)

  ### @kikojs/signal (minor)
  - sync skills and docs with latest design (2e9f01f)
  - resolve AI-ergonomics audit issues across signal, dom, router and docs (23b5d69)

  ### @kikojs/hmr (minor)
  - resolve AI-ergonomics audit issues across signal, dom, router and docs (23b5d69)

## 0.2.0

### Minor Changes

- ### @kikojs/dom (patch)
  - **dom**: pre-attach rejection handlers in lazy concurrent-failure case (9588728)
  - make suite pass without --isolate by cleaning shared globals (4d67359)
  - strengthen behavior-focused suites and fix bugs they exposed (5fcc793)
  - **dom**: sync empty inner snapshot on fill so outer Show cleans it (e851d61)
  - resolve P0/P1 audit issues across signal, dom, router and hmr (7127299)

  ### @kikojs/hmr (patch)
  - make suite pass without --isolate by cleaning shared globals (4d67359)
  - strengthen behavior-focused suites and fix bugs they exposed (5fcc793)
  - resolve P0/P1 audit issues across signal, dom, router and hmr (7127299)

  ### @kikojs/router (minor)
  - make suite pass without --isolate by cleaning shared globals (4d67359)
  - strengthen behavior-focused suites and fix bugs they exposed (5fcc793)
  - **router**: loader/useLoaderData, head, 404 status and hydration data (6728b41)
  - resolve P0/P1 audit issues across signal, dom, router and hmr (7127299)

  ### @kikojs/signal (minor)
  - strengthen behavior-focused suites and fix bugs they exposed (5fcc793)
  - **router**: loader/useLoaderData, head, 404 status and hydration data (6728b41)
  - resolve P0/P1 audit issues across signal, dom, router and hmr (7127299)

## 0.1.3

### Patch Changes

- ### @kikojs/dom (patch)
  - **test**: silence happy-dom warnings, capture expected diagnostics, fix Style fragment-root false warning (1d76737)
  - **dom**: evaluate SSR components lazily in document order to align signal restore (8324d0a)
  - **test**: make lifecycle tests NODE_ENV-independent and unify test scripts (3ed127d)

  ### @kikojs/hmr (patch)
  - **test**: silence happy-dom warnings, capture expected diagnostics, fix Style fragment-root false warning (1d76737)
  - **test**: make lifecycle tests NODE_ENV-independent and unify test scripts (3ed127d)

  ### @kikojs/router (patch)
  - **test**: silence happy-dom warnings, capture expected diagnostics, fix Style fragment-root false warning (1d76737)
  - **test**: make lifecycle tests NODE_ENV-independent and unify test scripts (3ed127d)

  ### @kikojs/signal (patch)
  - **test**: make lifecycle tests NODE_ENV-independent and unify test scripts (3ed127d)

## 0.1.2

### Patch Changes

- ### @kikojs/hmr (minor)
  - **hmr**: derive dom's @kikojs/hmr peer range from the hmr version (b938d4a)
  - **deps,hmr,signal**: peer signal-polyfill singleton check, drop dom→hmr runtime dep, lazy oxc-parser (5c6ec53)
  - **dom,router**: add component lifecycle ownership for unmounts (959e7ed)
  - **hmr**: keep Bun SSE streams alive past Bun.serve idle timeout (bd735be)
  - **hmr**: cache-control policy for dev-server HTML/JS/CSS assets (0b3fc6f)
  - **hmr**: add dev cache bypass for GET requests and the HMR endpoint (c9237ef)

  ### @kikojs/dom (patch)
  - add upgrade notes for breaking changes since last release (2dfbc37)
  - **dom**: permanently dispose watcher bindings and preserve reused nodes (7e280ed)
  - **dom**: per-root HydrateContext, scope id alignment, mismatch recovery with onMismatch/recover (965ddaf)
  - **deps,hmr,signal**: peer signal-polyfill singleton check, drop dom→hmr runtime dep, lazy oxc-parser (5c6ec53)
  - **dom,router**: add component lifecycle ownership for unmounts (959e7ed)
  - **dom,router**: align SSR attribute names and router matching (bade871)

  ### @kikojs/router (patch)
  - add upgrade notes for breaking changes since last release (2dfbc37)
  - **deps,hmr,signal**: peer signal-polyfill singleton check, drop dom→hmr runtime dep, lazy oxc-parser (5c6ec53)
  - **dom,router**: add component lifecycle ownership for unmounts (959e7ed)
  - **dom,router**: align SSR attribute names and router matching (bade871)

  ### @kikojs/signal (patch)
  - add upgrade notes for breaking changes since last release (2dfbc37)
  - **deps,hmr,signal**: peer signal-polyfill singleton check, drop dom→hmr runtime dep, lazy oxc-parser (5c6ec53)
  - **dom,router**: add component lifecycle ownership for unmounts (959e7ed)

## 0.1.1

### Patch Changes

- ### @kikojs/dom (patch)
  - **dom**: prune snapshot-registry hot path; fix stale host after re-flip (07ac897)
  - **dom**: patch stale branch snapshots on nested control-flow swaps (10ebc96)
  - **release**: build in-repo deps before each package's publish build (557fcf5)

  ### @kikojs/hmr (patch)
  - **hmr**: drop workspace: prefix from @kikojs/dom devDependency (1cd107e)
  - **release**: build in-repo deps before each package's publish build (557fcf5)

  ### @kikojs/router (patch)
  - **release**: build in-repo deps before each package's publish build (557fcf5)

  ### @kikojs/signal (patch)
  - **release**: build in-repo deps before each package's publish build (557fcf5)

## 0.1.0

### Minor Changes

- ### @kikojs/dom (minor)
  - hoist common devDependencies to workspace root (e046397)
  - **dom**: single-source SSR control flow; tighten signal-state API (8952f00)
  - **dom**: gate signal-state lossless scan on NODE_ENV, drop setSignalStateDebug (9f3de1e)
  - **dom**: signal-state JSON contract + debug-gated lossless gate + DI codec (47ca550)
  - **dom**: version the signal-state payload and harden its edges (55683fe)
  - **dom**: harden SSR streaming and attribute serialization (aeaf51a)
  - **dom**: skip redundant branch swaps; DX: hydrate strict mode + diagnostic context (cb497d7)
  - **dom**: request-scoped SSR isolation via withSSRScope (64812b7)
  - **dom**: close two leak paths found in post-refactor audit (a0f5f53)
  - **dom**: detect signal restore mismatch, warn on streamed scoped Style (35c0a76)
  - **dom**: retain and clean cached branches in hydrated Show/Suspend/ErrorBoundary (2fe148e)

  ### @kikojs/router (minor)
  - hoist common devDependencies to workspace root (e046397)
  - remove deprecated derived() alias and getActiveRouter() alias (72ee3e8)

  ### @kikojs/signal (minor)
  - hoist common devDependencies to workspace root (e046397)
  - remove deprecated derived() alias and getActiveRouter() alias (72ee3e8)

## 0.0.7

### Patch Changes

- ### @kikojs/dom (patch)
  - remove dead code and speculative API, fix docs drift (dcc7cf6)

  ### @kikojs/router (patch)
  - remove dead code and speculative API, fix docs drift (dcc7cf6)

  ### @kikojs/signal (patch)
  - remove dead code and speculative API, fix docs drift (dcc7cf6)

## 0.0.6

### Patch Changes

- 78f7e8e: Add streaming SSR (`renderToStream`), signal serialization for SSR→hydration state transfer, `<style nonce>` support, and fragment root scope warning
