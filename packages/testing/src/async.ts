import type { TestHandle } from "./mount"

/**
 * 刷新微任务与 DOM watcher，让信号更新后的 DOM 生效。
 *
 * kiko 的 watcher 在 `signal.set()` 后经 `Signal.subtle.Watcher` 回调 + `queueMicrotask`
 * 两个微任务轮次才写入 DOM；`tick` 连续让出多轮微任务，再让出一个宏任务
 *（`setTimeout(0)`）排空定时器 / onMount / 异步组件后续。
 */
export async function tick(rounds = 4): Promise<void> {
  const count = Math.max(1, Math.floor(rounds))
  for (let i = 0; i < count; i++) await Promise.resolve()
  await new Promise<void>(resolve => setTimeout(resolve, 0))
}

/** `tick` 的别名：刷新微任务 + DOM watcher。 */
export async function flush(rounds = 4): Promise<void> {
  await tick(rounds)
}

export type WaitForMessage = string | (() => string)

export interface WaitForOptions {
  /** 超时毫秒，默认 1000。 */
  timeout?: number
  /** 轮询间隔毫秒，默认 10。 */
  interval?: number
  /** 超时报错信息（字符串或惰性函数，惰性函数可读取最后一次轮询状态）。 */
  message?: WaitForMessage
}

/**
 * 轮询直到 `fn()` 返回真值，并返回该值。
 *
 * `fn` 抛错会被记录并在下一次轮询重试；超时后抛出 Error（带最后一次错误为
 * `cause`）。默认超时 1000ms，间隔 10ms。
 */
export async function waitFor<T>(
  fn: () => T | Promise<T>,
  options: WaitForOptions = {},
): Promise<NonNullable<T>> {
  const timeout = options.timeout ?? 1000
  const interval = options.interval ?? 10
  const startedAt = Date.now()
  let lastError: unknown
  for (;;) {
    try {
      const value = await fn()
      if (value) return value as NonNullable<T>
      lastError = undefined
    } catch (err) {
      lastError = err
    }
    const elapsed = Date.now() - startedAt
    if (elapsed >= timeout) {
      const configured = typeof options.message === "function" ? options.message() : options.message
      let message = configured ?? `waitFor timed out after ${timeout}ms`
      if (lastError !== undefined) {
        const detail = lastError instanceof Error ? lastError.message : String(lastError)
        message += `: ${detail}`
        throw new Error(message, { cause: lastError })
      }
      throw new Error(message)
    }
    const delay = Math.max(0, Math.min(interval, timeout - elapsed))
    await new Promise<void>(resolve => setTimeout(resolve, delay))
  }
}

export type TextTarget = TestHandle | Element | Document | DocumentFragment | (() => string)

function readText(target: TextTarget): string {
  if (typeof target === "function") return String(target())
  const maybeHandle = target as Partial<TestHandle>
  if (typeof maybeHandle.text === "function") return maybeHandle.text()
  return (target as Element | Document | DocumentFragment).textContent ?? ""
}

export interface WaitForTextOptions extends WaitForOptions {
  /** 严格相等（默认 false，按包含匹配）。对 RegExp 无效。 */
  exact?: boolean
}

/**
 * 轮询目标文本直到包含 `expected`（或匹配 RegExp / `exact` 时相等），
 * 返回匹配时的完整文本。目标可为 `mount`/`hydrateStrict` 句柄、元素、文档、
 * 片段，或返回文本的函数。
 */
export async function waitForText(
  target: TextTarget,
  expected: string | RegExp,
  options: WaitForTextOptions = {},
): Promise<string> {
  let lastText = ""
  const matches = (text: string): boolean => {
    lastText = text
    if (expected instanceof RegExp) {
      expected.lastIndex = 0
      return expected.test(text)
    }
    return options.exact === true ? text === expected : text.includes(expected)
  }
  const fallbackMessage = (): string => {
    const wanted = expected instanceof RegExp ? String(expected) : JSON.stringify(expected)
    return `waitForText timed out waiting for ${wanted}; last text: ${JSON.stringify(lastText)}`
  }
  const check = (): { text: string } | undefined => {
    const text = readText(target)
    return matches(text) ? { text } : undefined
  }
  const result = await waitFor(check, {
    ...options,
    message: options.message ?? fallbackMessage,
  })
  return result.text
}
