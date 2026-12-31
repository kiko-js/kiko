/** @jsxImportSource @kikojs/dom */
import { describe, it, expect, beforeAll, afterAll } from "bun:test"
import { jsx } from "../src/jsx-runtime"
import { renderToFragment } from "../src/ssr"
import { setSSRRuntime } from "../src/ssr-mode"
import { ssrRuntime } from "../src/ssr"
import {
  startSignalCapture,
  stopSignalCapture,
  serializeSignals,
  signalStateScript,
  restoreSignals,
  stopSignalRestore,
  setSignalStateCodec,
  isCapturing,
  isRestoring,
} from "../src/signal-serialize"
import { createSignal } from "../src/signal"
import { createSignal as createSignalFromSignalPackage } from "../../signal/src/index.ts"
import { captureConsoleError } from "./console-capture"
beforeAll(async () => {
  await import("./setup")
  setSSRRuntime(ssrRuntime)
})

afterAll(() => {
  // Reset per-file SSR runtime state so non-isolated runs (one process for
  // several test files) do not leak SSR mode into client-only test files.
  setSSRRuntime(null)
})

/**
 * 调试开关由服务端 `NODE_ENV` 驱动（isDevMode）。测试需在"开发模式"下验证
 * 无损 gate / `l` 标记产出，因此临时把 NODE_ENV 置为 development，结束还原。
 */
function withNodeEnv(value: string, run: () => void): void {
  const prev = process.env.NODE_ENV
  try {
    process.env.NODE_ENV = value
    run()
  } finally {
    process.env.NODE_ENV = prev
  }
}

function withDevMode(run: () => void): void {
  withNodeEnv("development", run)
}

describe("信号序列化 — 捕获与序列化", () => {
  it("捕获渲染期创建的信号", async () => {
    startSignalCapture()
    expect(isCapturing()).toBe(true)
    const html = await renderToFragment(() => {
      const count = createSignal(0)
      const name = createSignal("kiko")
      return jsx("div", { children: [count, jsx("span", { children: name })] })
    })
    stopSignalCapture()
    expect(isCapturing()).toBe(false)
    expect(html).toBe("<div><!---->0<span><!---->kiko</span></div>")
    const json = serializeSignals()
    expect(json).toBe('{"v":1,"s":[0,"kiko"]}')
  })

  it("捕获空渲染（无信号）", async () => {
    startSignalCapture()
    await renderToFragment(() => jsx("div", { children: "static" }))
    stopSignalCapture()
    expect(serializeSignals()).toBe('{"v":1,"s":[]}')
  })

  it("捕获后信号值变化反映在序列化中", async () => {
    startSignalCapture()
    await renderToFragment(() => {
      const count = createSignal(0)
      count.set(5) // 渲染后修改
      return jsx("div", { children: count })
    })
    stopSignalCapture()
    // 序列化取当前值（渲染后的快照）
    expect(serializeSignals()).toBe('{"v":1,"s":[5]}')
  })

  it("对未停止的二次捕获发出并发误用警告", () => {
    startSignalCapture()
    const warns: string[] = []
    const orig = console.warn
    console.warn = (m: unknown) => warns.push(String(m))
    try {
      startSignalCapture()
    } finally {
      console.warn = orig
      stopSignalCapture()
    }
    expect(warns.length).toBe(1)
    expect(warns[0]).toContain("withSSRScope")
    expect(isCapturing()).toBe(false)
  })
})

describe("信号序列化 — 恢复", () => {
  it("恢复模式替换 createSignal 初始值", () => {
    restoreSignals({ v: 1, s: [42, "restored"] })
    expect(isRestoring()).toBe(true)
    const a = createSignal(0)
    const b = createSignal("default")
    const c = createSignal("extra") // 超出序列化长度，用原初始值
    // 客户端多建了一个信号，停止恢复时必须报告数量失配（测试捕获，避免污染输出）
    const errors = captureConsoleError(() => stopSignalRestore()).errors
    expect(errors.some(e => e.includes("server serialized 2 signals, client created 3"))).toBe(true)
    expect(a.get()).toBe(42)
    expect(b.get()).toBe("restored")
    expect(c.get()).toBe("extra")
    expect(isRestoring()).toBe(false)
  })

  it("从 JSON 字符串恢复", () => {
    restoreSignals('{"v":1,"s":[10,"hello"]}')
    const a = createSignal(0)
    const b = createSignal("default")
    stopSignalRestore()
    expect(a.get()).toBe(10)
    expect(b.get()).toBe("hello")
  })

  it("恢复后停止，后续 createSignal 用原初始值", () => {
    restoreSignals({ v: 1, s: [99] })
    const a = createSignal(0)
    stopSignalRestore()
    const b = createSignal(1)
    expect(a.get()).toBe(99)
    expect(b.get()).toBe(1)
  })
})

