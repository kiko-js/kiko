---
name: kiko/check
description: >-
  @kikojs/check 与 kiko-check：基于 oxc-parser 的 kiko 静态检查。规则表（useReactHook /
  signalGetInJsx / showForGetter / functionChildren / keyProp / paramsSnapshot /
  signalSetUpdater / jsxConditional / storeDirectAssign / parseError）、CLI 参数与退出码、
  --json 输出、kiko 文件发现与过滤、编程 API、低误报设计、限制与与运行时 fail-fast 的关系。
type: sub-skill
library: kiko
requires:
  - kiko
---

# 静态检查（@kikojs/check / kiko-check）

kiko 组件只执行一次、没有虚拟 DOM 与重渲染循环，且控制流 / 信号写入语义与 React 不同；很多 React 习惯写法在这里**不会报错，但会静默失效**。`@kikojs/check` 在修改代码前用 AST 启发式捕获这些模式，输出 `{ code, severity, file, line, column, message, hint }` 并给出 kiko 写法。`kiko check` 是它的 CLI 委托入口。完整规则与限制见 `packages/check/README.md`。

## 使用

```bash
bun add -d @kikojs/check
bunx kiko-check src                 # 文本输出（无颜色；无诊断时为空）
bunx kiko-check --root . --json     # 输出 CheckResult JSON
bunx kiko-check --all               # 跳过 kiko 文件过滤
bunx kiko-check src/app.tsx src/ui  # 只检查显式路径
```

| 参数           | 说明                                                             |
| -------------- | ---------------------------------------------------------------- |
| `paths...`     | 文件或目录；相对 `--root` 解析；传了就只查这些路径，不再自动发现 |
| `--root <dir>` | 项目根，默认当前目录（`--root=dir` 等价）                        |
| `--json`       | 输出稳定字段顺序的 `CheckResult`（即使无诊断也输出）             |
| `--all`        | 跳过 kiko 文件过滤，检查发现到的全部 `.ts/.tsx/.js/.jsx`         |
| `-h`, `--help` | 用法并退出 0                                                     |

退出码：`0` 无 error（可仅有 warning）；`1` 至少一条 error；`2` 参数错误 / `--root` 不存在 / 显式路径不存在或读取失败。

`--json` 形状：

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

编程 API（`@kikojs/check`）：

```ts
import { checkSource, checkProject, formatDiagnostics, runCli } from "@kikojs/check"

const diagnostics = checkSource("src/App.tsx", source) // 同步；语法错误返回 parseError 诊断
const result = await checkProject(".", { files: ["src"], all: false })
const text = formatDiagnostics(result) // 无诊断返回空字符串
const code = await runCli(["src", "--json"], { cwd, stdout, stderr }) // 返回退出码，不 process.exit
```

`checkSource(file, source)` 的 `file` 原样写入诊断并影响语法模式判断，不要求文件存在；`checkProject(root, opts)` 诊断按 `file, line, column, code` 排序，`file` 为相对 root 的 posix 路径，root / 显式路径不存在会抛错；`CheckOptions = { files?: string[], all?: boolean }`（`files: []` 表示不检查任何文件）。

## 文件发现与过滤

不传 paths 时在 root 下依次寻找 `src`、`app`、`examples`、`pages`、`components`（存在几个扫几个；都不存在时回退扫 root），递归收集 `.ts/.tsx/.js/.jsx`。始终忽略 `node_modules`、`dist`、`.kiko`、`.git`、`.next`、`coverage`、`build`。

默认只检查 **kiko 文件**：源码含 `@jsxImportSource @kikojs/dom` pragma，或通过 `import` / `export ... from` / `require` 引用 `@kikojs/dom` 或 `@kikojs/router`（含子路径，如 `@kikojs/dom/server`）。`--all` 跳过过滤；显式 `files` 仍默认做 kiko 过滤，除非 `all: true`。

## 规则表

