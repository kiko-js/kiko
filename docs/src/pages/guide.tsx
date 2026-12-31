/**
 * 指南页：从静态 guide.html 迁移的纯客户端组件版本。
 * 结构（section id / 锚点 / 文案）与原静态页 1:1 对应。
 */
import { render } from "@kikojs/dom"
import { Layout, Toc } from "../shared"
import { Code, CodeBlock } from "../code"
import type { TocItem } from "../shared"

const TOC: TocItem[] = [
  { id: "overview", label: "设计理念" },
  { id: "install", label: "安装" },
  { id: "first", label: "第一个组件" },
  { id: "reactivity", label: "响应式渲染" },
  { id: "control", label: "控制流" },
  { id: "async", label: "错误与异步" },
  { id: "style", label: "scoped 样式" },
  { id: "tailwind", label: "结合 Tailwind CSS" },
  { id: "htm", label: "无构建环境" },
  { id: "lifecycle", label: "生命周期与清理" },
  { id: "state", label: "状态管理" },
  { id: "ecosystem", label: "生态" },
  { id: "next", label: "下一步" },
]

render(
  <Layout page="guide" mainClass="api-grid">
    <Toc items={TOC} />
    <div>
      <section id="overview" class="api-section">
        <h2>设计理念</h2>
        <p>
          kiko 是一个基于
          <a
            href="https://github.com/nicolo-ribaudo/signal-polyfill"
            target="_blank"
            rel="noopener"
          >
            signal-polyfill
          </a>
          （TC39 Signals 提案）的细粒度响应式 DOM 库。JSX 直接编译为真实 DOM 节点——没有虚拟
          DOM，没有 reconciliation。理解以下三条原则，就掌握了 kiko 的全部心智模型：
        </p>
        <ul style="color: var(--muted)">
          <li>
            <strong>无虚拟 DOM：</strong>JSX 工厂直接创建 <code>HTMLElement</code> /
            <code>Text</code> 节点，挂载后就是真实 DOM，没有 diff 过程。
          </li>
          <li>
            <strong>组件体惰性物化：</strong>没有 re-render 循环，组件体在消费点执行一次（挂载、
            父元素构建、控制流分支或水合采纳）。children 不先于父组件求值，未展示的分支 （如
            <code>Show</code> 的 fallback）组件体不执行；响应式由嵌入的 signal 细粒度驱动。
            需要节点对象时用 <code>realize()</code> 显式物化，或组件级 <code>ref</code> 拿根元素。
          </li>
          <li>
            <strong>标准信号：</strong>所有 API 返回标准 <code>Signal.State</code> /
            <code>Signal.Computed</code>，与 TC39 提案兼容，任何消费标准信号的库都可以互操作。 store
            节点、<code>For</code> 的 <code>item</code> / <code>index</code> 访问器与路由快照
            也是响应式节点（<code>isSignal</code> 识别），可直接作为 JSX / <code>Show</code> /{" "}
            <code>For</code> / props 的响应式源。
          </li>
        </ul>
        <div class="note">
          数据流：signal 写入 → 调度器批量刷新 → 对应绑定的
          <code>Watcher</code> 触发 → 更新单个文本节点 / 属性 / 子树。组件函数本身不会重新执行。
        </div>
      </section>

      <section id="install" class="api-section">
        <h2>安装</h2>
        <p>kiko 的核心是两个包，按需安装；全栈与工具链包按项目需要添加：</p>
        <CodeBlock src="./assets/snippets/install.sh" lang="shell" />
        <ul style="color: var(--muted)">
          <li>
            <code>@kikojs/signal</code> — 信号原语、computed、effect、batch、createStore
            等应用层状态工具。
          </li>
          <li>
            <code>@kikojs/dom</code> — JSX 工厂、render、Show / For / Style / htm 等 DOM 能力。
            <strong>不依赖</strong> @kikojs/signal，自包含。
          </li>
          <li>
            <code>@kikojs/router</code> — 声明式路由与 loader / action / head / 错误态。
          </li>
        </ul>
        <p>
          要搭全栈应用或使用工具链，再安装对应的包（详见 <a href="./tooling.html">工具链页</a>）：
        </p>
        <CodeBlock src="./assets/snippets/tooling-install.sh" lang="shell" />
        <ul style="color: var(--muted)">
          <li>
            <code>@kikojs/app</code> + <code>@kikojs/cli</code> — 请求级 SSR / SSG 与
            <code>kiko dev/build/start/generate/preview/check</code>；<code>create-kiko</code>{" "}
            可生成模板。
          </li>
          <li>
            <code>@kikojs/devtools</code> — 开发期自省端点与 MCP；<code>kiko dev</code> 自动接入。
          </li>
          <li>
            <code>@kikojs/check</code> — 静态检查 React 习惯反例；<code>@kikojs/testing</code> —
            无头测试（mount / renderHTML / hydrateStrict）。
          </li>
        </ul>
        <p class="note">
          <code>signal-polyfill</code> 是各包的 peer
          dependency；同一运行时只能有一份实例（入口加载时 做单例检查，重复副本会抛错）。
          <code>@kikojs/hmr</code> 是 <code>@kikojs/dom</code> 的可选 peer，仅使用 HMR
          接线层时需要。
        </p>
        <p>
          在 <code>tsconfig.json</code> 中配置 JSX 编译目标（也可用文件顶部注释替代）：
        </p>
        <CodeBlock src="./assets/snippets/tsconfig.json" lang="json" />
        <p class="note">
          不想配置编译器？<code>dom</code> 标签模板可以在运行时完成同样的翻译，见
          <a href="#htm">无构建环境</a>。
        </p>
      </section>

      <section id="first" class="api-section">
        <h2>第一个组件</h2>
        <p>
          组件就是一个接收 props、返回 DOM 节点的普通函数。<code>createSignal</code>
          创建可写状态（来自 <code>@kikojs/signal</code> 或 <code>@kikojs/dom</code> 均可，
          两者都参与 SSR 信号捕获/恢复与 HMR 复用），<code>render</code> 把组件树挂载进容器：
        </p>
        <CodeBlock src="./assets/snippets/counter.tsx" lang="tsx" />
        <p>
          点击按钮时只有显示数字的 <code>{"<span>"}</code> 文本节点更新——组件函数不会重新执行，
          也不会有任何 diff 开销。这是 kiko 的核心工作方式。
        </p>
      </section>

      <section id="reactivity" class="api-section">
        <h2>响应式渲染</h2>
        <p>signal 可以出现在 JSX 的任何位置，运行时自动为每个绑定创建 watcher：</p>
        <CodeBlock src="./assets/snippets/dom-props.tsx" lang="tsx" />
        <table>
          <thead>
            <tr>
              <th>位置</th>
              <th>行为</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>children</code> 中
              </td>
              <td>signal 值 → 创建 Text 节点并订阅；值变化时更新该文本节点。</td>
            </tr>
            <tr>
              <td>
                <code>children</code> 中，值为 <code>Node</code> / 数组
              </td>
              <td>
                基于 marker 的<strong>结构替换</strong>
                ：signal 变化时整棵子树被替换（无需手动 DOM 操作，Show / For 的底层机制）。
              </td>
            </tr>
            <tr>
              <td>任意 prop</td>
              <td>值变化时细粒度更新属性（class、style、事件、data-* 等）。</td>
            </tr>
            <tr>
              <td>响应式节点（store 节点 / For 访问器 / 路由快照）</td>
              <td>
                与标准 signal 同等对待（<code>isSignal</code> 识别）。例如{" "}
                <code>{"<div>{store.name}</div>"}</code> 直接订阅，无需 <code>.signal</code>；
                <code>.signal</code> / <code>.get()</code> 仍然可用。
              </td>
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
          </tbody>
        </table>
        <div class="note">
          事件处理器（<code>onXxx</code>）的值也可以是 signal：变化时旧监听器会被移除、新监听器
          生效，不会重复绑定造成泄漏。委托 handler 的 <code>e.currentTarget</code> 是持有该 handler
          的元素（调用期间临时遮蔽、之后恢复）；capture / 非冒泡事件的直接监听器随节点
          清理一并移除。
        </div>
      </section>

      <section id="control" class="api-section">
        <h2>控制流</h2>
        <p>
          kiko 没有模板指令。条件与列表通过<strong>组件</strong>
          表达，内部仍然只是信号 + 真实 DOM：
        </p>
        <h3>Show — 条件渲染</h3>
        <CodeBlock src="./assets/snippets/dom-show.tsx" lang="tsx" />
        <p>
          没选中的分支不会执行，直接写组件即可。需要用到 <code>when</code> 的值时， 再把{" "}
          <code>children</code> 写成函数。注意 JSX 表达式在 JSX 构造时就已求值——
          <code>{"<Show when={false}>{expensive()}</Show>"}</code> 里的 <code>expensive()</code>{" "}
          仍会在父组件体执行；只有把内容放进渲染 thunk（函数）才会延迟到分支需要时执行（静态
          分支的节点首次显示时才构造，但其中的 JavaScript 表达式已在父组件体求值）：
        </p>
        <table>
          <thead>
            <tr>
              <th>写法</th>
              <th>语义</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>{"<Show when={c}><A /></Show>"}</code>
              </td>
              <td>条件成立时显示，平时不执行。</td>
            </tr>
            <tr>
              <td>
                <code>{"<Show when={c}>{v => <A x={v} />}</Show>"}</code>
              </td>
              <td>需要把条件的值传给分支内容时写成函数。</td>
            </tr>
            <tr>
              <td>
                <code>{"<Show when={c} fallback={v => <Empty reason={v} />}>…</Show>"}</code>
              </td>
              <td>
                函数 fallback 收到当前假值；函数 children / fallback 在每次 <code>when</code>{" "}
                通知时重跑，换出即释放。
              </td>
            </tr>
            <tr>
              <td>
                <code>{"<For each={list}>{item => <Row v={item} />}</For>"}</code>
              </td>
              <td>
                <code>For</code> 给每条数据生成界面，所以 children 是一个函数。
              </td>
            </tr>
            <tr>
              <td>
                <code>{"<NoSSR fallback={skel}><Except /></NoSSR>"}</code>
              </td>
              <td>服务端只输出骨架，组件在客户端填充时才创建。</td>
            </tr>
          </tbody>
        </table>
        <div class="note">
          静态（非函数）children / fallback 在换出期间保留绑定与副作用，换回复用；函数形式每次{" "}
          <code>when</code> 通知重跑、换出时释放。判断按 JS 真值（<code>NaN</code> / <code>0n</code>{" "}
          为假）；<code>when</code> 必须传值或信号/响应式节点，传 getter 函数（
          <code>when=&#123;() =&gt; …&#125;</code>）会报错，请改用 <code>computed</code> 或直接传
          signal / 响应式节点。
        </div>
        <h3>父组件内按业务选择子分支</h3>
        <p>
          组件函数只跑一次，写在里面的 <code>if</code> 不会跟着数据变。想让父组件按数据选分支，
          把分支包一层信号即可：
        </p>
        <CodeBlock src="./assets/snippets/dom-patterns.tsx" lang="tsx" />
        <p>
          写在属性里的表达式会先算好再传进去。费时的计算包一层函数传进去，在组件里调用它：
          <code>{"<Foo v={() => expensive()} />"}</code>。
        </p>
        <h3>For — 列表渲染</h3>
        <CodeBlock src="./assets/snippets/dom-for.tsx" lang="tsx" />
        <p>
          <code>index</code> 是响应式访问器，调用返回当前是第几行；非 keyed 模式下重排时也会
          更新。数据换顺序时，各行会跟着移动，不会重建；有重复数据时整体重建。数据有唯一 id、 希望按
          id 复用行时传 <code>getKey</code>：此时 children 的 <code>item</code> 与{" "}
          <code>index</code> 都是响应式访问器，可调用 / <code>.get()</code>，也可直接{" "}
          <code>{"{item}"}</code> / <code>{"{index}"}</code> 绑定；对象字段用{" "}
          <code>computed(() =&gt; item().field)</code> 保持响应式。keyed 模式出现重复 key 会抛{" "}
          <code>TypeError</code>（详见<a href="./dom.html#for">dom API 参考</a>）。
        </p>
      </section>
      <section id="async" class="api-section">
        <h2>错误与异步</h2>
        <h3>ErrorBoundary — 渲染错误边界</h3>
        <CodeBlock src="./assets/snippets/dom-errorboundary.tsx" lang="tsx" />
        <div class="note">
          <code>children</code> 直接写组件。重试时想让内容重新创建一次，再把
          <code>children</code> 包成函数。
        </div>
        <div class="note">
          函数形式的 <code>children</code> 是渲染 thunk，会被放进 <code>Signal.Computed</code>
          ：thunk 内读取的 signal 变化时，thunk 会重跑并重建子树。直接传组件函数（
          <code>children: Comp</code>）且组件体读取 signal
          时，组件函数也会重跑；保持「组件只执行一次」的写法是{" "}
          <code>&lt;ErrorBoundary&gt;&lt;Comp /&gt;&lt;/ErrorBoundary&gt;</code>。
        </div>
        <h3>Suspend — 异步挂起</h3>
        <CodeBlock src="./assets/snippets/dom-suspend.tsx" lang="tsx" />
        <div class="note">
          <code>children</code> 可以是 Promise、节点、<strong>信号/响应式节点</strong>
          或渲染 thunk：信号值变化时 Suspend 会重新挂起，迟到的旧结果被丢弃并清理；
          <code>fallback</code> 也可以是渲染 thunk。组件函数仍只执行一次，异步刷新由信号驱动。
        </div>
      </section>

      <section id="style" class="api-section">
        <h2>scoped 样式</h2>
        <p>
          <code>{"<style>"}</code> 默认启用 Vue 风格的 scoped 模式：选择器被改写并限定到
          <strong>最近祖先元素</strong>（该元素自动获得 <code>data-kiko-vN</code>
          属性）。Show / For 动态插入的节点自动被覆盖，无需模板编译器。加
          <code>global</code> 属性则直接全局注入：
        </p>
        <CodeBlock src="./assets/snippets/dom-style.tsx" lang="tsx" />
        <table>
          <thead>
            <tr>
              <th>写法</th>
              <th>含义</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>.card</code>
              </td>
              <td>匹配作用域根元素及其子孙。</td>
            </tr>
            <tr>
              <td>
                <code>{"& .title"}</code>
              </td>
              <td>
                <code>{"&"}</code> 即作用域根元素本身。
              </td>
            </tr>
            <tr>
              <td>
                <code>:deep(.x)</code> / <code>:global(.x)</code>
              </td>
              <td>穿透作用域，保持无作用域。</td>
            </tr>
            <tr>
              <td>
                <code>{"<style global>"}</code>
              </td>
              <td>整段样式不做改写，全局注入。</td>
            </tr>
          </tbody>
        </table>
        <p>
          实现基于构造式样式表（<code>adoptedStyleSheets</code>），不支持的环境自动降级为真实
          <code>{"<style>"}</code> 元素。完整规则见
          <a href="./dom.html#style">dom API 参考</a>。
        </p>
      </section>

      <section id="tailwind" class="api-section">
        <h2>结合 Tailwind CSS</h2>
        <p>
          kiko 的 JSX 直接输出真实 DOM 与原生 <code>class</code> 属性，和
          <a href="https://tailwindcss.com" target="_blank" rel="noopener">
            Tailwind CSS
          </a>
          （v4）配合不需要任何适配层。推荐使用 Vite：<code>@tailwindcss/vite</code> 负责扫描
          源码并按需生成工具类，<code>@kikojs/hmr/vite</code> 提供组件级热替换（仅开发期
          生效，生产构建不注入 HMR 胶水）。
        </p>
        <h3>安装与配置</h3>
        <Code code="bun add -D tailwindcss @tailwindcss/vite" lang="shell" />
        <p>
          若同时启用 kiko 的 Vite HMR，再安装 <code>@kikojs/hmr</code> 及其可选 peer
          <code>oxc-parser</code>，然后在 Vite 配置里挂上两个插件：
        </p>
        <Code code="bun add -D @kikojs/hmr oxc-parser" lang="shell" />
        <CodeBlock src="./assets/snippets/tailwind-vite-config.ts" lang="ts" />
        <p>
          CSS 入口只要一行 <code>@import "tailwindcss";</code>，在应用入口（如
          <code>main.ts</code>）<code>import "./style.css"</code> 即可。Tailwind v4 默认自动
          扫描项目源码，无需 <code>tailwind.config.js</code> 或 <code>content</code> 配置：
        </p>
        <CodeBlock src="./assets/snippets/tailwind.css" lang="css" />
        <div class="note">
          Tailwind v4 的配置写在 CSS 里（<code>@theme</code> / <code>@source</code>
          等），不再自动读取 JavaScript 配置文件；旧的 <code>tailwind.config.js</code>
          若仍需要，只能用 <code>@config</code> 显式加载。
        </div>
        <h3>在组件里使用</h3>
        <p>
          <code>class</code> 与 <code>className</code> 等价（都映射到 DOM 的<code>class</code>{" "}
          属性），都能直接绑定字符串、signal 或 computed。工具类只是普通字符串：静态样式照常写在 JSX
          上，选中态等随状态变化的类名用 <code>computed</code>
          派生并绑定到 <code>class</code>，更新时只改该属性，组件体不会重跑：
        </p>
        <CodeBlock src="./assets/snippets/tailwind-app.tsx" lang="tsx" />
        <h3>类名扫描与动态类名</h3>
        <p>
          Tailwind 按<strong>纯文本</strong>扫描源码并只生成完整出现的类名，不会执行你的 JS。因此{" "}
          <code>{"`bg-${tone}-500`"}</code> 这类运行时拼接的类名不会被生成，对应样式
          会悄悄缺失。需要按数据切换样式时，用<strong>完整类名字符串的查表映射</strong>，或在{" "}
          <code>computed</code> 里写完整字面量：
        </p>
        <CodeBlock src="./assets/snippets/tailwind-classes.ts" lang="ts" />
        <p>
          类名来自自动扫描范围之外（monorepo 共享组件库、后端返回、运行时拼接）时，在 CSS 文件里用{" "}
          <code>@source</code> 补充扫描目录，或用
          <code>@source inline("...")</code> 显式列出必须生成的类名（对应 v3 的 safelist）。
        </p>
        <h3>与 kiko scoped 样式共存</h3>
        <ul style="color: var(--muted)">
          <li>
            <strong>Tailwind 工具类是全局的：</strong>生成在构建产出的 CSS 里，不带 kiko
            作用域；组件的 <code>{"<style>"}</code> 仍只作用于最近祖先元素（自动加{" "}
            <code>data-kiko-vN</code>），两者可以同时使用。
          </li>
          <li>
            <strong>
              <code>@apply</code> 不能写进 kiko 的 <code>{"<style>"}</code>：
            </strong>
            kiko 的 <code>{"<style>"}</code> 内容是运行时 JS 字符串，不经过 Vite / Tailwind
            处理，其中的 <code>@apply</code> 会被浏览器当作未知 at-rule 忽略。需要{" "}
            <code>@apply</code> 时写在 CSS 文件里（Tailwind 会处理）；在
            <code>{"<style>"}</code> 里请写普通 CSS 或直接使用工具类。
          </li>
          <li>
            <strong>层叠顺序：</strong>Tailwind v4 把样式放进原生级联层（
            <code>@layer theme, base, components, utilities</code>）；kiko 的
            <code>{"<style>"}</code> 通过 <code>adoptedStyleSheets</code> 注入，是
            <strong>未分层</strong>样式。按 CSS 级联规则，未分层规则优先于所有分层规则（与
            选择器特异性和源码顺序无关），所以同一属性上 scoped 样式会压过 Tailwind 工具类。
            想让工具类覆盖自定义组件样式，就把自定义 CSS 放进全局 CSS 文件的
            <code>@layer components</code> 中，或避免在 <code>{"<style>"}</code> 里声明同一属性。
          </li>
        </ul>
        <h3>不用 Vite：Bun + Tailwind CLI</h3>
        <p>
          Bun 内置打包器不解析 Tailwind 指令。不用 Vite 时，安装
          <code>@tailwindcss/cli</code> 单独编译 CSS，再在 HTML 里引入产物：
        </p>
        <Code code="bun add -D tailwindcss @tailwindcss/cli" lang="shell" />
        <Code
          code="bunx @tailwindcss/cli -i src/style.css -o dist/style.css --watch"
          lang="shell"
        />
        <p>
          <code>src/style.css</code> 仍是上面的 <code>@import "tailwindcss";</code>。若用 Vite
          但想以 Bun 作为运行时，直接 <code>bunx --bun vite</code> 即可，插件配置不变。
        </p>
        <h3>SSR / SSG</h3>
        <p>
          Tailwind 在构建期生成 CSS；kiko 的 <code>class</code> / <code>className</code>
          最终都是普通 DOM 属性，SSR 与客户端序列化规则一致，服务端渲染出的 HTML 直接带类名，水合后{" "}
          signal 驱动的 computed 类名照常更新。SSR / 静态站点只需确保页面 HTML 引入了编译后的
          Tailwind CSS（Vite 构建会自动注入）；水合本身不需要任何 Tailwind 专用配置。
        </p>
      </section>

      <section id="htm" class="api-section">
        <h2>无构建环境</h2>
        <p>
          没有 JSX 编译器（纯浏览器、无构建脚本、REPL）？可以结合
          <a href="https://github.com/developit/htm" target="_blank" rel="noopener">
            htm
          </a>
          在<strong>运行时</strong>完成同样的翻译。kiko 不内置 htm 适配器：自行安装 htm，写约 10
          行胶水代码把它接到 <code>jsx</code> 工厂，产出的元素与 JSX 编译完全等价——组件、
          信号、scoped 样式、Show / For 行为完全一致：
        </p>
        <Code code="bun add htm" lang="shell" />
        <CodeBlock src="./assets/snippets/htm.ts" lang="ts" />
        <p>
          完整可运行示例见 <a href="./examples.html#htm">示例页</a> 与<code>examples/htm</code>{" "}
          目录；语法细节与限制见
          <a href="./dom.html#htm">dom API 参考</a>。
        </p>
      </section>

      <section id="lifecycle" class="api-section">
        <h2>生命周期与清理</h2>
        <h3>挂载与卸载</h3>
        <p>
          <code>render</code> 返回 <code>dispose()</code>：卸载整棵树并清理所有 watcher、事件
          监听与清理回调；<code>render(root, container)</code> 的 <code>root</code>{" "}
          可以是节点或返回节点的 thunk（<code>hydrate</code> 同样接受节点或 thunk）。
        </p>
        <CodeBlock src="./assets/snippets/dom-render.tsx" lang="tsx" />
        <h3>ref 清理</h3>
        <p>
          ref 回调在元素的子节点追加完成后、文档连接前触发（水合期在元素采纳完成后）；返回的
          函数会被注册为清理回调，子树卸载时自动调用。对象 ref 在卸载时会把 <code>current</code>{" "}
          清回 <code>null</code>（仅当它仍指向该元素）。需要「已连接文档」的初始化请用{" "}
          <code>onMount</code>：
        </p>
        <CodeBlock src="./assets/snippets/dom-ref.tsx" lang="tsx" />
        <h3>onMount</h3>
        <p>
          <code>onMount(fn)</code> 从 <code>@kikojs/dom</code> 导出：在当前同步渲染/插入栈之后的
          微任务运行，若 owner 已被释放则跳过；回调会重新进入所属 owner，因此其中创建的{" "}
          <code>effect</code> / <code>createResource</code> / <code>onCleanup</code> 与返回的清理
          函数都随 owner 释放，错误经 <code>reportError</code> 上报。SSR 渲染窗口内是 no-op。 没有
          owner 上下文时仍会运行，但返回的清理没有归属（需自行处理）。
        </p>
        <CodeBlock src="./assets/snippets/dom-onmount.tsx" lang="tsx" />
        <h3>effect 清理</h3>
        <p>
          在 @kikojs/signal 中，effect 重跑前与 dispose 时执行 <code>onCleanup</code>：
        </p>
        <CodeBlock src="./assets/snippets/signal-cleanup.ts" lang="ts" />
        <h3>组件生命周期</h3>
        <p>
          组件体里直接创建的 <code>effect</code> / <code>createResource</code> /{" "}
          <code>onCleanup</code> 归属当前渲染建立的组件 owner：<code>render</code> /{" "}
          <code>hydrate</code> 卸载、For 条目移除、Show 函数 children / fallback 换出、路由切换时
          一起释放，不需要手动兜底（Show 静态 children / fallback 在换出期间保留绑定、换回复用，
          Show 自身 dispose 时释放）。<code>onMount</code> 回调和它创建的副作用、清理同样归属
          owner。在异步回调（
          <code>await</code> 之后、事件处理器）里创建的 <code>effect</code> /{" "}
          <code>createResource</code> 不在组件 owner 内，需要自行调用返回的 <code>dispose()</code>
          ；模块级或纯 signal 环境创建的副作用同理。SSR 渲染窗口内 <code>effect</code>、{" "}
          <code>createResource</code> 自动拉取与 <code>onMount</code> 不执行。
        </p>
        <CodeBlock src="./assets/snippets/dom-lifecycle-owner.tsx" lang="tsx" />
      </section>

      <section id="state" class="api-section">
        <h2>状态管理</h2>
        <p>
          应用层状态建议放在 <a href="./signal.html">@kikojs/signal</a>：<code>computed</code>
          派生、<code>effect</code> 副作用、<code>batch</code> 批量刷新、<code>createStore</code>
          响应式对象，全部基于标准信号：
        </p>
        <CodeBlock src="./assets/snippets/signal-computed.ts" lang="ts" />
        <CodeBlock src="./assets/snippets/signal-batch.ts" lang="ts" />
        <p class="note">
          <code>batch()</code> 合并写入，但刷新仍在微任务中：<code>batch()</code>{" "}
          返回时副作用尚未同步执行。<code>createStore</code> 节点可直接用于 JSX / <code>Show</code>{" "}
          / <code>For</code> / props（<code>isSignal</code> 识别），
          <code>.signal</code> / <code>.get()</code> 仍可用；初始输入会被深克隆，不会冻结调用方
          对象。
        </p>
        <p>
          共享状态（主题、语言、当前用户、API client）直接用<strong>模块级信号</strong>
          即可——全局可见、默认响应式、无需 Provider 嵌套。kiko 没有 re-render 周期，
          组件函数只执行一次，不存在传统 context 要解决的“避免重渲染的 prop 传递”问题：
        </p>
        <CodeBlock src="./assets/snippets/signal-context.ts" lang="ts" />
        <p>
          @kikojs/dom 的 JSX 直接消费这些标准信号——无需适配层。把 signal 放进
          <code>children</code> 或 props 即可。
        </p>
      </section>

      <section id="ecosystem" class="api-section">
        <h2>生态</h2>
        <h3>路由</h3>
        <p>
          <a href="./router.html">@kikojs/router</a> 是基于 signal 的声明式路由：路由表 + Router /
          Link / Outlet 组件，支持嵌套、动态参数、loader / action / head / 状态码、errorComponent
          错误态、invalidate / prefetch、守卫、重定向、SSR 与水合。
        </p>
        <CodeBlock src="./assets/snippets/router-basic.tsx" lang="tsx" />
        <h3>全栈与工具链</h3>
        <p>
          <a href="./tooling.html">@kikojs/app + kiko CLI</a> 把路由数据层 / head / 状态码与
          <code>@kikojs/dom/server</code> 串成请求级 SSR handler，并用同一 handler 做 SSG 预渲染；
          <code>create-kiko</code> 可生成 <code>ssr</code> / <code>spa</code> 模板。开发期用
          <code>kiko dev</code>（整页 reload + <code>/__kiko/*</code> 自省 / MCP），测试用
          <code>@kikojs/testing</code>，静态检查用 <code>kiko-check</code>。完整说明见
          <a href="./tooling.html">工具链页</a>。
        </p>
        <CodeBlock src="./assets/snippets/tooling-fullstack.sh" lang="shell" />
        <h3>热更新</h3>
        <p>
          <a href="./hmr.html">@kikojs/hmr</a> 提供 React Fast Refresh 语义的 HMR：Bun（打包插件 +{" "}
          <code>Bun.serve</code> 适配器）、Vite（<code>@kikojs/hmr/vite</code> 插件）与 Node
          接入，共享独立 <code>/hmr</code> 端点（SSE / WebSocket，纯 Fetch API）。组件原位热替换，
          信号状态保留。
        </p>
        <CodeBlock src="./assets/snippets/hmr-server.ts" lang="ts" />
        <CodeBlock src="./assets/snippets/hmr-vite.ts" lang="ts" />
        <h3>React 桥接</h3>
        <p>
          <code>ReactPortal</code> 把 React 组件嵌入 kiko 树，signal prop 变化自动触发 React
          重渲染（<code>react</code> / <code>react-dom</code> 为可选 peer 依赖）：
        </p>
        <CodeBlock src="./assets/snippets/dom-react.tsx" lang="tsx" />
        <h3>图标库</h3>
        <p>
          lucide / heroicons 的 SVG 可直接粘贴为 JSX（kiko 原生创建 SVG
          命名空间元素），字符串形式（iconify / lucide-static）用 <code>innerHTML</code>{" "}
          挂载，字体图标（Font Awesome / Material Symbols）只需引入样式：
        </p>
        <CodeBlock src="./assets/snippets/dom-icons.tsx" lang="tsx" />
        <h3>国际化</h3>
        <p>
          i18next 用一层 <strong>signal 桥</strong>接入：把当前语言暴露成 signal，语言事件 （
          <code>languageChanged</code> / <code>loaded</code>）写入它；<code>t()</code> 返回读取该
          signal 的 <code>computed</code>，绑定到 JSX 文本或属性即可响应式更新——组件体不重跑，
          也不需要 Provider：
        </p>
        <CodeBlock src="./assets/snippets/i18n-i18next.tsx" lang="tsx" />
        <p>
          SSR 下用 <code>i18next.getFixedT(lng)</code> 绑定请求语言（不要
          <code>changeLanguage()</code> 改全局实例），并把语言 signal 建在 <code>renderToPage</code>{" "}
          回调内——它会被信号捕获随 HTML 下发，水合后首帧即同一语言：
        </p>
        <CodeBlock src="./assets/snippets/i18n-i18next-ssr.tsx" lang="tsx" />
        <h3>本地示例项目</h3>
        <ul style="color: var(--muted)">
          <li>
            <code>examples/basic</code> — 计数器（Bun bundler + dev server）
          </li>
          <li>
            <code>examples/spa</code> — 单页应用：dom + signal + router（见
            <a href="./tutorial.html">教程</a>）
          </li>
          <li>
            <code>examples/htm</code> — 无构建 htm 模板字符串
          </li>
          <li>
            <code>examples/react-portal</code> — React 桥接
          </li>
          <li>
            <code>examples/fullstack</code> — 全栈应用：kiko CLI + app（loader / action / SSR / 水合
            / SSG / devtools）
          </li>
        </ul>
      </section>

      <section id="next" class="api-section">
        <h2>下一步</h2>
        <p>按需阅读各包的完整 API 参考：</p>
        <ul style="color: var(--muted)">
          <li>
            <a href="./signal.html">@kikojs/signal API 参考</a> — 信号、派生、副作用、状态
          </li>
          <li>
            <a href="./dom.html">@kikojs/dom API 参考</a> — JSX、渲染、控制流、样式
          </li>
          <li>
            <a href="./router.html">@kikojs/router API 参考</a> — 路由表、组件、守卫
          </li>
          <li>
            <a href="./hmr.html">@kikojs/hmr API 参考</a> — 独立端点、传输与状态保留
          </li>
          <li>
            <a href="./tooling.html">工具链</a> — @kikojs/app、kiko CLI、devtools/MCP、testing 与
            check
          </li>
          <li>
            <a href="./examples.html">示例页</a> — 可运行代码与实时 demo
          </li>
        </ul>
      </section>
    </div>
  </Layout>,
  document.getElementById("root")!,
)
