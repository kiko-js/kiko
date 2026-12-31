import { render } from "@kikojs/dom"
import { Layout } from "../shared"
import { CodeBlock } from "../code"
import { Counter } from "../counter"

const FEATURES = [
  {
    title: "真实 DOM",
    text: "JSX 工厂直接创建 HTMLElement 与 Text 节点，没有虚拟 DOM 和 diff 开销。",
  },
  {
    title: "标准信号",
    text: "基于 signal-polyfill（TC39 Signals 提案），返回标准 Signal.State / Signal.Computed。",
  },
  {
    title: "细粒度更新",
    text: "每个 signal 绑定独立 watcher，变化时只更新对应的文本、属性或子树。",
  },
  {
    title: "scoped 样式",
    text: "<style> 默认 Vue 风格 scoped：构造式样式表 + 选择器改写，无需模板编译器。",
  },
  {
    title: "控制流组件",
    text: "Show、For、ErrorBoundary 与 Suspend，条件渲染、列表渲染、错误边界与异步挂起均基于 signal 与真实 DOM。",
  },
  {
    title: "无构建可用",
    text: "配合 htm 与一段胶水代码在运行时翻译 JSX，纯浏览器环境直接使用；React 组件也能通过 ReactPortal 嵌入。",
  },
  {
    title: "全栈工具链",
    text: "@kikojs/app 提供请求级 SSR 与 SSG；kiko CLI 负责 dev/build/start/generate/preview/check；@kikojs/devtools 提供自省与 MCP，@kikojs/testing 提供无头测试，@kikojs/check 做静态检查。",
  },
]

const DOCS = [
  {
    href: "./guide.html",
    title: "指南",
    text: "设计理念与完整上手：第一个组件、响应式渲染、控制流、scoped 样式、生命周期。",
  },
  {
    href: "./tutorial.html",
    title: "教程：Bun SPA",
    text: "从安装开始，用 Bun 搭一个 dom + signal + router 的单页应用，含路由、状态与生产构建。",
  },
  {
    href: "./signal.html",
    title: "@kikojs/signal",
    text: "状态管理 API：createSignal、computed、effect、batch、untrack、on、createStore。",
  },
  {
    href: "./dom.html",
    title: "@kikojs/dom",
    text: "DOM API：JSX 工厂、render、Show / For / ErrorBoundary / Suspend、Style、htm。",
  },
  {
    href: "./router.html",
    title: "@kikojs/router",
    text: "声明式路由：路由表、Router / Link / Outlet、hooks、loader / head、守卫、SSR 与水合。",
  },
  {
    href: "./tooling.html",
    title: "工具链",
    text: "全栈项目：@kikojs/app（SSR/SSG）、kiko CLI、create-kiko、devtools/MCP、testing 与 check。",
  },
  {
    href: "./examples.html",
    title: "示例",
    text: "可运行代码与实时 demo：计数器、控制流、htm 模板字符串、React 桥接。",
  },
]

render(
  <Layout page="index">
    <section class="hero">
      <h1>kiko</h1>
      <p>
        基于 signal-polyfill 的细粒度响应式 DOM 库。JSX 直接编译为真实 DOM，无需虚拟
        DOM，组件体惰性物化、信号驱动精准更新。
      </p>
      <div class="buttons">
        <a class="btn btn-primary" href="./guide.html">
          快速开始
        </a>
        <a class="btn btn-secondary" href="./examples.html">
          查看示例
        </a>
      </div>
    </section>

    <section>
      <div class="demo-card">
        <h2>实时计数器</h2>
        <p>下面的计数器使用 @kikojs/dom 渲染，signal 更新会自动驱动 DOM 细粒度刷新。</p>
        <Counter />
        <p class="note">无需重新执行组件函数，只有显示数字的文本节点会更新。</p>
      </div>
    </section>

    <section>
      <h2>核心特性</h2>
      <div class="features">
        {FEATURES.map(f => (
          <div class="card">
            <h3>{f.title}</h3>
            <p>{f.text}</p>
          </div>
        ))}
      </div>
    </section>

    <section>
      <h2>文档结构</h2>
      <p>从概念到 API，按需阅读：</p>
      <div class="features">
        {DOCS.map(d => (
          <div class="card">
            <h3>
              <a href={d.href}>{d.title}</a>
            </h3>
            <p>{d.text}</p>
          </div>
        ))}
      </div>
    </section>
    <section>
      <h2>最佳实践</h2>
      <div class="features">
        <div class="card">
          <h3>分支直接写组件</h3>
          <p>
            没显示的分支不会执行。{"<Show when={c}><A /></Show>"}
            即可；需要条件的值时再把 children 写成函数。注意 JSX 里的表达式仍在父组件体求值，只有
            函数 thunk 会延迟（详见
            <a href="./guide.html#control">指南·控制流</a>）。
          </p>
        </div>
        <div class="card">
          <h3>父组件内用信号选分支</h3>
          <p>
            组件函数只跑一次，里面的 if 不会跟着数据变。把分支包一层信号， 数据变化时整块自动替换。
          </p>
        </div>
        <div class="card">
          <h3>Tabs 按类型挑子组件</h3>
          <p>
            用 childrenToArray / childTag / childProps 按类型和属性挑出要显示的子组件，
            没选中的不会创建。
          </p>
        </div>
        <div class="card">
          <h3>费时的属性包一层函数</h3>
          <p>写在属性里的表达式会先算好再传进去。费时的计算包一层函数传进去，在组件里调用。</p>
        </div>
      </div>
    </section>

    <section>
      <h2>快速开始</h2>
      <p>
        安装依赖并在 TSX 中设置 <code>@jsxImportSource</code>（详见
        <a href="./guide.html#install">指南</a>）：
      </p>
      <CodeBlock src="./assets/snippets/install.sh" lang="shell" />
      <p style="margin-top: 22px">一个完整的计数器组件：</p>
      <CodeBlock src="./assets/snippets/counter.tsx" lang="tsx" />
    </section>
  </Layout>,
  document.getElementById("root")!,
)
