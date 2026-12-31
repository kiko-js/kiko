/**
 * bun:test preload 入口：`import "@kikojs/testing/setup"` 即安装 happy-dom。
 *
 * 也可在自己的 `test/setup.ts` 里显式调用 `installTestDOM()`。
 */
import { installTestDOM } from "./dom"

installTestDOM()
