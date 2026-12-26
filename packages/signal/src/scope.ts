/**
 * Per-effect cleanup scope.
 *
 * `effect()` establishes a scope while its callback runs; `onCleanup(fn)`
 * registers `fn` into the currently active scope. Cleanups run in reverse
 * registration order before the next effect run and on disposal.
 */

import { getCurrentOwner } from "./owner"
import { reportError } from "./report"

export type CleanupFn = () => void

let currentScope: CleanupFn[] | null = null
// computed 求值期间禁止把 onCleanup 泄漏到外层 effect / 组件 owner
let scopeSuppressed = 0
// 清理回调执行期间禁止 onCleanup 注册到任何作用域（含外层 owner）：清理中
// 再注册的清理应当随当前清理一起释放，而不是挂到错误的生命周期上。
// 计数器支持嵌套清理（外层 cleanup 里释放内层 effect，内层再 flushScope）。
let flushing = 0

/**
 * Register a cleanup callback for the currently running effect. Outside an
 * effect, registers with the active component owner (if any), so component-body
 * `onCleanup` runs when the component subtree is torn down. No-op outside both.
 */
export function onCleanup(fn: CleanupFn): void {
  if (flushing > 0) return
  if (currentScope !== null) {
    currentScope.push(fn)
    return
  }
  if (scopeSuppressed > 0) return
  getCurrentOwner()?.add(fn)
}

/** Returns the active cleanup scope, or `null` outside an effect. */
export function getCurrentScope(): CleanupFn[] | null {
  return currentScope
}

/**
 * Run `fn` with no active cleanup scope, returning whatever `fn` returns.
 * Used by `computed()` so `onCleanup` calls inside a computed do not leak into
 * an enclosing effect scope.
 */
export function runWithoutScope<T>(fn: () => T): T {
  const prev = currentScope
  currentScope = null
  scopeSuppressed++
  try {
    return fn()
  } finally {
    scopeSuppressed--
    currentScope = prev
  }
}

/**
 * Run `fn` with `scope` as the active cleanup scope, returning whatever `fn`
 * returns. Restores the previous scope on exit. Used by `effect()`.
 */
export function runInScope<T>(scope: CleanupFn[], fn: () => T): T {
  const prev = currentScope
  currentScope = scope
  try {
    return fn()
  } finally {
    currentScope = prev
  }
}

/**
 * Run all cleanups in `scope` (reverse order), clearing the scope. A throwing
 * cleanup is reported through the host error hook and must not abort the rest.
 */
export function flushScope(scope: CleanupFn[]): void {
  flushing++
  try {
    while (scope.length > 0) {
      const fn = scope.pop()!
      try {
        fn()
      } catch (err) {
        reportError(err)
      }
    }
  } finally {
    flushing--
  }
}
