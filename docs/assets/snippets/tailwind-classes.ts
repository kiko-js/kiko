import { computed } from "@kikojs/signal"

type Tone = "info" | "success" | "danger"

// ❌ Tailwind 按纯文本扫描源码，不执行 JS：`bg-${tone}-500` 运行时拼接不会被生成。
// ✅ 查表映射完整类名字符串，每个分支的字面量都能被扫描到：
const toneClasses: Record<Tone, string> = {
  info: "bg-sky-500 text-white",
  success: "bg-emerald-500 text-white",
  danger: "bg-rose-500 text-white",
}

export function toneClass(tone: { get(): Tone }) {
  return computed(() => toneClasses[tone.get()])
}
