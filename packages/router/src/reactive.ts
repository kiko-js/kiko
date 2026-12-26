import type { Signal } from "signal-polyfill"
import type { ReactiveSnapshot } from "./types"

export type { ReactiveSnapshot }

function isObjectLike(value: unknown): value is Record<PropertyKey, unknown> {
  return (typeof value === "object" && value !== null) || typeof value === "function"
}

/**
 * 把信号包装成响应式快照：可直接调用、读 `.get()`，或直接访问字段
 * （`useParams().id`）。字段读取在访问时求值，因此放进 `computed` / effect
 * 或模板绑定即可响应后续变化。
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
