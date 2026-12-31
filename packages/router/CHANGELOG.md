# @kikojs/router

## 0.7.0

### Minor Changes

- - **router**: add actions, navigation state, error components, invalidation and prefetch (0b56dd4)

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @kikojs/dom@0.8.0
  - @kikojs/signal@0.4.0

## 0.6.1

### Patch Changes

- @kikojs/dom@0.7.0

## 0.6.0

### Minor Changes

- sync skills and docs with latest design (2e9f01f)
- resolve AI-ergonomics audit issues across signal, dom, router and docs (23b5d69)

### Patch Changes

- Updated dependencies
  - @kikojs/dom@0.6.0
  - @kikojs/signal@0.3.0

## 0.5.0

### Minor Changes

- make suite pass without --isolate by cleaning shared globals (4d67359)
- strengthen behavior-focused suites and fix bugs they exposed (5fcc793)
- **router**: loader/useLoaderData, head, 404 status and hydration data (6728b41)
- resolve P0/P1 audit issues across signal, dom, router and hmr (7127299)

### Patch Changes

- Updated dependencies
  - @kikojs/dom@0.5.2
  - @kikojs/signal@0.2.0

## 0.4.5

### Patch Changes

- **test**: silence happy-dom warnings, capture expected diagnostics, fix Style fragment-root false warning (1d76737)
- **test**: make lifecycle tests NODE_ENV-independent and unify test scripts (3ed127d)

- Updated dependencies
  - @kikojs/dom@0.5.1
  - @kikojs/signal@0.1.3

## 0.4.4

### Patch Changes

- add upgrade notes for breaking changes since last release (2dfbc37)
- **deps,hmr,signal**: peer signal-polyfill singleton check, drop dom→hmr runtime dep, lazy oxc-parser (5c6ec53)
- **dom,router**: add component lifecycle ownership for unmounts (959e7ed)
- **dom,router**: align SSR attribute names and router matching (bade871)

- Updated dependencies
  - @kikojs/dom@0.5.0
  - @kikojs/signal@0.1.2

## 0.4.3

### Patch Changes

- **release**: build in-repo deps before each package's publish build (557fcf5)

- Updated dependencies
  - @kikojs/dom@0.4.4
  - @kikojs/signal@0.1.1

## 0.4.2

### Patch Changes

- **router**: Link 客户端分支走 jsx 追加 children，修复信号子节点渲染成 [object Object] (9fbdd60)
- **router**: Outlet 换入时用 toNodes 解包 lazy 组件，修复 HMR 下路由切换空白 (4f46eb7)

- Updated dependencies
  - @kikojs/dom@0.4.3

## 0.4.1

### Patch Changes

- use plain semver ranges for published runtime workspace deps (a9c6fa2)

- Updated dependencies
  - @kikojs/dom@0.4.1

## 0.4.0

### Minor Changes

- point build configs at built declarations for cross-package imports (816bbcd)
- **router**: document memory mode as first-class RouteMode (a019828)
- **router**: memory history mode as first-class RouteMode (f9e6e68)

### Patch Changes

- Updated dependencies
  - @kikojs/dom@0.4.0

## 0.3.0

### Minor Changes

- hoist common devDependencies to workspace root (e046397)
- remove deprecated derived() alias and getActiveRouter() alias (72ee3e8)

### Patch Changes

- Updated dependencies
  - @kikojs/dom@0.3.0
  - @kikojs/signal@0.1.0

## 0.2.0

### Minor Changes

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

- remove dead code and speculative API, fix docs drift (dcc7cf6)

- Updated dependencies
  - @kikojs/dom@0.1.1
  - @kikojs/signal@0.0.7

## 0.1.0

### Minor Changes

- pin bun version and isolate test files (8379be4)
- upgrade happy-dom to v20.14.0 (b3bc8b1)
- SSR raw-text serialization, hydration mismatch detection, router SSR safety (fb1b2d4)

### Patch Changes

- Updated dependencies
- Updated dependencies [78f7e8e]
  - @kikojs/dom@0.1.0
  - @kikojs/signal@0.0.6
