import { createSignal, effect, batch } from "@kikojs/signal"

const a = createSignal(1)
const b = createSignal(2)
effect(() => console.log(a.get(), b.get()))

// batch：合并内部所有写入；刷新仍在微任务中——batch() 返回时 effect 尚未同步执行
batch(() => {
  a.set(10)
  b.set(20)
})
// 微任务后只打印一次 "10 20"
