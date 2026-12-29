import type { Signal } from "signal-polyfill"
import type { ReactiveSnapshot } from "./types"

export type { ReactiveSnapshot }

/**
 * Shared reactive-node brand. `Symbol.for` keeps it identical to
 * `@kikojs/signal`'s / `@kikojs/dom`'s brand even when packages are built or
 * loaded independently: `isSignal()` recognises branded wrappers and watchers
 * normalise them (`.signal`, or a computed around `.get()`) before subscribing.
 */
const REACTIVE_NODE_BRAND: unique symbol = Symbol.for("kiko.reactive-node")

function isObjectLike(value: unknown): value is Record<PropertyKey, unknown> {
  return (typeof value === "object" && value !== null) || typeof value === "function"
}

/**
 * 把信号包装成响应式快照：可直接调用 `snapshot()`、读 `.get()`，或直接访问
 * 字段（`useParams().id`）。快照带有共享响应式节点品牌
 * `Symbol.for("kiko.reactive-node")`，因此可直接作为 `Show when`、`For each`、
 * JSX 子节点等响应式来源；watcher 会把它规范化为
 * `computed(() => snapshot.get())` 再订阅。
 *
 * 响应式读取规则（重要）：
 * - 调用 `snapshot()` 或 `snapshot.get()` 会读取底层信号；在 `computed` /
 *   `effect` / `watch` 内部读取，或把整个快照作为 JSX 子节点绑定
 *   （`{snapshot}`）时会自动追踪，变化后重新求值。
 * - 字段访问 `snapshot.id` 只返回**当前**快照值（point-in-time），本身不会建立
 *   响应式依赖：在组件体或事件处理器里存进变量后不会随导航更新，直接写进
 *   JSX 文本也一样。
 * - 需要响应式地读取字段时，把字段访问放进 `computed`：
 *   `const id = computed(() => useParams().id)`（effect 内访问
 *   `useParams().id` 同样会被追踪，因为字段读取会调用底层信号的 `.get()`）。
 *
 * 品牌符号在 `get` 陷阱中先于快照求值短路返回：`isSignal()` / 节点探测读取
 * 品牌时不会读取当前值，也不会意外建立依赖。
 *
 * Proxy 陷阱对 null / 原始值安全（未命中 useMatch 返回 null、params 为空对象
 * 等），并实现 `ownKeys` / `getOwnPropertyDescriptor` 让 `Object.keys`、对象
 * 展开、`JSON.stringify` 等内省操作按当前快照值工作。
 */
export function toReactive<T>(signal: Signal.State<T> | Signal.Computed<T>): ReactiveSnapshot<T> {
  const accessor = (() => signal.get()) as unknown as ReactiveSnapshot<T>
  return new Proxy(accessor, {
    apply: () => signal.get(),
    get: (target, prop, receiver) => {
      // 品牌必须在求值快照之前返回：探测品牌不应读取底层信号（否则会建立
      // 依赖，并把 symbol 当字段查当前值）。
      if (prop === REACTIVE_NODE_BRAND) return true
      if (prop === "get") return () => signal.get()
      if (prop === "then" || prop === "catch" || prop === "finally") return undefined
      // 代理目标本身是函数：JSON.stringify 对函数返回 undefined，必须提供
      // toJSON 才能序列化出当前快照值（`JSON.stringify(useParams())`）。
      if (prop === "toJSON") return () => signal.get()
      const value = signal.get()
      if (isObjectLike(value)) {
        const field = Reflect.get(value, prop, value)
        if (field !== undefined || prop in value) return field
      }
      // 目标本身是函数（访问器）：`name` / `length` 等回落到访问器自身。
      return Reflect.get(target, prop, receiver)
    },
    has: (_target, prop) => {
      if (prop === REACTIVE_NODE_BRAND) return true
      if (prop === "get") return true
      const value = signal.get()
      return isObjectLike(value) && prop in value
    },
    ownKeys: target => {
      const keys = new Set<PropertyKey>(Reflect.ownKeys(target))
      const value = signal.get()
      if (isObjectLike(value)) {
        for (const key of Reflect.ownKeys(value)) keys.add(key)
      }
      return [...keys] as Array<string | symbol>
    },
    getOwnPropertyDescriptor: (target, prop) => {
      const value = signal.get()
      if (isObjectLike(value)) {
        const descriptor = Reflect.getOwnPropertyDescriptor(value, prop)
        if (descriptor) {
          // 代理目标必须是可配置的：把快照字段统一报告为可配置数据属性。
          return { ...descriptor, configurable: true }
        }
      }
      return Reflect.getOwnPropertyDescriptor(target, prop)
    },
  })
}
