# @kikojs/hmr

## 0.5.0

### Minor Changes

- **hmr**: add Vite plugin integration (a8afb5f)
- **deps**: add Vite and Tailwind dev dependencies (246366b)

## 0.4.0

### Minor Changes

- resolve AI-ergonomics audit issues across signal, dom, router and docs (23b5d69)

## 0.3.2

### Patch Changes

- make suite pass without --isolate by cleaning shared globals (4d67359)
- strengthen behavior-focused suites and fix bugs they exposed (5fcc793)
- resolve P0/P1 audit issues across signal, dom, router and hmr (7127299)

## 0.3.1

### Patch Changes

- **test**: silence happy-dom warnings, capture expected diagnostics, fix Style fragment-root false warning (1d76737)
- **test**: make lifecycle tests NODE_ENV-independent and unify test scripts (3ed127d)

## 0.3.0

### Minor Changes

- **hmr**: derive dom's @kikojs/hmr peer range from the hmr version (b938d4a)
- **deps,hmr,signal**: peer signal-polyfill singleton check, drop dom→hmr runtime dep, lazy oxc-parser (5c6ec53)
- **dom,router**: add component lifecycle ownership for unmounts (959e7ed)
- **hmr**: keep Bun SSE streams alive past Bun.serve idle timeout (bd735be)
- **hmr**: cache-control policy for dev-server HTML/JS/CSS assets (0b3fc6f)
- **hmr**: add dev cache bypass for GET requests and the HMR endpoint (c9237ef)

## 0.2.1

### Patch Changes

- **hmr**: drop workspace: prefix from @kikojs/dom devDependency (1cd107e)
- **release**: build in-repo deps before each package's publish build (557fcf5)

## 0.2.0

### Minor Changes

- **hmr**: stop rewriting non-project sources and drop afterUpdate glue (a2ada46)
- **hmr**: split shared core from Bun/Node integrations (87c23ae)
- **hmr**: standalone /hmr endpoint with SSE/WS and Bun fetch adapter (9d9829d)

## 0.1.0

### Minor Changes

- 1638d47: Initial release: renderer-agnostic HMR runtime (single-instance registry) plus the Bun adapter plugin (`@kikojs/hmr/bun`) with Vite-style `import.meta.hot` support.
