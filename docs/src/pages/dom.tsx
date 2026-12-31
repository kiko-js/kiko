/**
 * @kikojs/dom API 参考页（原静态 dom.html 的客户端组件版）。
 */
import { render } from "@kikojs/dom"
import type { TocItem } from "../shared"
import { Layout, Toc } from "../shared"
import { Code, CodeBlock } from "../code"

const TOC: TocItem[] = [
  { id: "overview", label: "概览" },
  { id: "install", label: "安装与配置" },
  {
    id: "jsx",
    label: "JSX 工厂",
    children: [
      { id: "jsxfactory", label: "jsx / jsxs / jsxDEV" },
      { id: "fragment", label: "Fragment" },
      { id: "props", label: "Props 处理规则" },
    ],
  },
  {
    id: "render",
    label: "渲染",
    children: [
      { id: "renderapi", label: "render" },
      { id: "ref", label: "ref 清理" },
      { id: "onmount", label: "onMount" },
      { id: "captureowner", label: "captureOwner" },
      { id: "realize", label: "realize 显式物化" },
      { id: "portal", label: "createPortal" },
    ],
  },
  {
    id: "flow",
    label: "控制流",
    children: [
      { id: "show", label: "Show" },
      { id: "for", label: "For" },
      { id: "errorboundary", label: "ErrorBoundary" },
      { id: "suspend", label: "Suspend / lazy" },
    ],
  },
  { id: "style", label: "Style — scoped css" },
  { id: "ssr", label: "SSR / hydrate" },
  { id: "htm", label: "结合 htm（无构建 JSX）" },
  { id: "react", label: "ReactPortal" },
  { id: "signals", label: "Signal 封装" },
]

