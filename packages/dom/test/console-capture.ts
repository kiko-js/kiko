/** Capture console.error calls made during `run` without leaking them to test output. */
export function captureConsoleError<T>(run: () => T): { value: T; errors: string[] } {
  const errors: string[] = []
  const orig = console.error
  console.error = (m: unknown) => errors.push(String(m))
  try {
    return { value: run(), errors }
  } finally {
    console.error = orig
  }
}

/** Async variant for tests that await hydration before restoring the console. */
export async function captureConsoleErrorAsync<T>(
  run: () => Promise<T>,
): Promise<{ value: T; errors: string[] }> {
  const errors: string[] = []
  const orig = console.error
  console.error = (m: unknown) => errors.push(String(m))
  try {
    return { value: await run(), errors }
  } finally {
    console.error = orig
  }
}

/** Capture console.warn calls made during `run` without leaking them to test output. */
export function captureConsoleWarn<T>(run: () => T): { value: T; warnings: string[] } {
  const warnings: string[] = []
  const orig = console.warn
  console.warn = (m: unknown) => warnings.push(String(m))
  try {
    return { value: run(), warnings }
  } finally {
    console.warn = orig
  }
}
