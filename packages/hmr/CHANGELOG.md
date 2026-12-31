# @kikojs/hmr

## 0.5.0

### Minor Changes

- ### @kikojs/hmr (minor)
  - **hmr**: add Vite plugin integration (a8afb5f)
  - **deps**: add Vite and Tailwind dev dependencies (246366b)

## 0.4.0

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

## 0.3.2

### Patch Changes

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

## 0.3.1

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

## 0.3.0

### Minor Changes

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

## 0.2.1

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

## 0.2.0

### Minor Changes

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

## 0.1.0

### Minor Changes

- 1638d47: Initial release: renderer-agnostic HMR runtime (single-instance registry) plus the Bun adapter plugin (`@kikojs/hmr/bun`) with Vite-style `import.meta.hot` support.
