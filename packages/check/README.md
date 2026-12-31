# @kikojs/check

`@kikojs/check` 是基于 [oxc-parser](https://oxc.rs) 的 kiko 静态检查器与 `kiko-check` CLI。kiko 组件只执行一次、没有虚拟 DOM 与重渲染循环，且控制流/信号写入语义与 React 不同；很多 React 习惯写法在这里**不会报错，但会静默失效**。本包在修改代码前捕获这些模式，输出 `{ code, severity, file, line, column, message, hint }` 形式的诊断，并给出 kiko 对应写法。

## 安装与使用

```bash
bun add -d @kikojs/check
bunx kiko-check src
bunx kiko-check --root . --json
```

包提供 `kiko-check` 可执行文件（`bin` 指向 `dist/cli.js`）。

```text
kiko-check [paths...] [--root <dir>] [--json] [--all]
```

| 参数           | 说明                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------ |
| `paths...`     | 要检查的文件或目录；相对 `--root` 解析，绝对路径原样。传了就只检查这些路径，不再自动发现。 |
| `--root <dir>` | 项目根目录，默认当前目录。`--root=dir` 等价。                                              |
| `--json`       | 输出 `CheckResult` JSON（总是输出，即使没有诊断）。                                        |
| `--all`        | 跳过 kiko 文件过滤，检查发现到的所有 `.ts/.tsx/.js/.jsx`。                                 |
| `-h`, `--help` | 打印用法并退出 0。                                                                         |

退出码：

- `0`：没有 error（可以只有 warning，或没有问题）；
- `1`：存在至少一条 `severity: "error"` 的诊断；
- `2`：参数错误、`--root` 不存在、显式路径不存在或读取失败。

文本输出（无颜色，便于重定向/CI 解析；无诊断时 stdout 为空）：

```text
src/App.tsx:6:15 warning keyProp kiko 不做虚拟 DOM reconciliation，key 属性会被忽略，不影响列表复用。
  hint: 列表复用/重排用 <For each={items} getKey={(item) => item.id}>；不要写 key 属性。
```

`--json` 输出（字段顺序稳定）：

```json
{
  "diagnostics": [
    {
      "code": "keyProp",
      "severity": "warning",
      "file": "src/App.tsx",
      "line": 6,
      "column": 15,
      "message": "kiko 不做虚拟 DOM reconciliation，key 属性会被忽略，不影响列表复用。",
      "hint": "列表复用/重排用 <For each={items} getKey={(item) => item.id}>；不要写 key 属性。"
    }
  ],
  "files": 7,
  "errorCount": 0,
  "warningCount": 1
}
```

## 编程 API

```ts
import {
  checkSource,
  checkProject,
  formatDiagnostics,
  runCli,
  type CheckDiagnostic,
  type CheckOptions,
  type CheckResult,
  type CliIo,
} from "@kikojs/check"
```

```ts
export type CheckSeverity = "error" | "warning"

export interface CheckDiagnostic {
  code: string
  severity: CheckSeverity
  file: string
  line: number // 1-based
  column: number // 1-based，UTF-16 code unit 口径
  message: string
  hint: string
}

export interface CheckResult {
  diagnostics: CheckDiagnostic[]
  files: number // 实际被检查的文件数（kiko 过滤后，或 --all 时全部源文件数）
  errorCount: number
  warningCount: number
}

export interface CheckOptions {
  files?: string[] // 显式文件/目录；相对 root 解析；[] 表示不检查任何文件
  all?: boolean
}
```

- `checkSource(file: string, source: string): CheckDiagnostic[]`：同步（`parseSync`），`file` 原样写入诊断并用于解析器判断语法模式；不要求文件真实存在。语法错误返回 `parseError` 诊断。
- `checkProject(root: string, opts?: CheckOptions): Promise<CheckResult>`：读取文件、发现/过滤并逐个检查；诊断按 `file, line, column, code` 排序，`file` 为相对 `root` 的 posix 路径。`root`/显式路径不存在会抛错。
- `formatDiagnostics(result: CheckResult): string`：按 `file:line:column severity code message` + `  hint: ...` 输出，无诊断返回空字符串；不支持颜色或 JSON 选项。
- `runCli(argv: readonly string[], io?: CliIo): Promise<number>`：CLI 的可复用入口，`argv` 不含 `bun` 与脚本名；支持 `io.stdout` / `io.stderr` / `io.cwd`，返回退出码而不调用 `process.exit`。

## 文件发现与 kiko 文件过滤

不传 `files` / `paths` 时，检查器在 `root` 下依次寻找 `src`、`app`、`examples`、`pages`、`components` 目录（存在几个扫几个，均不存在时回退扫描 `root` 本身），递归收集 `.ts` / `.tsx` / `.js` / `.jsx`。始终忽略 `node_modules`、`dist`、`.kiko`、`.git`、`.next`、`coverage`、`build`。

默认只检查 **kiko 文件**：源码含 `@jsxImportSource @kikojs/dom` pragma，或通过 `import` / `export ... from` / `require` 引用 `@kikojs/dom` 或 `@kikojs/router`（含子路径，如 `@kikojs/dom/server`）。`all: true` / `--all` 跳过该过滤。`files` 显式传入时仍默认做 kiko 过滤（除非 `all: true`）。

## 规则表

| code                | 级别    | 触发                                                                                                                                                                                   | hint / 修复                                                                                                                                                                                  |
| ------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useReactHook`      | error   | 从 `react` 导入或调用 `useState` / `useEffect` / `useMemo` / `useCallback` / `useContext` / `useReducer` / `useRef` / `useLayoutEffect`（含别名与 `React.*` 调用；type-only 导入除外） | 用 `createSignal`、`computed`、`effect`、`onMount`、`onCleanup`、`createStore` 或模块级 signal 替代；按 hook 给出具体对应写法                                                                |
| `signalGetInJsx`    | warning | JSX 子节点或属性表达式中直接出现无参 `.get()`，且与 JSX 表达式容器之间没有嵌套函数                                                                                                     | 直接传 signal / computed 给 JSX（自动建立响应式绑定），或把派生逻辑放进 `computed()` / `Show` / `For`；`.get()` 在 JSX 中只是时点快照                                                        |
| `showForGetter`     | error   | `<Show when={() => ...}>` 或 `<For each={() => ...}>`（`when`/`each` 是箭头或函数表达式；支持导入别名与命名空间标签）                                                                  | 传值或响应式源本身：`<Show when={signal}>` / `<For each={signal}>`；需要派生先 `computed(() => ...)`。运行时会抛 `TypeError`                                                                 |
| `functionChildren`  | error   | 普通元素（原生元素、`<style>`、导入的 `Style`/`Fragment`）或 JSX Fragment 的 children 槽位（子节点或 `children` prop）是箭头/函数表达式                                                | 只有 `Show`/`For`/`ErrorBoundary`/`Suspend`/`NoSSR` 接受渲染 thunk；普通元素直接写 JSX 或传值，需要延迟/条件渲染用 `Show`                                                                    |
| `keyProp`           | warning | 任意 JSX 元素/组件上的 `key` 属性                                                                                                                                                      | kiko 不做 reconciliation，`key` 会被忽略；列表用 `<For each={items} getKey={(item) => item.id}>`                                                                                             |
| `paramsSnapshot`    | warning | 直接 `useParams()` / `useQuery()` / `useLocation()` / `useRoute()` 后立即读取字段（成员访问链，含 `useRoute().params.id`、`snap["id"]`）                                               | 用 `computed(() => useParams().id)` 建立响应式派生，或把整个快照作为响应式源/子节点；在 `computed`/`effect` 回调内访问字段会被追踪，不告警                                                   |
| `signalSetUpdater`  | warning | 单参数 `.set(箭头/函数表达式)`                                                                                                                                                         | `Signal.State.set` 不支持 React 式函数式更新（函数会被当作值本身）：`sig.set(sig.get() + 1)`，派生用 `computed(() => sig.get() + 1)`。此前文档曾误写为支持函数式更新；若确实要存函数值可忽略 |
| `jsxConditional`    | warning | JSX 表达式容器内 `test && <JSX>` 或返回值含 JSX 的三元表达式，且 `test` 不是布尔字面量（`true`/`false`）                                                                               | 组件只执行一次，JSX 中的条件只在首次求值一次；条件渲染用 `<Show when={条件}>`（配 `fallback`），列表用 `<For>`                                                                               |
| `storeDirectAssign` | warning | 对可识别的 `createStore` 变量直接赋值/更新属性或元素（`store.x = v`、`store.user.name = v`、`store.arr[0] += 1`、`store.x++`）                                                         | store 代理的 `set` trap 会抛 `TypeError`；用 `store.x.set(v)` / `store.x.signal.set(v)`，嵌套替换用 `store.user.set({...})`                                                                  |
| `parseError`        | error   | 源码语法错误（oxc 无法解析）                                                                                                                                                           | 修复语法错误后重跑；此时不再运行其他规则                                                                                                                                                     |

### 低误报设计

- `useReactHook` 的 React 成员调用只认从 `react` 默认/命名空间导入的绑定（或字面量 `React`）；`import type` / `import { type X }` 不告警。
- `signalGetInJsx` 只检查无参 `.get()`；事件处理器、渲染 thunk、`computed(() => sig.get())` 等嵌套函数内的 `.get()` 一律跳过，`.get(1)`（如 `Map.get(key)`）也不命中。
- `showForGetter` 只对箭头/函数表达式字面量告警；传标识符（如 `when={getter}`）无法静态判断，不告警。
- `functionChildren` 只检查原生元素（小写开头，含自定义元素）、JSX Fragment、`<style>` 与从 `@kikojs/dom` 导入的 `Style`/`Fragment`；控制流组件与自定义组件（如 `Router`、`<Card>`）可能按约定接收函数 children，不告警。
- `paramsSnapshot` 只匹配“调用后立即成员访问”；先存变量再取字段、解构、`.get()` 快照读取不告警；`computed`/`derived`/`effect`/`watch`/`watchValue` 回调内直接访问字段不告警（字段读取会调用底层信号 `.get()`，会被追踪）。
- `signalSetUpdater` 只匹配单参数 `.set(fn)`；`map.set(key, value)` 等双参数调用不命中。
- `jsxConditional` 在表达式内部递归查找（如 `a && (b ? <X/> : <Y/>)`），但遇到函数/箭头或 JSX 元素即停止；`map(item => cond ? ...)`、`computed(() => ...)` 与 `Show`/`For`/`ErrorBoundary`/`Suspend`/`NoSSR` 的 children 渲染 thunk 内不告警。控制流组件的**静态** children 中的条件仍会告警。
- `storeDirectAssign` 只跟踪由 `createStore`（含别名与命名空间调用）直接初始化的变量；函数参数、解构或无法识别的变量不告警。

## 测试与构建

```bash
bun run --cwd packages/check build
bun test --isolate packages/check/test
./node_modules/.bin/tsc --noEmit -p packages/check/tsconfig.json
```

`test/checker.test.ts` 覆盖每条规则的命中与反例；`test/project-cli.test.ts` 使用 `test/fixtures/` 下的项目夹具覆盖自动发现、kiko 过滤、忽略目录、显式路径，以及 `Bun.spawn` 驱动的 CLI `--json` 输出与退出码。

## 限制

- 纯语法/AST 启发式检查，不做类型分析：无法确认 `.get()` 的接收者是否确为信号（任意无参 `.get()` 在 JSX 中都会告警），无法跟踪跨文件导入的组件别名。
- `functionChildren` 按运行时契约区分“普通元素/值槽位”与“接受 thunk 的控制流/自定义组件”；自定义组件若把函数 children 直接渲染到普通元素，运行时仍会抛错，但本检查器不会越权判断。
- 不提供自动修复、格式化或完整 React/TypeScript lint 能力。