| code                | 级别    | 触发                                                                                                                                                                    | kiko 修复                                                                                        |
| ------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `useReactHook`      | error   | 从 `react` 导入或调用 `useState`/`useEffect`/`useMemo`/`useCallback`/`useContext`/`useReducer`/`useRef`/`useLayoutEffect`（含别名、`React.*` 调用；type-only 导入除外） | `createSignal` / `computed` / `effect` / `onMount` / `onCleanup` / `createStore` / 模块级 signal |
| `signalGetInJsx`    | warning | JSX 子节点或属性表达式中直接出现无参 `.get()`，且与 JSX 之间没有嵌套函数                                                                                                | 直接传 signal / computed 给 JSX，或把派生放 `computed()` / `Show` / `For`                        |
| `showForGetter`     | error   | `<Show when={() => ...}>` / `<For each={() => ...}>`（支持别名与命名空间标签）                                                                                          | 传值或响应式源本身（`<Show when={signal}>`）；需要派生先 `computed`                              |
| `functionChildren`  | error   | 普通元素（原生元素、`<style>`、导入的 `Style`/`Fragment`）或 JSX Fragment 的 children 槽位是箭头/函数表达式                                                             | 只有 `Show`/`For`/`ErrorBoundary`/`Suspend`/`NoSSR` 接受渲染 thunk；普通元素写 JSX/值            |
| `keyProp`           | warning | 任意 JSX 元素/组件上的 `key` 属性                                                                                                                                       | kiko 不做 reconciliation；列表用 `<For each={items} getKey={item => item.id}>`                   |
| `paramsSnapshot`    | warning | 直接 `useParams()`/`useQuery()`/`useLocation()`/`useRoute()` 后立即读字段（成员访问链，含 `useRoute().params.id`、`snap["id"]`）                                        | `computed(() => useParams().id)`，或把整个快照作为响应式源/子节点                                |
| `signalSetUpdater`  | warning | 单参数 `.set(箭头/函数表达式)`                                                                                                                                          | `Signal.State.set` 不支持函数式更新：`sig.set(sig.get() + 1)` / `computed`                       |
| `jsxConditional`    | warning | JSX 表达式容器内 `test && <JSX>` 或返回 JSX 的三元表达式，且 `test` 不是布尔字面量                                                                                      | 条件渲染用 `<Show when={...} fallback={...}>`，列表用 `<For>`                                    |
| `storeDirectAssign` | warning | 对可识别的 `createStore` 变量直接赋值/更新属性或元素（`store.x = v`、`store.user.name = v`、`store.arr[0] += 1`、`store.x++`）                                          | `store.x.set(v)` / `store.x.signal.set(v)`；嵌套替换 `store.user.set({...})`                     |
| `parseError`        | error   | 源码语法错误（oxc 无法解析）                                                                                                                                            | 修复语法后重跑；此时不再运行其他规则                                                             |

React 习惯的完整对照见根技能 `skills/kiko/SKILL.md` 的「React 习惯反例」。

## 低误报设计（为什么不会乱报）

- `useReactHook` 只认从 `react` 默认/命名空间导入的绑定（或字面量 `React`）；`import type` / `import { type X }` 不告警。
- `signalGetInJsx` 只查无参 `.get()`；事件处理器、渲染 thunk、`computed(() => sig.get())` 等嵌套函数内跳过，`.get(1)`（如 `Map.get(key)`）不命中。
- `showForGetter` 只对箭头/函数表达式字面量告警；传标识符（如 `when={getter}`）无法静态判断，不告警（运行时仍会抛）。
- `functionChildren` 只查原生元素（小写开头，含自定义元素）、JSX Fragment、`<style>` 与从 `@kikojs/dom` 导入的 `Style`/`Fragment`；控制流组件与自定义组件不告警。
- `paramsSnapshot` 只匹配「调用后立即成员访问」；先存变量、解构、`.get()` 快照读取不告警；`computed`/`derived`/`effect`/`watch`/`watchValue` 回调内字段访问不告警（会被底层信号追踪）。
- `signalSetUpdater` 只匹配单参数 `.set(fn)`；`map.set(key, value)` 双参数不命中。
- `jsxConditional` 在表达式内部递归查找（如 `a && (b ? <X/> : <Y/>)`），但遇到函数/箭头或 JSX 元素即停止；`map(...)`、`computed` 与控制流 thunk 内不告警；控制流组件的静态 children 中的条件仍告警。
- `storeDirectAssign` 只跟踪由 `createStore`（含别名/命名空间调用）直接初始化的变量；函数参数、解构或无法识别的变量不告警。

## 与运行时 / 测试配合

- 机械可查的交给 `kiko-check`；运行时仍保留 fail-fast：Show/For getter 抛 `TypeError`、普通元素函数 children 抛 `TypeError`、store 直接赋值/push/delete/带参 get/set 抛 `TypeError`、keyed For 重复 key 抛 `TypeError`。
- 在 CI / 提交前运行 `kiko-check --json src` 或 `kiko check`（退出码 1 即有 error 阻断）；编辑器/agent 可读取 JSON 按 `hint` 修复。
- 行为验证用 `@kikojs/testing`（`mount` / `hydrateStrict`），见 `kiko/testing`。

## 限制

- 纯 AST 启发式，不做类型分析：无法确认 `.get()` 接收者是否确为信号（任意无参 `.get()` 在 JSX 中都会告警）；无法跟踪跨文件导入的组件别名；`showForGetter` 对标识符 getter 不报。
- `functionChildren` 按运行时契约区分普通元素/值槽位与接受 thunk 的控制流/自定义组件；自定义组件若把函数 children 直接渲染到普通元素，运行时仍抛错，但检查器不越权判断。
- 不提供自动修复、格式化或完整 React/TypeScript lint 能力。
- 规则表与检查范围以 `packages/check/README.md` 为准；新增规则时同步此 skill 与根 SKILL 的 React 反例。
