import { render } from "@kikojs/dom"
import { Layout, Toc } from "../shared"
import type { TocItem } from "../shared"
import { Code, CodeBlock } from "../code"

const TOC: TocItem[] = [
  { id: "overview", label: "概览" },
  { id: "install", label: "安装与导入" },
  {
    id: "basic",
    label: "基础",
    children: [
      { id: "createsignal", label: "createSignal" },
      { id: "issignal", label: "isSignal" },
    ],
  },
  {
    id: "derive",
    label: "派生计算",
    children: [
      { id: "computed", label: "computed" },
      { id: "watch", label: "toSignalValue / watchValue" },
    ],
  },
  {
    id: "effects",
    label: "副作用",
    children: [
      { id: "effect", label: "effect" },
      { id: "oncleanup", label: "onCleanup" },
      { id: "batch", label: "batch" },
      { id: "untrack", label: "untrack" },
      { id: "on", label: "on" },
    ],
  },
  { id: "state", label: "状态管理 — createStore" },
  { id: "resource", label: "异步数据 — createResource" },
  {
    id: "lowlevel",
    label: "事件与底层",
    children: [
      { id: "emitter", label: "createEmitter" },
      { id: "watcher", label: "createWatcher" },
    ],
  },
  { id: "example", label: "完整示例" },
]

const ulStyle = "color: var(--muted); margin-bottom: 22px"

