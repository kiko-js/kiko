/**
 * `@kikojs/testing`：kiko 的无头测试套件。
 *
 * - `createTestDOM` / `installTestDOM` / `cleanupTestDOM`：自动安装 happy-dom 全局
 * - `mount`：客户端 `render` + 查询/卸载句柄
 * - `renderHTML`：SSR 字符串渲染（`renderToPage` / `renderToFragment`）与 marker 归一化
 * - `hydrateStrict`：严格水合，收集 DOM 失配与信号恢复失配并结构化抛错
 * - `tick` / `flush` / `waitFor` / `waitForText`：等待微任务与轮询
 * - `fireEvent`：按事件类型选择构造器并派发
 *
 * 导入本入口会立即（幂等地）安装一次测试 DOM，因此模块顶层的急切 JSX（`mount(<div />)`）
 * 也能直接使用；`mount` / `hydrateStrict` 仍会在需要时再次确保安装（例如 cleanup 之后）。
 */
import { installTestDOM } from "./dom"

export {
  cleanupTestDOM,
  createTestDOM,
  ensureTestDOM,
  installTestDOM,
  isTestDOMInstalled,
} from "./dom"
export type { TestDOMHandle, TestDOMOptions } from "./dom"

export { mount } from "./mount"
export type { MountOptions, MountRenderable, TestHandle } from "./mount"

export { normalizeMarkers } from "./markers"
export { renderHTML } from "./ssr"
export type { RenderHTMLOptions, RenderHTMLResult, SSRMode } from "./ssr"

export { HydrateStrictError, hydrateStrict } from "./hydrate-strict"
export type {
  HydrateStrictMismatch,
  HydrateStrictMismatchKind,
  HydrateStrictOptions,
  HydrateStrictResult,
} from "./hydrate-strict"

export { flush, tick, waitFor, waitForText } from "./async"
export type { TextTarget, WaitForMessage, WaitForOptions, WaitForTextOptions } from "./async"

export { fireEvent } from "./events"
export type { FireEventInit } from "./events"

// 导入入口即安装（幂等）；见模块顶部说明。
installTestDOM()
