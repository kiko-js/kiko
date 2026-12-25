/** @jsxImportSource @kikojs/dom */
import { hydrate } from "@kikojs/dom"

// 失配恢复与诊断：生产环境默认 recover: "client"（静默以客户端结果为准），
// 开发/测试默认 "warn" 并 console.error；onMismatch 在生产静默回退时仍会调用。
const dispose = hydrate(
  () => (
    <main>
      <h1>Hello</h1>
    </main>
  ),
  document.getElementById("app")!,
  {
    recover: "client",
    onMismatch(mismatch) {
      console.warn("hydrate mismatch", mismatch.kind, mismatch.path, mismatch.recovered)
    },
  },
)

void dispose
