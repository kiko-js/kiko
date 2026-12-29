import { getCurrentOwner, runInOwner } from "./owner"
import { reportError } from "./signal"
import { getSSRRuntime } from "./ssr-mode"

/**
 * Run `fn` after the current synchronous render/insert stack, queued as a
 * microtask so the element is connected and its children are present.
 *
 * - No-op under SSR (`getSSRRuntime()` non-null): there is no live DOM to
 *   inspect or attach to.
 * - If the owning component/branch was disposed before the microtask runs,
 *   `fn` is skipped.
 * - Runs with the captured owner active again, so `effect` / `createResource`
 *   / `onCleanup` created inside `fn` belong to the same owner.
 * - If `fn` returns a cleanup function, it is registered on the owner and runs
 *   when that owner is disposed (node removal, branch swap, `render` dispose).
 * - Errors thrown by `fn` are reported through `reportError` (host
 *   `reportError`, falling back to `console.error`) instead of escaping the
 *   microtask.
 * - Without an owner context (for example top-level module code) `fn` still
 *   runs, but a returned cleanup has nowhere to be registered and is ignored.
 *
 * Use `ref` for synchronous work that must see the element during construction;
 * use `onMount` for work that needs the connected tree (measurement, focus,
 * subscriptions that should outlive the synchronous render stack).
 */
export function onMount(fn: () => void | (() => void)): void {
  if (getSSRRuntime() !== null) return
  const owner = getCurrentOwner()
  let ownerDisposed = false
  if (owner) {
    // `ComponentOwner` has no public "disposed" flag. A sentinel cleanup flips
    // this flag when the owner is torn down before the microtask runs; for an
    // already-disposed owner `owner.add` invokes the sentinel immediately,
    // which covers the late-call case too.
    owner.add(() => {
      ownerDisposed = true
    })
  }
  queueMicrotask(() => {
    if (ownerDisposed) return
    try {
      const cleanup = owner ? runInOwner(owner, fn) : fn()
      if (typeof cleanup === "function" && owner) owner.add(cleanup)
    } catch (err) {
      reportError(err)
    }
  })
}
