# @kikojs/signal

## 0.4.0

### Minor Changes

- - **signal,dom**: add keyed SSR signal restore for async and reordered signals (7113b04)
  - **signal**: fail fast on unsupported store terminal access and delete (5f7e8f5)

## 0.3.0

### Minor Changes

- sync skills and docs with latest design (2e9f01f)
- resolve AI-ergonomics audit issues across signal, dom, router and docs (23b5d69)

## 0.2.0

### Minor Changes

- strengthen behavior-focused suites and fix bugs they exposed (5fcc793)
- **router**: loader/useLoaderData, head, 404 status and hydration data (6728b41)
- resolve P0/P1 audit issues across signal, dom, router and hmr (7127299)

## 0.1.3

### Patch Changes

- **test**: make lifecycle tests NODE_ENV-independent and unify test scripts (3ed127d)

## 0.1.2

### Patch Changes

- add upgrade notes for breaking changes since last release (2dfbc37)
- **deps,hmr,signal**: peer signal-polyfill singleton check, drop dom→hmr runtime dep, lazy oxc-parser (5c6ec53)
- **dom,router**: add component lifecycle ownership for unmounts (959e7ed)

## 0.1.1

### Patch Changes

- **release**: build in-repo deps before each package's publish build (557fcf5)

## 0.1.0

### Minor Changes

- hoist common devDependencies to workspace root (e046397)
- remove deprecated derived() alias and getActiveRouter() alias (72ee3e8)

## 0.0.7

### Patch Changes

- remove dead code and speculative API, fix docs drift (dcc7cf6)

## 0.0.6

### Patch Changes

- 78f7e8e: Add streaming SSR (`renderToStream`), signal serialization for SSR→hydration state transfer, `<style nonce>` support, and fragment root scope warning