render(
  <Layout page="signal" mainClass="api-grid">
    <Toc items={TOC} />
    <div>
      <section id="overview" class="api-section">
        <h2>概览</h2>
        <p>
          基于
          <a
            href="https://github.com/nicolo-ribaudo/signal-polyfill"
            target="_blank"
            rel="noopener"
          >
            signal-polyfill
          </a>
          的信号工具集。所有 API 返回标准 <code>Signal.State</code> /<code>Signal.Computed</code>{" "}
          对象，与 TC39 Signals 提案兼容，任何消费标准信号的库均可互操作。
        </p>
        <div class="note">
          <strong>适用场景：</strong>应用层状态管理、派生计算、副作用协调。
          <br />
          如需 JSX / DOM 渲染，请使用 <a href="./dom.html">@kikojs/dom</a>；组合使用见
          <a href="./guide.html">指南</a>。
        </div>
      </section>

      <section id="install" class="api-section">
        <h2>安装与导入</h2>
        <Code code="bun add @kikojs/signal" lang="shell" />
        <CodeBlock src="./assets/snippets/signal-install.ts" lang="ts" />
      </section>

      <section id="basic" class="api-section">
        <h2>基础</h2>

        <h3 id="createsignal">createSignal</h3>
        <table>
          <thead>
            <tr>
              <th>签名</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>createSignal&lt;T&gt;(initial: T): Signal.State&lt;T&gt;</code>
              </td>
              <td>
                创建可写信号，<code>.get()</code> 读取、<code>.set(v)</code> 写入。
              </td>
            </tr>
          </tbody>
        </table>
        <CodeBlock src="./assets/snippets/signal-basic.ts" lang="ts" />
        <p class="note">
          <code>@kikojs/signal</code> 与 <code>@kikojs/dom</code> 的 <code>createSignal</code>{" "}
          行为一致：都返回标准 <code>Signal.State</code>，同时参与 SSR 信号捕获/恢复与 HMR
          状态复用。在 <code>@kikojs/signal</code> 里创建的状态同样会被 SSR 序列化、水合恢复； 没有
          SSR/HMR 运行时钩子时就是普通 <code>State</code>。
        </p>

        <h3 id="issignal">isSignal</h3>
        <table>
          <thead>
            <tr>
              <th>签名</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>isSignal(value): value is Signal.State | Signal.Computed | 响应式节点</code>
              </td>
              <td>
                类型守卫，判断值是否为 signal（State 或 Computed），也识别 kiko 的响应式节点。
              </td>
            </tr>
          </tbody>
        </table>
        <p class="note">
          除标准信号外，store 节点、<code>For</code> 的 <code>item</code> / <code>index</code>{" "}
          访问器与路由快照都带 kiko 响应式节点标记，<code>isSignal</code> 对它们返回{" "}
          <code>true</code>；集合类对象（<code>Map</code> / <code>Set</code> / <code>Headers</code>{" "}
          / <code>URLSearchParams</code> 等）不会被误判为信号。
        </p>
      </section>

      <section id="derive" class="api-section">
        <h2>派生计算</h2>

        <h3 id="computed">computed</h3>
        <table>
          <thead>
            <tr>
              <th>导出</th>
              <th>签名</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>computed</code>
              </td>
              <td>
                <code>computed&lt;T&gt;(fn: () =&gt; T): Signal.Computed&lt;T&gt;</code>
              </td>
              <td>创建只读派生信号，自动追踪依赖；依赖变化时按需重算。</td>
            </tr>
          </tbody>
        </table>
        <CodeBlock src="./assets/snippets/signal-computed.ts" lang="ts" />

        <h3 id="watch">toSignalValue / watchValue</h3>
        <table>
          <thead>
            <tr>
              <th>导出</th>
              <th>签名</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>toSignalValue</code>
              </td>
              <td>
                <code>toSignalValue&lt;T&gt;(value | signal): T</code>
              </td>
              <td>读取 signal 当前值；普通值直接返回（不订阅）。</td>
            </tr>
            <tr>
              <td>
                <code>watchValue</code>
              </td>
              <td>
                <code>watchValue(value | signal, cb): Watcher | null</code>
              </td>
              <td>
                监听变化并自动追踪；对普通值立即回调一次并返回 <code>null</code>。响应式节点会
                被归一化为可监听信号。
              </td>
            </tr>
          </tbody>
        </table>
        <p class="note">
          <code>watchValue</code> 对 signal 只在<strong>变化后</strong>回调（不立即执行）；返回值
          是标准 <code>Signal.subtle.Watcher</code>，由调用方负责 <code>unwatch</code> 管理。 store
          节点、<code>For</code> 访问器与路由快照同样可以作为监听源。
        </p>
        <CodeBlock src="./assets/snippets/signal-watch.ts" lang="ts" />
      </section>

      <section id="effects" class="api-section">
        <h2>副作用</h2>

        <h3 id="effect">effect</h3>
        <table>
          <thead>
            <tr>
              <th>签名</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>effect(fn: () =&gt; void | (() =&gt; void)): () =&gt; void</code>
              </td>
              <td>
                创建副作用，自动追踪 signal 依赖并在变化后重新运行。 返回
                <code>dispose()</code> 用于手动停止。
              </td>
            </tr>
          </tbody>
        </table>
        <p>核心特性：</p>
        <ul style={ulStyle}>
          <li>
            <strong>批处理：</strong>多次 signal 写入合并为一次微任务刷新。
          </li>
          <li>
            <strong>SSR 跳过：</strong>SSR 渲染窗口内 <code>effect</code> 不执行（返回 no-op
            disposer）；需要服务端数据时请在渲染前显式 <code>load()</code> 并等待结果，或使用路由
            loader。
          </li>
          <li>
            <strong>错误隔离：</strong>单个 effect 抛出异常不影响其他 effect 或后续重跑。
          </li>
          <li>
            <strong>清理作用域：</strong>支持 <code>onCleanup</code>
            注册清理回调，重跑前逆序执行。
          </li>
        </ul>
        <CodeBlock src="./assets/snippets/signal-effect.ts" lang="ts" />

        <h3 id="oncleanup">onCleanup</h3>
        <table>
          <thead>
            <tr>
              <th>签名</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>onCleanup(fn: () =&gt; void): void</code>
              </td>
              <td>
                在当前 effect 作用域注册清理函数。重跑前逆序执行，dispose 时也执行。
                在组件体中直接调用（不在 effect 内）时，随组件卸载/分支换出执行。
              </td>
            </tr>
          </tbody>
        </table>
        <p class="note">
          <code>onCleanup</code> 的归属顺序：effect 内 → 当前 effect 作用域；否则若处在渲染层建立的
          组件 owner 内（组件体）→ 随组件卸载 / 节点回收（For 条目移除、Show 函数 children 换出、
          路由切换）释放；两者都不在则 no-op。Show 静态 children 在换出期间保留绑定、换回复用。
          <code>computed</code> 求值期间会抑制 owner 登记，避免清理泄漏到外层。在异步回调（
          <code>await</code> 之后、事件处理器）里创建的 <code>effect</code> /{" "}
          <code>createResource</code> 不在组件 owner 内，需要自行调用返回的 <code>dispose()</code>。
        </p>
        <CodeBlock src="./assets/snippets/signal-cleanup.ts" lang="ts" />

        <h3 id="batch">batch</h3>
        <table>
          <thead>
            <tr>
              <th>签名</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>batch&lt;T&gt;(fn: () =&gt; T): T</code>
              </td>
              <td>
                合并 fn 内所有 signal 写入，统一刷新一次。刷新仍在微任务中： <code>batch()</code>{" "}
                返回时 effect 尚未同步执行。
              </td>
            </tr>
          </tbody>
        </table>
        <CodeBlock src="./assets/snippets/signal-batch.ts" lang="ts" />

        <h3 id="untrack">untrack</h3>
        <table>
          <thead>
            <tr>
              <th>签名</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>untrack&lt;T&gt;(fn: () =&gt; T): T</code>
              </td>
              <td>在 fn 内读取 signal 不建立订阅关系。</td>
            </tr>
          </tbody>
        </table>
        <CodeBlock src="./assets/snippets/signal-untrack.ts" lang="ts" />

        <h3 id="on">on</h3>
        <table>
          <thead>
            <tr>
              <th>签名</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>on(deps, fn, {"{ defer? }"}): EffectFn</code>
              </td>
              <td>
                显式依赖辅助器：仅当 <code>deps</code> 中声明的依赖变化时执行 <code>fn</code>
                ，fn 内的其他读取不建立依赖。返回的 <code>EffectFn</code> 需配合
                <code>effect(on(...))</code> 使用。
              </td>
            </tr>
          </tbody>
        </table>
        <p class="note">
          <code>fn</code> 收到上一次的依赖值（首跑为 <code>undefined</code>，除非
          <code>defer: true</code> 跳过首跑）。<code>deps</code> 是 getter 函数（或 getter
          数组），例如 <code>() =&gt; store.age.get()</code>。
        </p>
        <CodeBlock src="./assets/snippets/signal-on.ts" lang="ts" />
      </section>

      <section id="state" class="api-section">
        <h2>状态管理 — createStore</h2>
        <p>
          创建细粒度响应式对象存储。基于浅克隆（shallow-copy-on-read），每层都是代理节点（proxy
          node），通过 <code>a.b.c.get()</code> 链式访问深层属性。store 节点本身是响应式节点 （
          <code>isSignal</code> 识别），可直接用于 JSX / <code>Show</code> / <code>For</code> /
          props，例如 <code>{"<div>{store.name}</div>"}</code>；底层信号仍经{" "}
          <code>node.signal</code> 暴露，<code>.get()</code> 也保留。
        </p>
        <table>
          <thead>
            <tr>
              <th>签名</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>createStore&lt;T&gt;(initial: T): Store&lt;T&gt;</code>
              </td>
              <td>
                返回嵌套响应式代理，每个节点暴露底层
                <code>Signal.State</code>（<code>node.signal</code>），节点本身也可直接作为
                响应式源。
              </td>
            </tr>
            <tr>
              <td>
                <code>ref(value)</code> / <code>isRef(value)</code>
              </td>
              <td>
                <code>ref()</code>
                包裹的值是<strong>终结点</strong>：不会被代理（保持原引用恒等），也不参与信号
                追踪（内部字段变化不会触发更新），适合类实例、自引用结构等；写入时用{" "}
                <code>.set(ref(next))</code>。
              </td>
            </tr>
          </tbody>
        </table>
        <h3>核心特性</h3>
        <ul style={ulStyle}>
          <li>
            <strong>链式访问：</strong>
            <code>store.a.b.c.get()</code> 直接访问深层属性，无需中间 <code>.get()</code>；
            <code>{"{store.a.b.c}"}</code> 也可直接绑定。
          </li>
          <li>
            <strong>直接绑定：</strong>store 节点可直接交给 JSX / <code>Show</code> /{" "}
            <code>For</code> / props，也可放进 <code>computed</code>；<code>node.signal</code>{" "}
            仍暴露底层 <code>Signal.State</code>，<code>.get()</code> / <code>.set()</code>{" "}
            照常可用。
          </li>
          <li>
            <strong>细粒度订阅：</strong>只订阅被访问的属性，修改 <code>store.age</code> 不触发
            <code>store.name</code> 的 watcher。
          </li>
          <li>
            <strong>向上传播：</strong>修改 <code>store.user.age</code> 会通知
            <code>store.user</code> 的 watcher。
          </li>
          <li>
            <strong>自动包裹：</strong>
            <code>.set()</code> 传入普通对象后，深层属性同样可链式访问
            （类型层面仍按初始形状约束）。
          </li>
          <li>
            <strong>旧引用保持有效：</strong>读取始终经过实时根节点，父级替换后旧引用读到新值。
          </li>
          <li>
            <strong>初始输入克隆：</strong>
            <code>createStore()</code> 会对普通容器做深克隆，快照冻结不会冻结调用方传入的对象；
            <code>ref()</code> 包裹的值保持原引用。
          </li>
        </ul>
        <p class="note">
          快照本身仍是深冻结的（缓存复用，重复读取同一版本直接命中），但初始输入已克隆，因此
          不会冻结调用方对象。数组按索引或 <code>store.items.length.set(n)</code> 写入会联动{" "}
          <code>length</code> 与受影响的索引信号；非索引 key 与 <code>push()</code> 等原生 mutator
          会明确抛错。在 <code>computed</code> 内写 store 会被拒绝（冷热路径一致），
          不会留下半提交状态。旧代理在其路径被裁剪失效后会拒绝读写。<code>ref()</code>{" "}
          节点是终结点，不参与信号追踪。
        </p>
        <CodeBlock src="./assets/snippets/signal-store.ts" lang="ts" />
      </section>

      <section id="resource" class="api-section">
        <h2>异步数据 — createResource</h2>
        <p>
          把异步拉取封装为 <code>data</code> / <code>loading</code> /<code>error</code>{" "}
          三个标准信号。<code>source</code>
          中的信号依赖变化时自动重新拉取，并发安全 （旧请求的迟到结果不会覆盖新请求）；
          <code>refetch()</code>
          手动重拉。
        </p>
        <table>
          <thead>
            <tr>
              <th>签名</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>createResource&lt;T&gt;(fetcher, options?): Resource&lt;T&gt;</code>
              </td>
              <td>
                <code>fetcher(source)</code> 返回 Promise；<code>data</code> /<code>loading</code> /{" "}
                <code>error</code> 均为标准信号。
              </td>
            </tr>
            <tr>
              <td>
                <code>options.initial</code>
              </td>
              <td>
                首次加载完成前 <code>data</code> 的初值（如缓存）。
              </td>
            </tr>
            <tr>
              <td>
                <code>options.source</code>
              </td>
              <td>getter：其中读取的信号依赖变化时自动重新拉取。</td>
            </tr>
            <tr>
              <td>
                <code>resource.refetch()</code> / <code>dispose()</code>
              </td>
              <td>手动重拉；停止监听与在途请求（effect 或组件内创建时自动清理）。</td>
            </tr>
            <tr>
              <td>
                <code>options.manual</code>
              </td>
              <td>
                手动模式：只关闭自动监听/自动拉取，改由 <code>load()</code> / <code>refetch()</code>{" "}
                显式驱动。
              </td>
            </tr>
            <tr>
              <td>
                <code>options.autoDispose</code>
              </td>
              <td>
                默认 <code>true</code>：在 effect 或组件内创建时随 owner 自动释放（包括{" "}
                <code>manual</code> 模式）。设为 <code>false</code> 时需自行 <code>dispose()</code>
                。
              </td>
            </tr>
          </tbody>
        </table>
        <p class="note">
          fetcher 的第二个参数是 <code>{"{ signal: AbortSignal }"}</code>：新请求、
          <code>refetch()</code> 或 <code>dispose()</code> 会中止在途请求。传给{" "}
          <code>
            fetch(url, {"{"} signal {"}"})
          </code>{" "}
          即可取消网络请求。<code>source</code> getter 里读取的信号会被追踪，fetcher
          内部的信号读取不会成为重新拉取的依赖。
        </p>
        <p class="note">
          <code>manual</code> 只关闭自动拉取，不改变 owner
          归属；需要完全手动管理生命周期时请显式传入 <code>autoDispose: false</code>。SSR
          渲染窗口内自动拉取同样被跳过（effect 不执行）， 需要服务端数据时请在渲染前显式{" "}
          <code>load()</code> 并等待结果，或使用路由 loader。
        </p>
        <CodeBlock src="./assets/snippets/signal-resource.ts" lang="ts" />
      </section>

      <section id="lowlevel" class="api-section">
        <h2>事件与底层</h2>

        <h3 id="emitter">createEmitter</h3>
        <table>
          <thead>
            <tr>
              <th>签名</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>createEmitter&lt;Events&gt;(): Emitter&lt;Events&gt;</code>
              </td>
              <td>创建类型化事件发射器（on / once / off / emit / hasListeners / clear）。</td>
            </tr>
          </tbody>
        </table>
        <CodeBlock src="./assets/snippets/signal-emitter.ts" lang="ts" />

        <h3 id="watcher">createWatcher</h3>
        <table>
          <thead>
            <tr>
              <th>签名</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>createWatcher(cb: () =&gt; void): Signal.subtle.Watcher</code>
              </td>
              <td>
                创建标准 watcher，手动 <code>watch</code> / <code>unwatch</code> 信号。
              </td>
            </tr>
          </tbody>
        </table>
        <p class="note">
          通常不需要直接使用 watcher——<code>effect</code> 与 JSX 绑定已经封装了订阅管理。
          当你需要手动控制订阅生命周期时才用到它。
        </p>
        <CodeBlock src="./assets/snippets/signal-watcher.ts" lang="ts" />
      </section>

      <section id="example" class="api-section">
        <h2>完整示例</h2>
        <p>综合使用 createSignal、computed、effect、batch、onCleanup 与 on 的购物车示例：</p>
        <CodeBlock src="./assets/snippets/signal-complete.ts" lang="ts" />
      </section>
    </div>
  </Layout>,
  document.getElementById("root")!,
)