describe("信号序列化 — 端到端", () => {
  it("服务端捕获的状态可在客户端恢复", async () => {
    // 服务端：捕获
    startSignalCapture()
    const html = await renderToFragment(() => {
      const count = createSignal(7)
      const label = createSignal("kiko")
      return jsx("div", { children: [count, jsx("span", { children: label })] })
    })
    stopSignalCapture()
    const json = serializeSignals()
    expect(html).toBe("<div><!---->7<span><!---->kiko</span></div>")

    // 客户端：恢复（初始值不同，应被覆盖）
    restoreSignals(json)
    const clientCount = createSignal(0)
    const clientLabel = createSignal("default")
    stopSignalRestore()
    expect(clientCount.get()).toBe(7)
    expect(clientLabel.get()).toBe("kiko")
  })
})

describe("信号序列化 — envelope 与安全", () => {
  it("输出 `<` 转义，信号值含 </script> 时嵌入脚本不破防", () => {
    startSignalCapture()
    createSignal("</script><img src=x onerror=alert(1)>")
    const json = serializeSignals()
    stopSignalCapture()
    expect(json).not.toContain("</")
    expect(json).toContain("\\u003c")
    // 语义等价：解析后取回原值
    restoreSignals(json)
    expect(createSignal("").get()).toBe("</script><img src=x onerror=alert(1)>")
    stopSignalRestore()
  })

  it("signalStateScript 输出完整脚本块", () => {
    startSignalCapture()
    createSignal(42)
    const script = signalStateScript()
    stopSignalCapture()
    expect(script).toBe('<script id="kiko-state" type="application/json">{"v":1,"s":[42]}</script>')
  })

  it("循环引用 throw 且带信号序号（开发模式）", () => {
    withDevMode(() => {
      startSignalCapture()
      const cyc: Record<string, unknown> = {}
      cyc.self = cyc
      createSignal(cyc)
      expect(() => serializeSignals()).toThrow(/signal #0.*cyclic/)
      stopSignalCapture()
    })
  })

  it("bigint / 函数 throw 且带值描述（开发模式）", () => {
    withDevMode(() => {
      startSignalCapture()
      createSignal(1n)
      expect(() => serializeSignals()).toThrow(/signal #0.*bigint/)
      stopSignalCapture()
      startSignalCapture()
      createSignal(() => 1)
      expect(() => serializeSignals()).toThrow(/signal #0.*Function/)
      stopSignalCapture()
    })
  })

  it("嵌套在对象里的不可序列化值同样 throw（开发模式）", () => {
    withDevMode(() => {
      startSignalCapture()
      const outer: Record<string, unknown> = { deep: { fn: () => 1 } }
      createSignal(outer)
      expect(() => serializeSignals()).toThrow(/signal #0.*\.deep\.fn/)
      stopSignalCapture()
    })
  })

  it("开发模式:无法完美 JSON 化的值在序列化端标记 + 记录", () => {
    class Point {
      x = 1
    }
    withDevMode(() => {
      startSignalCapture()
      createSignal(undefined)
      createSignal(NaN)
      createSignal(new Date(0))
      createSignal(new Map([[1, 2]]))
      createSignal(new Point())
      const errors: string[] = []
      const orig = console.error
      console.error = (m: unknown) => errors.push(String(m))
      let payload: { l?: number[]; s: unknown[] }
      try {
        payload = JSON.parse(serializeSignals()) as { l?: number[]; s: unknown[] }
      } finally {
        console.error = orig
        stopSignalCapture()
      }
      // 全部不可完美转换 → 位置都被标记到 envelope.l
      expect(payload.l).toEqual([0, 1, 2, 3, 4])
      expect(errors).toHaveLength(1)
      expect(errors[0]).toContain("cannot be perfectly converted to JSON")
      expect(errors[0]).toContain("#4 Point instance")
    })
  })

  it("开发模式:纯 JSON 数据（有限数/string/boolean/null/纯对象/数组）不被标记", () => {
    withDevMode(() => {
      startSignalCapture()
      createSignal(0)
      createSignal("x")
      createSignal({ a: 1, b: ["n", null, true] })
      createSignal([1, { c: 2 }])
      const errors: string[] = []
      const orig = console.error
      console.error = (m: unknown) => errors.push(String(m))
      let payload: { l?: number[] }
      try {
        payload = JSON.parse(serializeSignals()) as { l?: number[] }
      } finally {
        console.error = orig
        stopSignalCapture()
      }
      expect(payload.l).toBeUndefined()
      expect(errors).toHaveLength(0)
    })
  })

  it("非调试模式（非开发 env）:默认只做纯 JSON,不校验不标记不报错", () => {
    withNodeEnv("test", () => {
      startSignalCapture()
      createSignal(new Date(0))
      createSignal(undefined)
      createSignal({ a: 1 })
      const errors: string[] = []
      const orig = console.error
      console.error = (m: unknown) => errors.push(String(m))
      let payload: { l?: number[]; s: unknown[] }
      try {
        payload = JSON.parse(serializeSignals()) as { l?: number[]; s: unknown[] }
      } finally {
        console.error = orig
        stopSignalCapture()
      }
      // 无 l 标记、无报错;Date 降级为 ISO 字符串、undefined → null
      expect(payload.l).toBeUndefined()
      expect(errors).toHaveLength(0)
      expect(payload.s[0]).toBe("1970-01-01T00:00:00.000Z")
      expect(payload.s[1]).toBeNull()
    })
  })
})

describe("信号序列化 — envelope 解析", () => {
  it("接受 envelope JSON 字符串与对象", () => {
    restoreSignals('{"v":1,"s":[9,"x"]}')
    expect(createSignal(0).get()).toBe(9)
    expect(createSignal("").get()).toBe("x")
    stopSignalRestore()
    restoreSignals({ v: 1, s: [7] })
    expect(createSignal(0).get()).toBe(7)
    stopSignalRestore()
  })

  it("拒绝未知格式版本与未知载荷", () => {
    expect(() => restoreSignals('{"v":2,"s":[1]}')).toThrow(/version 2/)
    expect(() => restoreSignals('{"nope":true}')).toThrow(/unrecognized/)
    expect(() => restoreSignals("{oops")).toThrow(/not valid JSON/)
  })

  it("malformed envelopes throw a clear error and leave restore state clean", () => {
    // These payloads can come from a truncated/corrupted page or a mismatch
    // between server and client builds. Each must fail fast with a `[kiko
    // hydrate]` message, and none may leave the restore window half-open
    // (which would make every later createSignal consume garbage state).
    const cases: { state: unknown; pattern: RegExp }[] = [
      // `s` must be an array of signal values.
      { state: { v: 1, s: "not-array" }, pattern: /"s" must be an array/ },
      { state: { v: 1, s: 7 }, pattern: /"s" must be an array/ },
      { state: { v: 1, s: null }, pattern: /"s" must be an array/ },
      // `l` (lossy positions) must be an array when present.
      { state: { v: 1, s: [1], l: 5 }, pattern: /"l" must be an array/ },
      { state: { v: 1, s: [1], l: "0" }, pattern: /"l" must be an array/ },
      { state: { v: 1, s: [1], l: { 0: true } }, pattern: /"l" must be an array/ },
      { state: { v: 1, s: [1], l: null }, pattern: /"l" must be an array/ },
      // Non-object / non-envelope payloads.
      { state: "null", pattern: /unrecognized/ },
      { state: "[]", pattern: /unrecognized/ },
      { state: '"a string"', pattern: /unrecognized/ },
      { state: "42", pattern: /unrecognized/ },
      { state: { s: [1] }, pattern: /unrecognized/ },
      { state: { v: 1 }, pattern: /unrecognized/ },
      // Version drift.
      { state: { v: 0, s: [] }, pattern: /version 0/ },
      { state: { v: "1", s: [] }, pattern: /version "1"/ },
      { state: { v: 2, s: [] }, pattern: /version 2/ },
      // Broken JSON from a truncated inline script.
      { state: '{"v":1,"s":[1', pattern: /not valid JSON/ },
    ]
    for (const { state, pattern } of cases) {
      expect(() => restoreSignals(state as string)).toThrow(pattern)
      expect(isRestoring()).toBe(false)
      // The previous failed restore must not have set up a window: a fresh
      // signal keeps its client initial value.
      expect(createSignal("client-initial").get()).toBe("client-initial")
      expect(isCapturing()).toBe(false)
    }
  })

  it("malformed `l` rejects before mutating any restore slot state (no partial restore)", () => {
    // A prior restore was cleaned up, so a malformed envelope must not leave a
    // stale restore window that silently overrides the next createSignal.
    expect(() => restoreSignals({ v: 1, s: [1, 2], l: 5 } as never)).toThrow(/"l" must be an array/)
    expect(isRestoring()).toBe(false)
    expect(createSignal(0).get()).toBe(0)
    // And the API is still usable afterwards.
    restoreSignals({ v: 1, s: [42] })
    expect(createSignal(0).get()).toBe(42)
    stopSignalRestore()
  })

  it("accepts a valid `l` array and still fail-fasts on the marked position", () => {
    restoreSignals({ v: 1, s: ["ok", "degraded"], l: [1] })
    expect(createSignal("").get()).toBe("ok")
    // Position 1 is marked lossy → fail-fast with a clear message instead of
    // silently hydrating a degraded value.
    expect(() => createSignal("")).toThrow(/signal #1.*degraded/)
    // The throw consumed the slot; the next createSignal finds no more values
    // and falls back to its client initial, reported as a count mismatch.
    expect(createSignal("client-fallback").get()).toBe("client-fallback")
    const errors = captureConsoleError(() => stopSignalRestore()).errors
    expect(errors.join("\n")).toContain("server serialized 2 signals, client created 3")
  })

  it("missing `l` is fine (production server output)", () => {
    restoreSignals({ v: 1, s: [1, "two"] })
    expect(createSignal(0).get()).toBe(1)
    expect(createSignal("").get()).toBe("two")
    const errors = captureConsoleError(() => stopSignalRestore()).errors
    expect(errors).toEqual([])
  })

  it("ignores unknown extra envelope fields (forward compatibility)", () => {
    restoreSignals({ v: 1, s: [7], extra: { anything: true } } as never)
    expect(createSignal(0).get()).toBe(7)
    stopSignalRestore()
  })

  it("a second restore while one is active warns and starts fresh (does not merge old values)", () => {
    restoreSignals({ v: 1, s: [1, 2] })
    const warns: string[] = []
    const orig = console.warn
    console.warn = (m: unknown) => warns.push(String(m))
    try {
      restoreSignals({ v: 1, s: [10, 20, 30] })
    } finally {
      console.warn = orig
    }
    expect(warns).toHaveLength(1)
    expect(warns[0]).toContain("another restore is still active")
    // Only the second envelope's values are consumed.
    expect(createSignal(0).get()).toBe(10)
    expect(createSignal(0).get()).toBe(20)
    expect(createSignal(0).get()).toBe(30)
    const errors = captureConsoleError(() => stopSignalRestore()).errors
    expect(errors).toEqual([])
  })

  it("restoring from the exact script output survives a full round trip (escaped `<`)", () => {
    // serializeSignals escapes `<` to keep `</script>` out of the inline
    // script; a real page embeds that JSON verbatim and hydrate parses it
    // back. Verify the full round trip for hostile values.
    const values = [
      `</script><img src=x onerror=alert(1)>`,
      "line1\u2028line2",
      '{"nested":["a","b"]}',
      0,
      null,
      true,
    ]
    startSignalCapture()
    for (const v of values) createSignal(v)
    const json = serializeSignals()
    stopSignalCapture()
    expect(json).not.toContain("</script")
    // No raw `<` may reach the inline script; JSON.parse sees the original.
    expect(json).not.toContain("<")

    restoreSignals(json)
    for (const v of values) expect(createSignal<unknown>(null).get()).toEqual(v)
    const errors = captureConsoleError(() => stopSignalRestore()).errors
    expect(errors).toEqual([])
  })

  it("prototype pollution keys in restored values do not pollute Object.prototype", () => {
    // A hostile state script can carry `__proto__` / `constructor` keys. JSON
    // parsing creates own data properties rather than mutating prototypes, and
    // the restore path inlines the parsed value; verify nothing global changes.
    const hostile = JSON.parse(
      '{"v":1,"s":[{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted2":true}}}]}',
    )
    restoreSignals(hostile)
    const sig = createSignal<Record<string, unknown>>({})
    stopSignalRestore()
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(({} as Record<string, unknown>).polluted2).toBeUndefined()
    expect((Object.prototype as unknown as Record<string, unknown>).polluted).toBeUndefined()
    // The value itself keeps its own data keys, not a mutated prototype.
    expect(Object.getPrototypeOf(sig.get())).toBe(Object.prototype)
    // A top-level `__proto__` key in the envelope does not turn into a payload.
    const envelopePollution = JSON.parse('{"v":1,"s":["safe"],"__proto__":{"polluted3":"yes"}}')
    restoreSignals(envelopePollution)
    expect(createSignal("").get()).toBe("safe")
    stopSignalRestore()
    expect(({} as Record<string, unknown>).polluted3).toBeUndefined()
  })
})

describe("信号序列化 — 类型指纹诊断", () => {
  it("数量一致但顺序漂移时按类型指纹报错", () => {
    // 服务端序：number, string；客户端创建序漂移：string, number
    restoreSignals({ v: 1, s: [1, "x"] })
    createSignal("a") // 消费 #0: number vs string → 错位
    createSignal(2) // 消费 #1: string vs number → 错位
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    try {
      stopSignalRestore()
    } finally {
      console.error = orig
    }
    const msg = errors.join("\n")
    expect(msg).toContain("type mismatch")
    expect(msg).toContain("#0: serialized number, client initial string")
  })

  it("顺序一致时不报", () => {
    restoreSignals({ v: 1, s: [1, "x"] })
    createSignal(0)
    createSignal("")
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    try {
      stopSignalRestore()
    } finally {
      console.error = orig
    }
    expect(errors.join("\n")).not.toContain("type mismatch")
  })
})

describe("信号序列化 — 加固回归（#2 重入 / #5 有损补全 / #1 结构指纹）", () => {
  it("#2: 重入 startSignalCapture 不截断已捕获信号", () => {
    startSignalCapture()
    createSignal("first")
    const warns: string[] = []
    const orig = console.warn
    console.warn = (m: unknown) => warns.push(String(m))
    try {
      startSignalCapture() // 重入：no-op，保留首个会话已捕获的信号
    } finally {
      console.warn = orig
    }
    createSignal("second")
    try {
      const payload = JSON.parse(serializeSignals()) as { s: unknown[] }
      // 修复前：重入清空列表 → 只捕获到 "second"
      expect(payload.s).toEqual(["first", "second"])
      expect(warns.length).toBe(1)
    } finally {
      stopSignalCapture()
    }
  })

  it("客户端常驻:命中 envelope 的 l 标记即 throw(fail-fast),无需开发 env", () => {
    // 客户端无自己的开关、不读 env——只要信封带 l(由开发模式服务端产出),
    // 恢复逻辑常驻兑现并 throw。
    restoreSignals({ v: 1, s: ["2026-01-01"], l: [0] })
    expect(() => createSignal(new Date(0))).toThrow(/degraded/)
    stopSignalRestore()
  })

  it("envelope 无 l(生产服务端不产出)则照常降级恢复,不 throw", () => {
    // 生产服务端不跑无损 gate、不产出 l → 客户端常驻逻辑无从触发。
    restoreSignals({ v: 1, s: ["2026-01-01", "ok"] })
    expect(createSignal<unknown>(new Date(0)).get()).toBe("2026-01-01")
    createSignal("")
    // 服务端字符串顶替客户端 Date → 停止恢复时报告类型指纹错位
    const errors = captureConsoleError(() => stopSignalRestore()).errors
    expect(errors.some(e => e.includes("signal state type mismatch"))).toBe(true)
  })

  it("codec encode 使类型化值不被标记;decode 在客户端还原类型", () => {
    const encode = (v: unknown): unknown =>
      v instanceof Date ? { $date: (v as Date).toISOString() } : v
    const decode = (v: unknown): unknown =>
      v !== null && typeof v === "object" && "$date" in v
        ? new Date((v as { $date: string }).$date)
        : v
    // 开发模式下跑服务端,证明 encode 让类型化值通过无损 gate(否则 Date 会被标 l)
    withDevMode(() => {
      setSignalStateCodec({ encode, decode })
      try {
        startSignalCapture()
        createSignal(new Date(0)) // 经 encode → {$date:"…"} 纯 JSON,不再判有损
        const payload = JSON.parse(serializeSignals()) as { s: unknown[]; l?: number[] }
        expect(payload.l).toBeUndefined()
        expect(payload.s[0]).toEqual({ $date: "1970-01-01T00:00:00.000Z" })
        stopSignalCapture()
        // 客户端:decode 把 tag 还原成 Date 作为 createSignal 初始值(常驻,无需 env)
        restoreSignals(JSON.stringify(payload))
        const d = createSignal(new Date(0)).get()
        expect(d).toBeInstanceOf(Date)
        expect((d as Date).getTime()).toBe(0)
        stopSignalRestore()
      } finally {
        setSignalStateCodec(null)
      }
    })
  })

  it("#1: 服务端纯对象顶替客户端类实例时报结构错位", () => {
    class User {
      name: string
      constructor(name: string) {
        this.name = name
      }
      greet(): string {
        return this.name
      }
    }
    // 服务端把 User 序列化为纯对象 {name}；客户端默认仍是类实例 → 方法会丢
    restoreSignals({ v: 1, s: [{ name: "a" }] })
    createSignal(new User("b"))
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    try {
      stopSignalRestore()
    } finally {
      console.error = orig
    }
    const msg = errors.join("\n")
    expect(msg).toContain("type mismatch")
    expect(msg).toContain("#0: serialized object, client initial User instance")
  })

  it("#1: 纯对象之间仅 key 多少不同不误报（恢复本意）", () => {
    restoreSignals({ v: 1, s: [{ a: 1, b: 2 }] })
    createSignal({ a: 0 }) // 客户端默认少字段，属合法恢复，不得误报
    const errors: string[] = []
    const orig = console.error
    console.error = (m: unknown) => errors.push(String(m))
    try {
      stopSignalRestore()
    } finally {
      console.error = orig
    }
    expect(errors.join("\n")).not.toContain("type mismatch")
  })
})

describe("信号序列化 — @kikojs/signal createSignal 参与同一捕获/恢复窗口", () => {
  it("按调用顺序同时捕获两个包的 createSignal", async () => {
    startSignalCapture()
    const html = await renderToFragment(() => {
      const fromSignal = createSignalFromSignalPackage(1)
      const fromDom = createSignal(2)
      return jsx("div", { children: [fromSignal, fromDom] })
    })
    stopSignalCapture()
    expect(html).toBe("<div><!---->1<!---->2</div>")
    expect(serializeSignals()).toBe('{"v":1,"s":[1,2]}')
  })

  it("恢复窗口替换 @kikojs/signal createSignal 的初始值并保持顺序", () => {
    restoreSignals({ v: 1, s: [10, 20] })
    const fromSignal = createSignalFromSignalPackage(1)
    const fromDom = createSignal(2)
    stopSignalRestore()
    expect(fromSignal.get()).toBe(10)
    expect(fromDom.get()).toBe(20)
  })
})

describe("信号序列化 — keyed 信号恢复", () => {
  it("captures aligned k only when keys exist; no-key payload stays minimal", () => {
    startSignalCapture()
    createSignal(0)
    createSignal("B", { key: "b" })
    createSignal(false)
    stopSignalCapture()
    expect(serializeSignals()).toBe('{"v":1,"s":[0,"B",false],"k":[null,"b",null]}')
    startSignalCapture()
    createSignal(0)
    createSignal("plain")
    stopSignalCapture()
    expect(serializeSignals()).toBe('{"v":1,"s":[0,"plain"]}')
  })

  it("restores keyed signals out of order and skips keyed slots for unkeyed signals", () => {
    restoreSignals({ v: 1, s: [0, "B", false], k: [null, "b", null] })
    const b = createSignal("init-b", { key: "b" })
    const a = createSignal(-1)
    const c = createSignal(true)
    const errors = captureConsoleError(() => stopSignalRestore()).errors
    expect(a.get()).toBe(0)
    expect(b.get()).toBe("B")
    expect(c.get()).toBe(false)
    expect(errors).toEqual([])
  })

  it("restores a keyed signal created after an await (post-window late restore)", async () => {
    restoreSignals({ v: 1, s: [0, "B", false], k: [null, "b", null] })
    const a = createSignal(-1)
    const c = createSignal(true)
    // 模拟 hydrate 同步窗口关闭：未消费的 keyed 槽位不触发数量失配告警。
    const errors = captureConsoleError(() => stopSignalRestore()).errors
    expect(errors).toEqual([])
    await Promise.resolve()
    const b = createSignal("init-b", { key: "b" })
    expect(a.get()).toBe(0)
    expect(c.get()).toBe(false)
    expect(b.get()).toBe("B")
  })

  it("supports keyed signal from @kikojs/signal createSignal", () => {
    startSignalCapture()
    createSignal(0)
    createSignalFromSignalPackage("B", { key: "b" })
    createSignal(false)
    stopSignalCapture()
    const json = serializeSignals()
    expect(json).toBe('{"v":1,"s":[0,"B",false],"k":[null,"b",null]}')
    restoreSignals(json)
    const b = createSignalFromSignalPackage("init", { key: "b" })
    const a = createSignal(-1)
    const c = createSignal(true)
    const errors = captureConsoleError(() => stopSignalRestore()).errors
    expect(a.get()).toBe(0)
    expect(b.get()).toBe("B")
    expect(c.get()).toBe(false)
    expect(errors).toEqual([])
  })

  it("legacy payloads without k keep positional restore and ignore keys", () => {
    restoreSignals({ v: 1, s: [10, 20] })
    const a = createSignal(0, { key: "a" })
    const b = createSignal(0)
    const errors = captureConsoleError(() => stopSignalRestore()).errors
    expect(a.get()).toBe(10)
    expect(b.get()).toBe(20)
    expect(errors).toEqual([])
  })

  it("duplicate keyed consumption fails fast", () => {
    restoreSignals({ v: 1, s: [1, 2], k: ["x", "y"] })
    expect(createSignal(0, { key: "x" }).get()).toBe(1)
    expect(() => createSignal(0, { key: "x" })).toThrow(/duplicate signal key "x".*more than once/)
    expect(createSignal(0, { key: "y" }).get()).toBe(2)
    const errors = captureConsoleError(() => stopSignalRestore()).errors
    expect(errors).toEqual([])
  })

  it("duplicate key in envelope or capture fails fast", () => {
    expect(() => restoreSignals({ v: 1, s: [1, 2], k: ["dup", "dup"] })).toThrow(
      /duplicate signal key "dup"/,
    )
    expect(isRestoring()).toBe(false)
    expect(createSignal("client").get()).toBe("client")
    startSignalCapture()
    createSignal(1, { key: "dup" })
    createSignal(2, { key: "dup" })
    stopSignalCapture()
    expect(() => serializeSignals()).toThrow(/duplicate signal key "dup"/)
  })

  it("rejects malformed k without leaving a half-open restore window", () => {
    const cases: Array<{ state: unknown; pattern: RegExp }> = [
      { state: { v: 1, s: [1], k: "x" }, pattern: /"k" must be an array/ },
      { state: { v: 1, s: [1, 2], k: ["a"] }, pattern: /"k" must align with "s"/ },
      { state: { v: 1, s: [1], k: [7] }, pattern: /"k" entries must be strings or null/ },
    ]
    for (const { state, pattern } of cases) {
      expect(() => restoreSignals(state as never)).toThrow(pattern)
      expect(isRestoring()).toBe(false)
      expect(createSignal("client").get()).toBe("client")
    }
  })

  it("lossy gate uses the original index for keyed signals", () => {
    restoreSignals({ v: 1, s: ["ok", "degraded"], k: [null, "b"], l: [1] })
    expect(createSignal("").get()).toBe("ok")
    expect(() => createSignal("init", { key: "b" })).toThrow(/signal #1.*degraded/)
    expect(createSignal("fallback").get()).toBe("fallback")
    const errors = captureConsoleError(() => stopSignalRestore()).errors
    expect(errors.join("\n")).toContain("server serialized 2 signals, client created 3")
  })

  it("type mismatch diagnostics report the original index for keyed signals", () => {
    restoreSignals({ v: 1, s: [1, "x"], k: ["a", null] })
    createSignal(0) // unkeyed skips keyed idx0 → consumes idx1 (string vs number)
    createSignal("", { key: "a" }) // keyed idx0 (number vs string)
    const errors = captureConsoleError(() => stopSignalRestore()).errors
    const msg = errors.join("\n")
    expect(msg).toContain("at 2 position(s)")
    // 首例按原始 index 定位（未 key 信号跳过了 keyed 槽位 idx0）。
    expect(msg).toContain("#1: serialized string, client initial number")
    // 单独的 keyed 错位也用其原始 index 报出。
    restoreSignals({ v: 1, s: [1], k: ["a"] })
    createSignal("", { key: "a" })
    const keyedErrors = captureConsoleError(() => stopSignalRestore()).errors
    expect(keyedErrors.join("\n")).toContain("#0: serialized number, client initial string")
  })
})
