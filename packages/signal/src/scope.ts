/**
 * Per-effect cleanup scope.
 *
 * `effect()` establishes a scope while its callback runs; `onCleanup(fn)`
 * registers `fn` into the currently active scope. Cleanups run in reverse
 * registration order before the next effect run and on disposal.
 */

import { getCurrentOwner } from "./owner"

export type CleanupFn = () => void

let currentScope: CleanupFn[] | null = null
// computed 求值期间禁止把 onCleanup 泄漏到外层 effect / 组件 owner
let scopeSuppressed = 0

/**
 * Register a cleanup callback for the currently running effect. Outside an
 * effect, registers with the active component owner (if any), so component-body
 * `onCleanup` runs when the component subtree is torn down. No-op outside both.
 */
export function onCleanup(fn: CleanupFn): void {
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

/** Run all cleanups in `scope` (reverse order), clearing the scope. Swallows errors. */
export function flushScope(scope: CleanupFn[]): void {
  while (scope.length > 0) {
    const fn = scope.pop()!
    try {
      fn()
    } catch {
      // A single cleanup failure must not abort the rest.
    }
  }
}
