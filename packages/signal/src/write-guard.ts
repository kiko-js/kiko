import { Signal } from "signal-polyfill"

/**
 * Shared write-permission guard for signal writes that happen outside of the
 * plain `Signal.State.prototype.set` path (notably store writes).
 *
 * `signal-polyfill` only checks the *active consumer*'s
 * `consumerAllowSignalWrites` flag, and it does so before mutating anything.
 * Store writes commit a new root and then notify each trie signal, so a write
 * rejected halfway through the notification loop would leave the root and the
 * path signals inconsistent. Probing the polyfill's own permission check with
 * a throwaway state (writing its current value is a no-op when allowed) lets
 * us fail *before* committing anything, and keeps cold/hot computed paths
 * behaving identically.
 *
 * The explicit `computedDepth` marker additionally covers writes made inside
 * `untrack()` (or any other path that temporarily clears the active consumer)
 * while a kiko `computed()` body is still running.
 */

export const WRITE_GUARD_MESSAGE = "Signal writes are not allowed inside a computed"

/** Error raised when a write is rejected by the computed/watcher write guard. */
export class SignalWriteError extends Error {
  constructor(cause?: unknown) {
    super(WRITE_GUARD_MESSAGE, cause === undefined ? undefined : { cause })
    this.name = "SignalWriteError"
  }
}

let computedDepth = 0

/** Run `fn` while marking the current call stack as being inside a kiko computed. */
export function runInComputed<T>(fn: () => T): T {
  computedDepth++
  try {
    return fn()
  } finally {
    computedDepth--
  }
}

// Probe state: writing the value it already holds never notifies anyone, but
// signal-polyfill still runs its write-permission checks first.
const probe = new Signal.State(0)
const probeValue = 0

/**
 * Throw if the current execution context forbids signal writes. Never mutates
 * any user-visible state.
 */
export function assertSignalWriteAllowed(): void {
  if (computedDepth > 0) {
    throw new SignalWriteError()
  }
  try {
    probe.set(probeValue)
  } catch (err) {
    if (err instanceof Error && err.message === "") {
      throw new SignalWriteError(err)
    }
    // e.g. "Writes to signals not permitted during Watcher callback"
    throw err
  }
}

/**
 * `signal-polyfill` throws a bare `Error()` (empty message) when its native
 * write guard rejects a write. Distinguish that from a user-thrown empty-message
 * error by checking the stack for the polyfill's guard frames. When the stack
 * is unavailable we conservatively do not wrap the error.
 *
 * Only the *innermost* frame counts: a user error thrown inside a computed body
 * still has polyfill frames further down the stack (`producerRecomputeValue`),
 * so matching "signal-polyfill" anywhere would misclassify every empty-message
 * user error as the write guard. The native guard error is thrown *from* the
 * polyfill's own `defaultThrowError` / `throwInvalidWriteToSignalError`, so its
 * top frame is in the polyfill module.
 */
export function isNativeSignalWriteGuardError(err: unknown): boolean {
  if (!(err instanceof Error) || err.message !== "") return false
  const stack = err.stack
  if (typeof stack !== "string") return false
  const topFrame = stack
    .split("\n")
    .map(line => line.trim())
    .find(line => line.startsWith("at "))
  if (topFrame === undefined) return false
  return (
    topFrame.includes("throwInvalidWriteToSignalError") ||
    topFrame.includes("defaultThrowError") ||
    topFrame.includes("signal-polyfill")
  )
}
