# @kikojs/router

## 0.6.1

### Patch Changes

- @kikojs/dom@0.7.0

## 0.6.0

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

### Patch Changes

- Updated dependencies
  - @kikojs/dom@0.6.0
  - @kikojs/signal@0.3.0

## 0.5.0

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

### Patch Changes

- Updated dependencies
  - @kikojs/dom@0.5.2
  - @kikojs/signal@0.2.0

## 0.4.5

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

- Updated dependencies
  - @kikojs/dom@0.5.1
  - @kikojs/signal@0.1.3

## 0.4.4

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

- Updated dependencies
  - @kikojs/dom@0.5.0
  - @kikojs/signal@0.1.2

## 0.4.3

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

- Updated dependencies
  - @kikojs/dom@0.4.4
  - @kikojs/signal@0.1.1

## 0.4.2

### Patch Changes

- ### @kikojs/router (patch)
  - **router**: Link 客户端分支走 jsx 追加 children，修复信号子节点渲染成 [object Object] (9fbdd60)
  - **router**: Outlet 换入时用 toNodes 解包 lazy 组件，修复 HMR 下路由切换空白 (4f46eb7)

  ### @kikojs/dom (patch)
  - **dom**: 水合期跳过 HMR 节点/信号接管，修复栈溢出与快照丢失 (1322c67)
  - **dom**: strip HMR hooks from production builds (e3872b6)

  ### @kikojs/hmr (minor)
  - **hmr**: stop rewriting non-project sources and drop afterUpdate glue (a2ada46)
  - **hmr**: split shared core from Bun/Node integrations (87c23ae)
  - **hmr**: standalone /hmr endpoint with SSE/WS and Bun fetch adapter (9d9829d)

- Updated dependencies
  - @kikojs/dom@0.4.3

## 0.4.1

### Patch Changes

- ### @kikojs/dom (patch)
  - use plain semver ranges for published runtime workspace deps (a9c6fa2)

  ### @kikojs/router (patch)
  - use plain semver ranges for published runtime workspace deps (a9c6fa2)

- Updated dependencies
  - @kikojs/dom@0.4.1

## 0.4.0

### Minor Changes

- ### @kikojs/dom (minor)
  - point build configs at built declarations for cross-package imports (816bbcd)
  - **dom**: bare NoSSR children, inspectable lazy placeholders, conditional-rendering docs (ea52fea)

  ### @kikojs/router (minor)
  - point build configs at built declarations for cross-package imports (816bbcd)
  - **router**: document memory mode as first-class RouteMode (a019828)
  - **router**: memory history mode as first-class RouteMode (f9e6e68)

### Patch Changes

- Updated dependencies
  - @kikojs/dom@0.4.0

## 0.3.0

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

### Patch Changes

- Updated dependencies
  - @kikojs/dom@0.3.0
  - @kikojs/signal@0.1.0

## 0.2.0

### Minor Changes

- ### @kikojs/dom (minor)
  - **dom**: share For reconcile engine, Suspend settle, and marker spellings (be450b8)
  - refresh stale comments after lazy materialization (c3af34e)
  - **dom**: lazy component materialization as default, For defaults to identity keying (8633aae)
  - **router**: support hydration, add router.ready, fix unmount cleanup (0db678a)
  - **dom**: remove createContext/useContext (c27fae8)

  ### @kikojs/router (minor)
  - refresh stale comments after lazy materialization (c3af34e)
  - **dom**: lazy component materialization as default, For defaults to identity keying (8633aae)
  - **router**: scope implicit router injection with render frames (79eab02)
  - **router**: support hydration, add router.ready, fix unmount cleanup (0db678a)
  - **router**: isolate SSR router resolution per request with withSSRRouter (e2e3ff3)

### Patch Changes

- Updated dependencies
  - @kikojs/dom@0.2.0

## 0.1.1

### Patch Changes

- ### @kikojs/dom (patch)
  - remove dead code and speculative API, fix docs drift (dcc7cf6)

  ### @kikojs/router (patch)
  - remove dead code and speculative API, fix docs drift (dcc7cf6)

  ### @kikojs/signal (patch)
  - remove dead code and speculative API, fix docs drift (dcc7cf6)

- Updated dependencies
  - @kikojs/dom@0.1.1
  - @kikojs/signal@0.0.7

## 0.1.0

### Minor Changes

- ### @kikojs/router (minor)
  - pin bun version and isolate test files (8379be4)
  - upgrade happy-dom to v20.14.0 (b3bc8b1)
  - SSR raw-text serialization, hydration mismatch detection, router SSR safety (fb1b2d4)

  ### @kikojs/dom (minor)
  - upgrade happy-dom to v20.14.0 (b3bc8b1)
  - **dom**: export hydrateWithState from @kikojs/dom (8c7cf5b)
  - **dom**: export renderToFragment from @kikojs/dom/server (59c0cc2)
  - **dom**: warn when <Style> is at fragment root (no ancestor to scope) (64393ac)
  - **dom**: <style nonce> support in SSR and streaming SSR (ec7a94d)
  - **dom**: signal serialization for SSR→hydration state transfer (720e1f4)
  - **dom**: streaming SSR via renderToStream for lower TTFB (07b69e8)
  - SSR raw-text serialization, hydration mismatch detection, router SSR safety (fb1b2d4)

### Patch Changes

- Updated dependencies
- Updated dependencies [78f7e8e]
  - @kikojs/dom@0.1.0
  - @kikojs/signal@0.0.6