render(
  <Layout page="dom" mainClass="api-grid">
    <Toc items={TOC} />

    <div>
      <section id="overview" class="api-section">
        <h2>概览</h2>
        <p>
          JSX 直接编译为真实 DOM 节点——没有虚拟 DOM，没有 reconciliation。
          组件体惰性物化：在消费点执行一次，signal 绑定细粒度驱动 DOM 更新。
        </p>
        <div class="note">
          @kikojs/dom <strong>不依赖</strong> @kikojs/signal，它重新实现了自己需要的最小 signal
          封装，保持 DOM 包自包含。如需应用层状态管理，可同时使用{" "}
          <a href="./signal.html">@kikojs/signal</a>（二者可直接互操作）。store 节点、{" "}
          <code>For</code> 访问器与路由快照等响应式节点与标准信号同等对待（
          <code>isSignal</code> 识别），可直接用于 JSX / 控制流 / props。
        </div>
      </section>

      <section id="install" class="api-section">
        <h2>安装与配置</h2>
        <Code lang="shell" code="bun add @kikojs/dom" />
        <p>
          <code>signal-polyfill</code> 是 <b>peer dependency</b>（安装时由包管理器自动带上），同一
          运行时只能有一份实例：包入口会用{" "}
          <code>globalThis[Symbol.for("kiko:signal-polyfill")]</code> 做单例检查，检测到重复副本
          直接抛错（重复副本会让 watcher / effect 静默失效）。<code>@kikojs/hmr</code> 是{" "}
          <b>可选 peer</b>，只有使用 <code>@kikojs/dom/hmr</code> 接线层时才需要安装。
        </p>
        <p>
          在 <code>tsconfig.json</code> 中设置 JSX 导入源（或使用 <code>@jsxImportSource</code>{" "}
          注释）：
        </p>
        <CodeBlock src="./assets/snippets/tsconfig.json" lang="json" />
      </section>

      <section id="jsx" class="api-section">
        <h2>JSX 工厂</h2>

        <h3 id="jsxfactory">jsx / jsxs / jsxDEV</h3>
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
                <code>jsx</code>
              </td>
              <td>
                <code>jsx(tag: string | Component, props: Props | null): Node</code>
              </td>
              <td>
                JSX 工厂，创建真实 DOM 节点。<code>Component</code> 可返回任意可渲染值（
                <code>Node</code> / <code>string</code> / <code>number</code> / <code>boolean</code>{" "}
                / <code>null</code> / <code>undefined</code> / 信号 / 响应式节点 / 数组 /
                惰性占位）；<code>JSX.Element</code> 即该可渲染形状，不再 限于 <code>Node</code>。
              </td>
            </tr>
            <tr>
              <td>
                <code>jsxs</code>
              </td>
              <td>
                <code>jsxs = jsx</code>
              </td>
              <td>多子节点 JSX 工厂（React 兼容）。</td>
            </tr>
            <tr>
              <td>
                <code>jsxDEV</code>
              </td>
              <td>
                <code>jsxDEV = jsx</code>
              </td>
              <td>开发环境 JSX 工厂。</td>
            </tr>
          </tbody>
        </table>
        <p class="note">
          类型导出：<code>Component</code>、<code>Props</code>、<code>Renderable</code>、{" "}
          <code>MaybeSignal</code>、<code>ReactiveAccessor</code> 等；
          <code>MaybeSignal&lt;T&gt;</code> 表示 <code>T | Signal | 响应式节点</code>，
          <code>ReactiveAccessor&lt;T&gt;</code> 是可调用 / <code>.get()</code> / 可直接绑定的
          响应式访问器。
        </p>
        <p>没有 JSX 编译器时可以直接调用工厂（htm 标签模板走的也是这条路）：</p>
        <CodeBlock src="./assets/snippets/dom-jsx.ts" lang="ts" />

        <h3 id="fragment">Fragment</h3>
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
                <code>Fragment(props): DocumentFragment</code>
              </td>
              <td>无包裹节点的多根内容容器。</td>
            </tr>
          </tbody>
        </table>

        <h3 id="props">Props 处理规则</h3>
        <table>
          <thead>
            <tr>
              <th>prop</th>
              <th>行为</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>children</code> 为 <code>string | number</code>
              </td>
              <td>创建 Text 节点。</td>
            </tr>
            <tr>
              <td>
                <code>children</code> 为 <code>Signal</code> / 响应式节点
              </td>
              <td>
                创建 Text 并订阅细粒度更新。store 节点、<code>For</code> 访问器与路由快照同样 适用。
              </td>
            </tr>
            <tr>
              <td>
                <code>children</code> 为 <code>Node</code>
              </td>
              <td>直接追加。</td>
            </tr>
            <tr>
              <td>
                <code>children</code> 为 <code>Array</code> 或可迭代对象（<code>Set</code> /
                Generator 等）
              </td>
              <td>
                与数组一样递归展开（字符串仍按文本）；<code>null</code> / <code>undefined</code> /
                布尔值跳过；普通对象 child 抛 <code>TypeError</code>（带自定义{" "}
                <code>toString()</code>
                的对象仍按文本）。<code>childrenToArray</code> 与 SSR 行为一致。
              </td>
            </tr>
            <tr>
              <td>
                <code>children</code> 为 <code>Signal&lt;Node | Node[]&gt;</code> / 响应式节点
              </td>
              <td>基于 marker 的结构性子树替换（Show / For 的底层机制）。</td>
            </tr>
            <tr>
              <td>
                任意 prop 值为 <code>Signal</code> / 响应式节点
              </td>
              <td>创建 watcher，值变化时细粒度更新该属性（class、style、onXxx、data-* 等）。</td>
            </tr>
            <tr>
              <td>children 为普通函数</td>
              <td>
                普通元素 / Fragment / <code>{"<style>"}</code> 的 children 槽位不接受函数（会抛{" "}
                <code>TypeError</code>）；只有控制流组件的渲染 thunk（<code>Show</code> /{" "}
                <code>For</code> / <code>ErrorBoundary</code> / <code>Suspend</code> /{" "}
                <code>NoSSR</code>）接受函数。事件处理器、<code>ref</code>、<code>getKey</code> 等
                prop 仍然接受函数；<code>For</code> 访问器这类带响应式节点标记的可调用值可正常
                作为子节点绑定。
              </td>
            </tr>
            <tr>
              <td>
                <code>onXxx</code>
              </td>
              <td>
                冒泡事件（<code>click</code>、<code>input</code>、<code>keydown</code>{" "}
                等）按类型委托到挂载根统一分发；
                <code>Capture</code> 变体与非冒泡事件（<code>focus</code>、<code>blur</code>{" "}
                等）直接 <code>addEventListener</code>；值为 signal
                时变化自动替换/移除监听器（不泄漏）。委托 handler 的 <code>e.currentTarget</code>{" "}
                是持有该 handler 的元素（调用期间临时遮蔽、之后恢复）；直接（非委托）监听器在
                节点清理时一并移除。自定义事件（<code>onMyEvent</code>）保留大小写并始终直连监听
                （可用 <code>CustomEvent(&quot;MyEvent&quot;)</code> 触发，裸 <code>jsx</code>{" "}
                元素也生效）；<code>onMyEventCapture</code> 走捕获阶段。
              </td>
            </tr>
            <tr>
              <td>
                <code>class</code> / <code>className</code>
              </td>
              <td>
                接受字符串、数字、嵌套数组、以 truthy 值为准的对象（
                <code>{"{ active: true, off: false }"}</code>） 与 <code>null</code> /{" "}
                <code>undefined</code> / 布尔；统一归一化为单个空格分隔字符串
                （折叠空白），空结果省略/移除属性。客户端、SVG、字符串 SSR、流式 SSR 与 signal
                绑定输出一致。
              </td>
            </tr>
            <tr>
              <td>
                <code>innerHTML</code>
              </td>
              <td>
                <strong>原始 HTML 内容槽</strong>（不是属性）：SSR
                不输出属性、把值原样作为元素内容； 客户端用 IDL <code>innerHTML</code>{" "}
                赋值。声明即接管内容槽（即使值为 <code>null</code> / <code>undefined</code> /{" "}
                <code>false</code>）并忽略 <code>children</code>；signal 形式客户端响应式重写、SSR
                取当前快照；raw-text 元素 （<code>script</code> 等）防结束标签注入；水合时跳过
                children 对齐与多余节点判定。 内容不转义（等同 <code>el.innerHTML = value</code>
                ）——绝不传未净化用户输入， 普通 children 文本仍自动转义。
              </td>
            </tr>
            <tr>
              <td>JSX 类型扩展</td>
              <td>
                <code>form</code> / <code>input</code> / <code>textarea</code> / <code>select</code>{" "}
                /<code>option</code> / <code>button</code> / <code>img</code>{" "}
                与常见全局属性已补全；没有宽泛 的 <code>[key: string]: unknown</code> 索引签名（
                <code>key</code> 仍被拒绝）。自定义标签 / 属性用模块声明合并扩展{" "}
                <code>HTMLAttributes</code> / <code>HTMLIntrinsicElements</code>；自定义{" "}
                <code>on*</code> 由受约束的索引接受，已知 事件签名保持严格。
              </td>
            </tr>
            <tr>
              <td>属性名映射（客户端 / SSR 共用）</td>
              <td>
                <code>className</code> → <code>class</code>；<code>ariaLabel</code> 等{" "}
                <code>aria*</code> → <code>aria-label</code>；HTML IDL 小写属性（
                <code>tabIndex</code>→ <code>tabindex</code>、<code>maxLength</code> →{" "}
                <code>maxlength</code>）；
                <code>xlink*</code> / <code>xml*</code> 走命名空间（<code>xlink:href</code>、
                <code>xml:lang</code>）；SVG 大小写敏感属性保留规范拼写（<code>viewBox</code>、
                <code>gradientUnits</code>），其余 camelCase 按 kebab-case 输出。
              </td>
            </tr>
            <tr>
              <td>
                <code>style</code> 为 <code>string | object</code>
              </td>
              <td>
                字符串直接设置；对象逐个设置 CSS 属性。键支持 camelCase 与{" "}
                <code>--custom-properties</code>，例如 <code>fontSize</code> →{" "}
                <code>font-size</code>、<code>WebkitTransform</code> →{" "}
                <code>-webkit-transform</code>、<code>msTransform</code> →{" "}
                <code>-ms-transform</code>；更新与移除走同一转换，SSR 输出保持一致。
              </td>
            </tr>
            <tr>
              <td>
                <code>dataset</code> 为 <code>object</code>
              </td>
              <td>
                映射到 <code>data-*</code> 属性（camelCase → kebab，如 <code>userName</code> →{" "}
                <code>data-user-name</code>）；signal 更新时消失的键会被移除，SSR 序列化一致。
              </td>
            </tr>
            <tr>
              <td>
                布尔属性（<code>disabled</code>、<code>checked</code>、<code>selected</code> 等）
              </td>
              <td>
                按存在性渲染，<code>false</code> / <code>null</code> 时移除。<code>checked</code> /{" "}
                <code>selected</code> 同时赋 IDL 布尔属性并同步属性，SSR / <code>outerHTML</code>{" "}
                表现一致。
              </td>
            </tr>
            <tr>
              <td>
                <code>ref</code>
              </td>
              <td>
                回调接收元素；返回函数则注册为卸载清理回调（见 <a href="#ref">ref 清理</a>）。
                在子节点追加后、文档连接前触发；对象 ref 在卸载时清回 <code>null</code>。
              </td>
            </tr>
            <tr>
              <td>
                <code>key</code>
              </td>
              <td>
                已从 JSX 类型移除：kiko 不做 reconciliation，运行时仍会忽略它。列表复用请用{" "}
                <code>For</code> 的 <code>getKey</code>。
              </td>
            </tr>
          </tbody>
        </table>
        <CodeBlock src="./assets/snippets/dom-props.tsx" lang="tsx" />
      </section>

      <section id="render" class="api-section">
        <h2>渲染</h2>

        <h3 id="renderapi">render</h3>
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
                <code>
                  render(root: Renderable | (() =&gt; Renderable), container: Element): () =&gt;
                  void
                </code>
              </td>
              <td>
                将 JSX 树挂载到 DOM 容器。<code>root</code> 可以是节点、Fragment、数组、信号或
                返回节点的 thunk。返回 <code>dispose()</code> 用于卸载并清理所有 watcher、事件
                监听与清理回调；<code>dispose()</code> 同时释放组件体里的 <code>effect</code> /{" "}
                <code>createResource</code> / <code>onCleanup</code> / <code>onMount</code> 清理。
              </td>
            </tr>
          </tbody>
        </table>
        <CodeBlock src="./assets/snippets/dom-render.tsx" lang="tsx" />

        <h3 id="ref">ref 清理</h3>
        <p>
          <code>ref</code> 回调接收 DOM 元素。如果回调返回一个函数，该函数会被注册为清理回调：当 DOM
          子树被卸载（如 <code>Show</code> / structural swap / <code>dispose</code>）时自动
          调用。intrinsic 元素的 <code>ref</code> 在元素的子节点追加完成后、文档连接前触发（仍在
          构造期间同步执行）；对象形式的 <code>ref</code>（<code>{"{ current }"}</code>）在卸载时
          会把 <code>current</code> 清回 <code>null</code>（仅当它仍指向该元素）；
          <strong>
            组件级 <code>ref</code>
          </strong>
          是 jsx 层属性（组件收不到），在组件体物化出根元素后触发一次
          （水合期在元素采纳完成后）；组件返回多节点时没有唯一根，ref 被忽略并告警。需要「已连接
          文档」的初始化请用 <code>onMount</code>。
        </p>
        <CodeBlock src="./assets/snippets/dom-ref.tsx" lang="tsx" />
        <h3 id="onmount">onMount</h3>
        <p>
          <code>onMount(fn)</code> 从 <code>@kikojs/dom</code> 导出，用于 post-render 初始化：在
          当前同步渲染/插入栈之后的<strong>微任务</strong>运行，若 owner 已被释放则跳过；回调会
          重新进入所属 owner，因此其中创建的 <code>effect</code> / <code>createResource</code> /{" "}
          <code>onCleanup</code> 与返回的清理函数都随 owner 释放，错误经 <code>reportError</code>{" "}
          上报。SSR 渲染窗口内是 no-op。 没有 owner 上下文（如模块顶层
          直接调用）时仍会运行，但返回的清理没有归属，需要自行处理。
        </p>
        <CodeBlock src="./assets/snippets/dom-onmount.tsx" lang="tsx" />
        <h3 id="captureowner">captureOwner — await 后回到原 owner</h3>
        <p>
          浏览器没有 async context：<code>await</code> 之后创建的 <code>effect</code> /{" "}
          <code>createResource</code> / <code>onCleanup</code> 不会自动归属组件。
          <code>captureOwner()</code> 捕获当前 owner 并返回一个执行器，在异步续体中通过它运行即可
          重新进入原 owner（owner 已释放时创建的资源立即回收；模块顶层无 owner 时直接调用）：
        </p>
        <Code
          lang="tsx"
          code={`import { captureOwner } from "@kikojs/dom"
import { effect } from "@kikojs/signal"

async function AsyncCard() {
  const inOwner = captureOwner()
  const data = await load()
  inOwner(() => effect(() => render(data))) // 随组件 / 分支 owner 释放
  return <div>{data.title}</div>
}`}
        />
        <h3 id="realize">realize — 显式物化</h3>
        <p>
          组件的 JSX 在放进页面时才真正创建。需要节点对象本身时用
          <code>realize(value: unknown): unknown</code> 让它立刻创建并返回节点，
          同一份反复用得到的是同一批节点。JSX 上还记着它是哪类组件、带了什么属性—— 父组件可用{" "}
          <code>childrenToArray / childTag / childProps</code>
          先挑出要显示的子组件，没选中的不会创建。
        </p>
        <Code
          lang="tsx"
          code={`import { render, realize } from "@kikojs/dom"

const el = realize(<Card />)      // 同步物化，el 是真实节点
render(<Card ref={node => console.log(node)} />, container)`}
        />
        <h3 id="portal">createPortal</h3>
        <p>
          把节点渲染到任意容器（如 <code>document.body</code>），原位置只留锚点注释。 Modal /
          Tooltip / Dropdown 需要脱离文档流时使用；锚点随宿主树一起
          dispose，移入容器的节点会被移除并清理 watcher。信号子节点先经
          <code>jsx</code> 创建再整体移入，响应式更新与清理机制不变。
        </p>
        <CodeBlock src="./assets/snippets/dom-portal.tsx" lang="tsx" />
      </section>

      <section id="flow" class="api-section">
        <h2>控制流</h2>
        <p>条件与列表通过组件表达，内部基于信号 + marker 做真实 DOM 的最小操作。</p>

        <h3 id="show">Show — 条件渲染</h3>
        <table>
          <thead>
            <tr>
              <th>Props</th>
              <th>类型</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>when</code>
              </td>
              <td>
                <code>T | null | undefined | false</code>（支持 signal / 响应式节点）
              </td>
              <td>
                条件值，按 JS 真值判断（<code>NaN</code> / <code>0n</code> 为假）。传 getter 函数会
                报错；请传值、signal / 响应式节点或 <code>computed</code>。
              </td>
            </tr>
            <tr>
              <td>
                <code>children</code>
              </td>
              <td>
                <code>Node | ((value: T) =&gt; unknown)</code>
              </td>
              <td>
                条件为真时渲染的内容。静态（非函数）分支换出时保留绑定与副作用，换回复用；函数
                分支每次 <code>when</code> 通知重跑，换出即释放。
              </td>
            </tr>
            <tr>
              <td>
                <code>fallback</code>
              </td>
              <td>
                <code>Node | ((value: T | false | null | undefined) =&gt; unknown)</code>
              </td>
              <td>
                条件为假时渲染的内容（可选）。静态分支换出时保留绑定、换回复用；函数分支每次{" "}
                <code>when</code> 通知重跑，收到当前假值，换出即释放。
              </td>
            </tr>
          </tbody>
        </table>
        <CodeBlock src="./assets/snippets/dom-show.tsx" lang="tsx" />
        <p class="note">
          <strong>求值时机：</strong>JSX 表达式在 JSX 构造时求值——
          <code>{"<Show when={false}>{expensive()}</Show>"}</code> 里的 <code>expensive()</code>{" "}
          仍会在父组件体执行；只有把内容放进渲染 thunk（函数）才延迟到分支需要时执行（组件 JSX
          仍是惰性占位）。静态 Show 分支在首次显示时才构造，但其中的 JavaScript 表达式已在父组件
          体求值。
        </p>
        <p class="note">
          <code>when</code> 为信号或响应式节点时才订阅更新：<code>{"when={count.get() > 0}"}</code>{" "}
          求值后是纯 boolean，快照后不再响应；需 <code>computed(() =&gt; count.get() &gt; 0)</code>{" "}
          或直接 <code>{"when={count}"}</code> / <code>{"when={visibleSignal}"}</code>。子节点中的{" "}
          <code>{"{count}"}</code> 另行通过 JSX 绑定响应。<code>when=&#123;() =&gt; …&#125;</code>{" "}
          这类 getter 函数会被拒绝（报错提示改用 <code>computed</code> 或直接传 signal /
          响应式节点）。
        </p>

        <h3 id="for">For — 列表渲染</h3>
        <table>
          <thead>
            <tr>
              <th>Props</th>
              <th>类型</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>each</code>
              </td>
              <td>
                <code>readonly T[] | Signal&lt;readonly T[]&gt; | 响应式节点</code>
              </td>
              <td>
                列表数据（支持 signal / 响应式节点；getter 函数会被拒绝，请改用{" "}
                <code>computed</code>）。
              </td>
            </tr>
            <tr>
              <td>
                <code>children</code>
              </td>
              <td>
                <code>(item: T, index: ReactiveAccessor&lt;number&gt;) =&gt; unknown</code>
              </td>
              <td>
                非 keyed 模式的渲染函数。<code>index</code> 是响应式访问器，可调用 /{" "}
                <code>.get()</code> / 直接 <code>{"{index}"}</code> 绑定，重排时也会更新。
              </td>
            </tr>
            <tr>
              <td>
                <code>getKey</code>
              </td>
              <td>
                <code>(item: T, index: number) =&gt; unknown</code>
              </td>
              <td>
                可选。默认按<strong>条目身份</strong>
                复用节点（对象引用换位即移动，children 不重跑；
                重复条目回退整表重建）。显式提供后进入 <strong>keyed 模式</strong>
                ：按自定义 key 复用，children 的 <code>item</code> 与 <code>index</code> 都是
                响应式访问器（可调用 / <code>.get()</code> / 直接绑定），原位更新不重跑渲染函数。
                重复 key 会抛 <code>TypeError</code>。
              </td>
            </tr>
          </tbody>
        </table>
        <p class="note">
          keyed 模式：<code>{"{item}"}</code> / <code>{"{index}"}</code> 可直接绑定；对象字段 请用{" "}
          <code>computed(() =&gt; item().field)</code> 保持响应式（
          <code>item().field</code> 本身是时点读取）。<code>getKey</code> 出现重复 key 会在
          客户端、水合与 SSR 所有渲染路径抛 <code>TypeError</code>；身份模式的重复条目仍回退整表
          重建。非 keyed 模式的 <code>item</code> 是值，<code>index</code> 在重排时响应式更新。
        </p>
        <CodeBlock src="./assets/snippets/dom-for.tsx" lang="tsx" />

        <h3 id="errorboundary">ErrorBoundary — 错误边界</h3>
        <table>
          <thead>
            <tr>
              <th>Props</th>
              <th>类型</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>children</code>
              </td>
              <td>
                <code>() =&gt; unknown</code>
              </td>
              <td>
                JSX 元素或渲染 thunk。渲染 thunk（函数）在 <code>Signal.Computed</code>{" "}
                中求值：thunk 内读取的 signal 是依赖，变化时 thunk 重跑并重建子树，其同步错误
                （初始渲染与 signal 驱动的重渲染）会被捕获。直接传组件函数（如{" "}
                <code>children: Comp</code>）且组件体读取 signal 时，组件函数同样会重跑；
                要保持组件只执行一次，请写{" "}
                <code>&lt;ErrorBoundary&gt;&lt;Comp /&gt;&lt;/ErrorBoundary&gt;</code>。
              </td>
            </tr>
            <tr>
              <td>
                <code>fallback</code>
              </td>
              <td>
                <code>unknown | ((error: unknown) =&gt; unknown)</code>
              </td>
              <td>出错时渲染的内容；函数形式接收捕获的错误。</td>
            </tr>
            <tr>
              <td>
                <code>onError</code>
              </td>
              <td>
                <code>(error: unknown) =&gt; void</code>
              </td>
              <td>错误回调（可选）。</td>
            </tr>
            <tr>
              <td>
                <code>resetSignal</code> / <code>errorSignal</code>
              </td>
              <td>
                <code>Signal.State&lt;unknown&gt;</code>
              </td>
              <td>由调用方持有的重试 / 错误信号（可选）。</td>
            </tr>
          </tbody>
        </table>
        <p class="note">
          捕获渲染路径的同步错误与异步路径错误：<code>Suspend</code> / 嵌套异步组件 promise reject、
          解析内容求值抛错，都会沿 owner 链交给最近的 <code>ErrorBoundary</code>，并可{" "}
          <code>reset</code> 重试。事件处理器 / 普通异步回调中抛出的错误仍不捕获，通过宿主{" "}
          <code>reportError</code> 上报； 边界已卸载或已处于错误态时不再接管异步错误（调用方退回{" "}
          <code>reportError</code> 并保持 fallback）。
        </p>
        <p class="note">
          JSX 写法传入的是惰性组件占位：组件体在 computed 之外物化并缓存，组件体内读取的 signal
          只驱动绑定，不会让组件函数重跑。函数形式的 <code>children</code> 则是有意设计的渲染
          thunk，thunk 内读取的 signal 会驱动整个子树重建；重试时也会重新创建。
        </p>
        <CodeBlock src="./assets/snippets/dom-errorboundary.tsx" lang="tsx" />

        <h3 id="suspend">Suspend — 异步挂起 / lazy — 代码分割</h3>
        <table>
          <thead>
            <tr>
              <th>Props</th>
              <th>类型</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>children</code>
              </td>
              <td>
                <code>
                  Promise&lt;Node&gt; | (Promise&lt;Node&gt; | Node)[] | Node | 信号 | () =&gt;
                  unknown
                </code>
              </td>
              <td>
                异步加载的内容；信号 / 响应式节点值变化时重新挂起。函数形式是渲染 thunk，每次渲染
                调用一次。
              </td>
            </tr>
            <tr>
              <td>
                <code>fallback</code>
              </td>
              <td>
                <code>Node | (() =&gt; unknown)</code>
              </td>
              <td>等待时渲染的占位内容；函数形式为渲染 thunk。</td>
            </tr>
          </tbody>
        </table>
        <p>
          当 <code>children</code> 为 Promise（或包含 Promise 的数组）时，先渲染{" "}
          <code>fallback</code>，全部 resolve 后切换到实际内容。<strong>嵌套异步组件</strong>（元素
          / 数组 / 嵌套数组里的异步组件或 <code>lazy</code>）同样被收集：每个未决 promise 先在原位放
          注释占位锚点，全部 settle 后原位替换并整批换入（期间保留 fallback）；旧代际的节点与 effect
          随代际 owner 释放；已 resolve 的异步组件按占位缓存复用。任一 promise reject
          时：若存在未失效的 <code>ErrorBoundary</code> 则由它接管（fallback / onError / reset），
          否则 <code>reportError</code> 并保持 fallback。
        </p>
        <p>
          <code>children</code> 也可以是<strong>信号</strong>
          （值可为 Promise / 数组 / 普通 节点）：信号变化时重新挂起，迟到的旧结果会被丢弃并清理其
          watcher——适合由路由参数、用户输入驱动的异步组件。响应式节点（store 节点、路由快照等）
          同样可作为 children。
        </p>
        <p class="note">
          <code>children</code> / <code>fallback</code> 也接受函数：<code>children</code>{" "}
          函数在每次渲染调用一次，<code>fallback</code> 函数作为渲染 thunk 使用。组件函数仍只执行
          一次，后续刷新由信号驱动的重新挂起完成。
        </p>
        <p>
          <code>lazy(loader): AsyncComponent</code> 提供代码分割：首次调用加载模块（并发调用
          共享同一次加载，之后走缓存；加载失败清除缓存可重试）。异步组件（含
          <code>lazy</code> 返回值）可作为 <strong>JSX 元素</strong>直接放进
          <code>Suspend</code>——<code>jsx</code> 对异步组件返回
          <code>Promise&lt;Node&gt;</code>
          ，由 Suspend 处理：
        </p>
        <p class="note">
          Promise 出现在 <code>Suspend</code> 之外会抛出
          <code>"Promise rendered outside &lt;Suspend&gt;"</code>
          ——异步内容只能挂在 Suspend 下，错位放置会在运行时立即报错而非静默渲染。
        </p>
        <CodeBlock src="./assets/snippets/dom-suspend.tsx" lang="tsx" />
      </section>

      <section id="style" class="api-section">
        <h2>Style — scoped css</h2>
        <p>
          <code>&lt;style&gt;</code> 默认启用 scoped 模式（Vue 风格）：选择器被改写并限定到
          <strong>最近祖先元素</strong>
          （包含该 style 的元素），该元素会获得唯一的
          <code>data-kiko-vN</code> 作用域属性。无需模板编译器——作用域通过后代组合器匹配， Show /
          For 动态插入的节点自动覆盖。添加 <code>global</code> 属性则不改写选择器， 直接全局注入。
        </p>
        <CodeBlock src="./assets/snippets/dom-style.tsx" lang="tsx" />
        <table>
          <thead>
            <tr>
              <th>Props</th>
              <th>类型</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>children</code>
              </td>
              <td>
                <code>string | Signal | Array</code>
              </td>
              <td>CSS 文本（支持 signal 响应式更新）。</td>
            </tr>
            <tr>
              <td>
                <code>global</code>
              </td>
              <td>
                <code>boolean</code>
              </td>
              <td>全局模式：跳过选择器改写与作用域。</td>
            </tr>
            <tr>
              <td>
                <code>nonce</code>
              </td>
              <td>
                <code>string</code>
              </td>
              <td>
                CSP nonce（降级为 <code>&lt;style&gt;</code> 元素时使用）。
              </td>
            </tr>
          </tbody>
        </table>
        <p>选择器改写规则：</p>
        <ul style="color: var(--muted)">
          <li>
            <code>.card</code> →<code>[data-kiko-v1] .card, [data-kiko-v1].card</code>
            （作用域根元素及其子孙）。
          </li>
          <li>
            <code>&amp; .title</code> → <code>[data-kiko-v1] .title</code>（<code>&amp;</code>
            即作用域根元素）。
          </li>
          <li>
            <code>:deep(.x)</code> / <code>:global(.x)</code> → 穿透，保持无作用域。
          </li>
          <li>
            <code>@media</code> / <code>@supports</code> / <code>@layer</code> /{" "}
            <code>@container</code> → 递归改写内部规则。
          </li>
          <li>
            <code>@keyframes</code> / <code>@font-face</code> / <code>@import</code> → 原样透传。
          </li>
        </ul>
        <p>
          实现基于构造式样式表：<code>new CSSStyleSheet()</code> +{" "}
          <code>document.adoptedStyleSheets</code>（Chrome 73+ / Firefox 101+ / Safari
          16.4+）；不支持时自动降级为携带改写后文本的真实 <code>&lt;style&gt;</code>
          元素。卸载时（dispose / Show 切换）自动从 adoptedStyleSheets 移除；子树重新挂载时 sheet
          会被重新 adopt。
        </p>
      </section>

      <section id="ssr" class="api-section">
        <h2>SSR — 服务端渲染</h2>
        <p>
          kiko 没有 vdom，组件函数是唯一事实来源——SSR 不做第二套渲染管线：服务端入口
          注册字符串运行时，让 <code>jsx</code> / 控制流组件改产 HTML，同一套组件代码
          双端复用。两种输出形式：
        </p>
        <table>
          <thead>
            <tr>
              <th>导出</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>renderToFragment(() =&gt; …): Promise&lt;string&gt;</code>
              </td>
              <td>片段 HTML：任意子树，不带 doctype。</td>
            </tr>
            <tr>
              <td>
                <code>
                  renderToPage(() =&gt; …): Promise&lt;&#123; html, stateScript &#125;&gt;
                </code>
              </td>
              <td>
                整页一句话：作用域 + 信号捕获 + 渲染 + 状态脚本块全包。默认走这个， 只需要片段时才用{" "}
                <code>renderToFragment</code>。
              </td>
            </tr>
            <tr>
              <td>
                <code>renderToStream(() =&gt; …): ReadableStream&lt;string&gt;</code>
              </td>
              <td>
                流式片段：同步骨架立即 flush；pending 的 <code>Suspend</code> 先输出 fallback
                区段，迟到内容以模板 + 内联脚本在流末尾原位替换，不阻塞后续同步内容。
                <code>options.signal</code> 可中止渲染，<code>options.nonce</code> 传给替换脚本。
              </td>
            </tr>
            <tr>
              <td>
                <code>renderToStreamPage(() =&gt; …): ReadableStream&lt;string&gt;</code>
              </td>
              <td>
                流式整页：与 <code>renderToPage</code> 同样的作用域 / 信号捕获，流末尾追加
                <code>kiko-state</code> 状态脚本供 <code>hydrate()</code> 自动恢复；取消流时
                停止捕获。
              </td>
            </tr>
          </tbody>
        </table>
        <p class="note">
          SSR 入口从 <code>@kikojs/dom/server</code> 导入；默认入口
          <code>@kikojs/dom</code> 不含任何 SSR 代码——客户端 bundle 只带一个约 30 字节的
          运行时桥，字符串渲染器可被 tree-shake 完全剔除；服务端 bundle 同理不含客户端
          渲染路径。组件代码两端都从 <code>@kikojs/dom</code> 导入 <code>jsx</code> /{" "}
          控制流组件，类型世界保持单一。
        </p>
        <p>
          渲染入口传<strong>函数</strong>：让 SSR 先装好当前请求的作用域，再执行组件。
        </p>
        <ul style="color: var(--muted); margin-bottom: 22px">
          <li>
            <strong>信号：</strong>取当前快照（SSR 无响应式）；props 与 children 中的信号 均支持。
            <code>@kikojs/signal</code> 与 <code>@kikojs/dom</code> 的 <code>createSignal</code>{" "}
            都会进入信号捕获/恢复；响应式节点（store 节点、<code>For</code> 访问器、路由快照）
            同样按当前快照渲染。
          </li>
          <li>
            <strong>副作用跳过：</strong>SSR 渲染窗口内 <code>effect</code> /{" "}
            <code>createResource</code> 的自动拉取 / <code>onMount</code> 均不执行（
            <code>effect</code> 返回 no-op disposer）。需要请求态数据时请在渲染前显式{" "}
            <code>load()</code> 并等待结果，或使用路由 loader。
          </li>
          <li>
            <strong>异步：</strong>
            <code>Suspend</code> 等待 promise 后再输出（完整渲染），
            <code>lazy</code> 模块自然可用；reject 时报 <code>reportError</code> 并渲染 fallback。
          </li>
          <li>
            <strong>scoped Style：</strong>scope 属性挂在最近祖先元素上，选择器改写后输出
            ——与客户端语义一致。
          </li>
          <li>
            <strong>事件处理器被丢弃</strong>（无法序列化）；<code>ref</code> / <code>key</code>{" "}
            忽略（<code>key</code> 已不在 JSX 类型中，运行时同样忽略）。
          </li>
          <li>
            <strong>客户端专属：</strong>
            <code>render</code> / <code>createPortal</code> / <code>ReactPortal</code> 在 SSR
            模式下不可用；<code>Router</code> 支持 SSR，需配合 <code>createMemoryHistory</code> +{" "}
            <code>withSSRRouter</code>（见 <a href="./router.html#ssr">router API 参考</a>）。
          </li>
          <li>
            <strong>并发安全：</strong>SSR 运行时与信号捕获/恢复槽位是进程级状态；HTTP
            并发请求必须各自包进 <code>withSSRScope</code>（<code>renderToPage</code> /{" "}
            <code>renderToStreamPage</code>{" "}
            已内含），否则请求间的信号值会互相串扰。串行使用无需包裹。
          </li>
          <li>
            <strong>请求态（cookie / 登录）：</strong>渲染器是匿名的——在 <code>withSSRScope</code>{" "}
            内先读 <code>req.headers</code>（cookie / token）， 以 props 或 context
            传进组件树；渲染期间创建的 <code>createSignal(会话派生初值)</code>{" "}
            会被信号捕获一并序列化（两个包的 <code>createSignal</code> 均可），客户端水合后首帧即
            登录态、无闪烁。请求相关状态不要放模块级 signal（跨请求污染，且创建于捕获窗口之外、
            不会被序列化）。
          </li>
        </ul>
        <CodeBlock src="./assets/snippets/dom-ssr.tsx" lang="tsx" />

        <h3 id="hydrate">hydrate — 客户端水合</h3>
        <p>
          <code>hydrate(root, container, opts?): () =&gt; void</code> 采纳 SSR 产出的现有 DOM：
          <code>root</code> 可以是节点或返回节点的 thunk（也接受片段、数组、信号与响应式 节点）。
          组件树按 SSR 输出的注释标记（<code>&lt;!----&gt;</code>、<code>&lt;!--show--&gt;</code>{" "}
          等）逐节点对齐，挂上事件监听与信号绑定， 不重建 DOM。假设客户端初始状态与 SSR
          一致（信号快照、分支选择、列表内容）。页面内嵌了信号状态脚本块 （<code>renderToPage</code>{" "}
          默认嵌入）时自动恢复；也可以显式传 <code>opts.state</code>，测试/CI 用{" "}
          <code>opts.strict</code> 把错位告警升级为 throw。失配用 <code>opts.onMismatch</code>{" "}
          接收结构化诊断（<code>kind</code> / <code>path</code> / <code>expected</code> /{" "}
          <code>found</code> / <code>recovered</code>），用 <code>opts.recover</code> 选择{" "}
          <code>"warn"</code>（只报告）或 <code>"client"</code>
          （以客户端重建/回填替换错位节点；生产环境默认且静默）。返回
          <code>dispose()</code> 用于卸载与清理。
        </p>
        <ul style="color: var(--muted); margin-bottom: 22px">
          <li>
            <strong>信号 / Show / For：</strong>采纳现有内容后照常挂 watcher，后续更新 走 marker
            交换，与客户端渲染一致。响应式节点（store 节点、<code>For</code> 访问器、路由快照）
            与信号一样可作为绑定与 <code>Show</code> / <code>For</code> 的源。
          </li>
          <li>
            <strong>Suspend / lazy：</strong>水合端用异步探针按 SSR 文档序执行惰性组件（不消费游标、
            不建 DOM）收集 promise；全部已 resolve 时直接采纳，未决时先保留 SSR / fallback 内容，
            settle 后换入；嵌套异步组件同样原位对齐。流式 SSR 落在 fallback 区段时，水合剥离区段
            标记并忽略流式传输的 <code>&lt;template data-kiko-suspend&gt;</code> /
            替换脚本，再按同样 的客户端逻辑换入内容。
          </li>
          <li>
            <strong>ErrorBoundary：</strong>同步渲染错误与异步路径（Suspend reject）由最近边界接管，
            <code>reset</code> 可重试异步 children。
          </li>
          <li>
            <strong>innerHTML / 可迭代 children / class：</strong>声明了 <code>innerHTML</code>{" "}
            的元素 由该 prop 接管内容槽（跳过 children 采纳与多余节点判定）；可迭代 children、class
            数组 / 对象与自定义事件客户端与 SSR 输出一致。
          </li>
          <li>
            <strong>Style：</strong>保留 SSR 输出的 <code>&lt;style&gt;</code> 元素与 祖先上的 scope
            属性，不做 constructable sheet 优化；水合前会先把 scope 计数器推进到 SSR 已占用的最大
            <code>data-kiko-vN</code>，客户端后续新建的 <code>&lt;Style&gt;</code> 不复用服务端 id。
          </li>
          <li>
            <strong>错位容忍：</strong>标签不匹配 / 节点不足时告警并尽力对齐，不中断水合；
            <code>recover: "client"</code> 下改为客户端重建，生产环境静默。
          </li>
          <li>
            <strong>多根 / 嵌套：</strong>每个根持有独立 <code>HydrateContext</code>
            （游标、清理登记、严格模式与恢复策略、恢复槽位），顺序水合多个 Islands 互不串扰；
            根内再调用 <code>hydrate()</code> 时不传 <code>state</code> 复用外层恢复窗口。
          </li>
          <li>
            <strong>失配诊断字段：</strong>
            <code>onMismatch</code> 收到 <code>kind</code>（<code>tag</code> /{" "}
            <code>node-type</code> / <code>text</code> / <code>marker</code> /{" "}
            <code>exhausted</code> / <code>extra</code> / <code>unsupported</code>）、{" "}
            <code>message</code>、<code>path</code>、<code>position</code>（<code>index</code> /{" "}
            <code>total</code>）、<code>expected</code> / <code>found</code> / <code>node</code>、{" "}
            <code>recovered</code>、<code>strict</code>；生产环境静默回退时仍会调用，适合上报。
          </li>
        </ul>
        <CodeBlock src="./assets/snippets/dom-hydrate.tsx" lang="tsx" />

        <h3 id="nossr">NoSSR — 静态页抠洞</h3>
        <p>
          <code>NoSSR</code>：服务端只输出 <code>fallback</code>（骨架屏），
          <code>children</code> 在服务端不执行。客户端水合采纳骨架后，微任务填充真实内容：
        </p>
        <p class="note">
          <code>children</code> 直接写组件，服务端不会执行它；也可以传函数，在客户端填充时调用
          一次。洞内异步内容请自行包 <code>Suspend</code>；宿主在填充前 dispose 会取消填充并保留
          骨架。
        </p>
      </section>

      <section id="htm" class="api-section">
        <h2>结合 htm — 无构建 JSX</h2>
        <p>
          kiko 不内置 htm 适配器。
          <a href="https://github.com/developit/htm" target="_blank" rel="noopener">
            htm
          </a>
          是一个零依赖的标签模板运行时，在不支持 JSX 的环境（纯浏览器、无构建脚本、REPL）中，把 类似
          JSX 的模板字符串翻译成 <code>h(tag, props, ...children)</code> 调用——与 JSX
          编译产物的形式一致。自行安装 htm 并写约 10 行胶水代码接到 kiko 的<code>jsx</code>{" "}
          工厂即可，之后的一切（组件、信号、
          <code>&lt;style&gt;</code> 作用域、Show / For）都是 kiko 已有的能力：
        </p>
        <Code lang="shell" code="bun add htm" />
        <CodeBlock src="./assets/snippets/htm.ts" lang="ts" />
        <ul style="color: var(--muted)">
          <li>
            插值位置：文本、属性值、引号内属性值（字符串化）、标签（<code>{"<${Component}>"}</code>
            ）、<code>{"...${props}"}</code> 展开。
          </li>
          <li>空白规则与 JSX 一致：换行锚定的纯空白文本节点被剔除。</li>
          <li>
            多根模板返回 <code>DocumentFragment</code>。
          </li>
          <li>
            限制：<code>&lt;!DOCTYPE&gt;</code> 会被当作标签（htm 限制）；动态标签名必须是完整插值（
            <code>{"<${Tag}>"}</code>）。
          </li>
        </ul>
      </section>

      <section id="react" class="api-section">
        <h2>ReactPortal</h2>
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
                <code>
                  {"ReactPortal(props: { component: React.ComponentType, ...rest }): HTMLElement"}
                </code>
              </td>
              <td>将 React 组件嵌入 kiko 树。Signal prop 变化自动触发 React 重渲染。</td>
            </tr>
          </tbody>
        </table>
        <div class="note">
          <code>react</code> 与 <code>react-dom</code> 是 peer dependency，仅在使用 ReactPortal
          时由项目提供。从 <code>@kikojs/dom/react-portal</code> 子路径导入。
        </div>
        <CodeBlock src="./assets/snippets/dom-react.tsx" lang="tsx" />
      </section>

      <section id="signals" class="api-section">
        <h2>Signal 封装</h2>
        <p>@kikojs/dom 重新实现了最小 signal 子集（自包含，不依赖 @kikojs/signal）：</p>
        <table>
          <thead>
            <tr>
              <th>导出</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>createSignal&lt;T&gt;(initial): Signal.State&lt;T&gt;</code>
              </td>
              <td>
                自包含的信号创建，同样参与 SSR 信号捕获/恢复与 HMR 状态复用（与{" "}
                <code>@kikojs/signal</code> 的 <code>createSignal</code> 行为一致）。
              </td>
            </tr>
            <tr>
              <td>
                <code>isSignal(value): value is WatchableSignal | 响应式节点</code>
              </td>
              <td>
                Signal 类型守卫；也识别 store 节点、<code>For</code> 访问器与路由快照等响应式 节点。
              </td>
            </tr>
            <tr>
              <td>
                <code>createWatcher(cb): Watcher</code>
              </td>
              <td>创建标准 watcher。</td>
            </tr>
          </tbody>
        </table>
        <CodeBlock src="./assets/snippets/dom-signals.ts" lang="ts" />
        <p class="note">
          对于完整的 signal 工具集（computed, effect, batch, on, emitter 等），请使用{" "}
          <a href="./signal.html">@kikojs/signal</a>。两包共享同一响应式节点约定：任意一方创建的
          signal / store 节点 / 路由快照都能被另一方的绑定、<code>Show</code> / <code>For</code>{" "}
          与控制流消费。
        </p>
      </section>
    </div>
  </Layout>,
  document.getElementById("root")!,
)
