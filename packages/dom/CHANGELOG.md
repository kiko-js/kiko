# @kikojs/dom

## 0.8.0

### Minor Changes

- - **signal,dom**: add keyed SSR signal restore for async and reordered signals (7113b04)
  - **dom**: align client/SSR semantics and async Suspense/ErrorBoundary (4d4a443)

## 0.7.0

### Patch Changes

- Updated dependencies
  - @kikojs/hmr@0.5.0

## 0.6.0

### Minor Changes

- sync skills and docs with latest design (2e9f01f)
- resolve AI-ergonomics audit issues across signal, dom, router and docs (23b5d69)

### Patch Changes

- Updated dependencies
  - @kikojs/hmr@0.4.0

## 0.5.2

### Patch Changes

- **dom**: pre-attach rejection handlers in lazy concurrent-failure case (9588728)
- make suite pass without --isolate by cleaning shared globals (4d67359)
- strengthen behavior-focused suites and fix bugs they exposed (5fcc793)
- **dom**: sync empty inner snapshot on fill so outer Show cleans it (e851d61)
- resolve P0/P1 audit issues across signal, dom, router and hmr (7127299)

- Updated dependencies
  - @kikojs/hmr@0.3.2

## 0.5.1

### Patch Changes

- **test**: silence happy-dom warnings, capture expected diagnostics, fix Style fragment-root false warning (1d76737)
- **dom**: evaluate SSR components lazily in document order to align signal restore (8324d0a)
- **test**: make lifecycle tests NODE_ENV-independent and unify test scripts (3ed127d)

- Updated dependencies
  - @kikojs/hmr@0.3.1

## 0.5.0

### Patch Changes

- add upgrade notes for breaking changes since last release (2dfbc37)
- **dom**: permanently dispose watcher bindings and preserve reused nodes (7e280ed)
- **dom**: per-root HydrateContext, scope id alignment, mismatch recovery with onMismatch/recover (965ddaf)
- **deps,hmr,signal**: peer signal-polyfill singleton check, drop dom→hmr runtime dep, lazy oxc-parser (5c6ec53)
- **dom,router**: add component lifecycle ownership for unmounts (959e7ed)
- **dom,router**: align SSR attribute names and router matching (bade871)

- Updated dependencies
  - @kikojs/hmr@0.3.0

## 0.4.5

### Patch Changes

- **dom**: keep DocumentFragment out of branch/entry snapshots (4fd33dc)

## 0.4.4

### Patch Changes

- **dom**: prune snapshot-registry hot path; fix stale host after re-flip (07ac897)
- **dom**: patch stale branch snapshots on nested control-flow swaps (10ebc96)
- **release**: build in-repo deps before each package's publish build (557fcf5)

- Updated dependencies
  - @kikojs/hmr@0.2.1

## 0.4.3

### Patch Changes

- **dom**: 水合期跳过 HMR 节点/信号接管，修复栈溢出与快照丢失 (1322c67)
- **dom**: strip HMR hooks from production builds (e3872b6)

- Updated dependencies
  - @kikojs/hmr@0.2.0

## 0.4.2

### Patch Changes

- **dom**: share SSR bridge across duplicate module copies (c0a6397)

## 0.4.1

### Patch Changes

- use plain semver ranges for published runtime workspace deps (a9c6fa2)

- Updated dependencies [1638d47]
  - @kikojs/hmr@0.1.0

## 0.4.0

### Minor Changes

- point build configs at built declarations for cross-package imports (816bbcd)
- **dom**: bare NoSSR children, inspectable lazy placeholders, conditional-rendering docs (ea52fea)

### Patch Changes

- @kikojs/hmr@0.0.1

## 0.3.0

### Minor Changes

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

## 0.2.0

### Minor Changes

- **dom**: share For reconcile engine, Suspend settle, and marker spellings (be450b8)
- refresh stale comments after lazy materialization (c3af34e)
- **dom**: lazy component materialization as default, For defaults to identity keying (8633aae)
- **router**: support hydration, add router.ready, fix unmount cleanup (0db678a)
- **dom**: remove createContext/useContext (c27fae8)

## 0.1.1

### Patch Changes

- remove dead code and speculative API, fix docs drift (dcc7cf6)

## 0.1.0

### Minor Changes

- upgrade happy-dom to v20.14.0 (b3bc8b1)
- **dom**: export hydrateWithState from @kikojs/dom (8c7cf5b)
- **dom**: export renderToFragment from @kikojs/dom/server (59c0cc2)
- **dom**: warn when <Style> is at fragment root (no ancestor to scope) (64393ac)
- **dom**: <style nonce> support in SSR and streaming SSR (ec7a94d)
- **dom**: signal serialization for SSR→hydration state transfer (720e1f4)
- **dom**: streaming SSR via renderToStream for lower TTFB (07b69e8)
- SSR raw-text serialization, hydration mismatch detection, router SSR safety (fb1b2d4)

- 78f7e8e: Add streaming SSR (`renderToStream`), signal serialization for SSR→hydration state transfer, `<style nonce>` support, and fragment root scope warning
