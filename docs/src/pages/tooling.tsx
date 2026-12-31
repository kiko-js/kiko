/**
 * @kikojs 工具链页：@kikojs/app / CLI / create-kiko / devtools(MCP) / testing / check。
 * 纯客户端渲染页面；完整契约以各包 README 与 skills/kiko 为准。
 */
import { render } from "@kikojs/dom"
import { Layout, Toc } from "../shared"
import type { TocItem } from "../shared"
import { Code, CodeBlock } from "../code"

const TOC: TocItem[] = [
  { id: "overview", label: "总览" },
  { id: "fullstack", label: "全栈项目与 CLI" },
  { id: "app", label: "@kikojs/app（SSR / SSG）" },
  { id: "devtools", label: "devtools 与 MCP" },
  { id: "testing", label: "@kikojs/testing" },
  { id: "check", label: "@kikojs/check" },
  { id: "workflow", label: "推荐工作流" },
]

render(
  <Layout page="tooling" mainClass="api-grid">
    <Toc items={TOC} />

    <div>
      <section id="overview" class="api-section">
        <h2>总览</h2>
        <p>
          kiko 的核心运行时是 <code>@kikojs/dom</code> + <code>@kikojs/signal</code> +{" "}
          <code>@kikojs/router</code>；工具链把同一套语义带到项目创建、开发、构建、部署、SSG、
          自省、测试与静态检查。每个包只负责一层，不复制渲染逻辑：
        </p>
        <div class="features">
          <div class="card">
            <h3>@kikojs/app</h3>
            <p>
              <code>createRequestHandler</code> 做 GET/HEAD 页面 SSR（路由数据 / head / 状态码 /
              安全头 / 错误页）；<code>prerender</code> / <code>generateStatic</code>{" "}
              生成可水合静态页。
            </p>
          </div>
          <div class="card">
            <h3>@kikojs/cli + create-kiko</h3>
            <p>
              <code>kiko</code> 编排 dev / build / start / generate / preview / check；
              <code>create-kiko</code> 生成 <code>ssr</code> / <code>spa</code> 模板。
            </p>
          </div>
          <div class="card">
            <h3>@kikojs/devtools</h3>
            <p>
              开发期 <code>/__kiko/*</code> 自省端点、错误 / 失配收集、overlay 与无状态 MCP
              （Streamable HTTP）。仅本地开发使用。
            </p>
          </div>
          <div class="card">
            <h3>@kikojs/testing + @kikojs/check</h3>
            <p>
              无头测试（自动 happy-dom、<code>mount</code>、<code>renderHTML</code>、
              <code>hydrateStrict</code>、<code>tick</code>、<code>waitFor</code>、
              <code>fireEvent</code>）与 基于 oxc-parser 的 React 习惯反例检查。
            </p>
          </div>
        </div>
      </section>

      <section id="fullstack" class="api-section">
        <h2>全栈项目与 CLI</h2>
        <p>
          项目约定两个入口：<code>src/app.tsx</code> 导出 <code>routes</code> 与
          <code>render(router)</code>（可选 <code>document(ctx)</code> /{" "}
          <code>getStaticPaths()</code> /<code>title</code> / <code>lang</code>）；
          <code>src/client.tsx</code> 用同一份路由创建客户端 router 并 <code>hydrate</code>。
          <code>kiko.config.ts</code> 可覆盖入口与输出目录。
        </p>
        <CodeBlock src="./assets/snippets/tooling-fullstack.sh" lang="shell" />
        <table>
          <thead>
            <tr>
              <th>命令</th>
              <th>作用</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>kiko dev [root] [--port] [--host] [--out] [--no-reload]</code>
              </td>
              <td>
                开发服务器：Bun.build 客户端到 <code>.kiko/dev</code>，Bun 直接导入
                <code>src/app.tsx</code>；文件变化重建 + 服务端模块代际重载 + SSE
                <code>/__kiko/hmr</code> 整页 reload；自动接入 devtools 与 overlay。
              </td>
            </tr>
            <tr>
              <td>
                <code>kiko build [root] [--out]</code>
              </td>
              <td>
                生产客户端构建到 <code>dist/client</code>：hash 入口
                <code>client-&lt;hash&gt;.js</code>、chunk、sourcemap、<code>manifest.json</code>；
                另写 <code>dist/server/manifest.json</code>。
              </td>
            </tr>
            <tr>
              <td>
                <code>kiko start [root] [--port] [--host] [--devtools]</code>
              </td>
              <td>
                生产 SSR + <code>dist/client</code> 静态资源；需先 <code>kiko build</code>；
                <code>/__kiko/*</code> 默认 404（<code>--devtools</code> 或
                <code>KIKO_DEVTOOLS=1</code> 才暴露）。
              </td>
            </tr>
            <tr>
              <td>
                <code>kiko generate [root] [--out]</code>
              </td>
              <td>
                SSG：静态路由 ∪ <code>getStaticPaths()</code> → <code>dist/static</code>（目录式，
                仅写 2xx）；入口取 <code>dist/client/manifest.json</code>。
              </td>
            </tr>
            <tr>
              <td>
                <code>kiko preview [root] [--dir]</code>
              </td>
              <td>
                静态服务 <code>dist/static</code>（缺资源回退 <code>dist/client</code>）或
                <code>--dir</code>；目录索引回退；拒绝路径穿越。
              </td>
            </tr>
            <tr>
              <td>
                <code>kiko check [paths...] [--root] [--json] [--all]</code>
              </td>
              <td>
                委托 <code>@kikojs/check</code>，透传输出与退出码。
              </td>
            </tr>
          </tbody>
        </table>
        <p class="note">
          <code>kiko dev</code> 是<strong>整页 reload</strong>，不是组件级状态保留 HMR；需要组件原位
          热替换时使用 <a href="./hmr.html">@kikojs/hmr</a> 的 Bun / Vite / Node 接入。 退出码：
          <code>0</code> 成功、<code>1</code> 构建/运行/校验失败、<code>2</code> 用法错误；
          <code>--port</code> / <code>--host</code> &gt; <code>PORT</code> / <code>HOST</code> &gt;
          <code>kiko.config.ts</code> &gt; 默认值。
        </p>
        <p>
          脚手架：<code>bun create kiko my-app</code>（默认 <code>ssr</code> 模板，含 loader /
          action / redirect / notFound / 404 catch-all / <code>document(ctx)</code>）；
          <code>--template spa</code> 生成单页模板；非空目录默认拒绝，<code>--force</code>{" "}
          只覆盖模板文件。 模板生成后可立即 <code>bun install &amp;&amp; bun run dev</code>。
        </p>
      </section>

      <section id="app" class="api-section">
        <h2>@kikojs/app（SSR / SSG）</h2>
        <p>
          <code>createRequestHandler(options)</code> 返回{" "}
          <code>(request: Request) =&gt; Promise&lt;Response&gt;</code>：只处理 GET/HEAD 页面
          SSR，每请求独立 router +<code>withSSRRouter</code> + <code>renderToPage</code>，并发安全。
        </p>
        <CodeBlock src="./assets/snippets/tooling-app.ts" lang="ts" />
        <table>
          <thead>
            <tr>
              <th>场景</th>
              <th>响应</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>守卫 / loader 重定向</td>
              <td>
                <code>302</code> + <code>Location: &lt;落定后的 fullPath&gt;</code>，空 body
              </td>
            </tr>
            <tr>
              <td>
                未匹配 / <code>notFound()</code>
              </td>
              <td>
                <code>404</code>：有 <code>path: "*"</code> catch-all 时走完整 app
                树（可水合）；否则
                <code>notFound(ctx)</code> / 内置 404 页
              </td>
            </tr>
            <tr>
              <td>loader / 守卫 / 渲染 / 自定义文档抛错</td>
              <td>
                <code>500</code> 错误页（<code>errorPage(ctx)</code> 或内置；<code>dev: true</code>{" "}
                展示 错误与堆栈）
              </td>
            </tr>
            <tr>
              <td>非 GET / HEAD</td>
              <td>
                <code>405</code> + <code>Allow: GET, HEAD</code>
              </td>
            </tr>
          </tbody>
        </table>
        <p>
          默认文档输出 <code>#root</code> SSR、<code>#kiko-state</code>（信号状态）、
          <code>#kiko-router-data</code>（loader / head / status / 错误）与 <code>clientEntry</code>
          module script；<code>document(ctx)</code> 可完全自定义整页，<code>ctx</code> 提供
          <code>
            html / head / stateScript / routerScript / status / title / clientEntry / nonce /
            request / url / path / router / dev
          </code>
          。
        </p>
        <p class="note">
          <strong>SSG</strong>：<code>prerender(options, paths?, opts?)</code> /
          <code>generateStatic</code> 对每条路径构造 <code>new Request(new URL(path, origin))</code>
          交给同一 handler，所以静态产物与线上响应完全一致。自动枚举静态路由（跳过
          <code>:param</code> / <code>*</code> / redirect）∪ <code>getStaticPaths()</code>；
          路径映射 <code>/ → index.html</code>、<code>/about → about/index.html</code>、末段带扩展名
          原样；只写 2xx。
        </p>
      </section>

      <section id="devtools" class="api-section">
        <h2>devtools 与 MCP</h2>
        <p>
          <code>@kikojs/devtools</code> 运行时零框架依赖，只接管 <code>/__kiko</code> 与
          <code>/__kiko/*</code>。它收集路由表、错误、水合失配、自由 state 与健康状态，并暴露 JSON
          端点、overlay 脚本与 MCP。
        </p>
        <CodeBlock src="./assets/snippets/tooling-devtools.ts" lang="ts" />
        <table>
          <thead>
            <tr>
              <th>端点</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>GET /__kiko/inspect</code>
              </td>
              <td>
                <code>{"{ name, version, health, routes, errors, mismatches, state }"}</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>GET /__kiko/routes | errors | mismatches | state | health | overlay.js</code>
              </td>
              <td>对应数据 / 可外链的 overlay 脚本</td>
            </tr>
            <tr>
              <td>
                <code>POST /__kiko/errors | mismatches</code>
              </td>
              <td>
                客户端上报（对象 / 信封 / 字符串 / 数组批量），返回{" "}
                <code>{"{ ok: true, accepted }"}</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>POST /__kiko/mcp</code>
              </td>
              <td>
                MCP JSON-RPC 2.0（无状态 Streamable HTTP；支持单请求与批量）；
                <code>GET</code> 返回 405，不提供 SSE / stdio。
              </td>
            </tr>
          </tbody>
        </table>
        <p>
          MCP 工具：<code>get_routes</code>、<code>get_errors</code>、
          <code>get_hydration_mismatches</code>、<code>get_ssr_state</code>、<code>get_health</code>
          ，以及 当对应 state 存在时出现的 <code>get_component_tree</code>（
          <code>state.componentTree</code>）与
          <code>get_signal_graph</code>（<code>state.signalGraph</code>）。客户端接入示例：
        </p>
        <Code
          code={`{
  "mcpServers": {
    "kiko": { "type": "http", "url": "http://localhost:3000/__kiko/mcp" }
  }
}`}
          lang="json"
        />
        <p>
          overlay 由 <code>createOverlayScript()</code> 生成：监听 <code>window</code> 的
          <code>error</code> / <code>unhandledrejection</code>，暴露
          <code>window.__kikoReportError</code> / <code>window.__kikoReportMismatch</code>（开发期供
          <code>hydrate onMismatch</code> 转发），固定浮层最多展示最近 6 条，所有文本通过
          <code>textContent</code> 写入。
        </p>
        <p class="note">
          <strong>安全</strong>：仅本地开发/测试使用，切勿暴露公网。无鉴权且响应带
          <code>access-control-allow-origin: *</code>；任意来源都能读取路由 / 错误 / SSR
          state，也可向 错误 / 失配缓冲写入。不要在 <code>state</code> / <code>meta</code>{" "}
          写入密钥或 token；
          <code>kiko start</code> 默认不暴露 <code>/__kiko/*</code>。
        </p>
      </section>

      <section id="testing" class="api-section">
        <h2>@kikojs/testing</h2>
        <p>
          无头测试套件（<code>bun:test</code> + happy-dom）。导入入口即幂等安装 DOM，因此模块顶层的
          急切 JSX 也可用；也可用 <code>@kikojs/testing/setup</code> preload。
        </p>
        <CodeBlock src="./assets/snippets/tooling-testing.tsx" lang="tsx" />
        <ul style="color: var(--muted)">
          <li>
            <code>mount(renderable, options?)</code> →
            <code>{"{ container, root, dispose, html(), text(), query(), queryAll() }"}</code>；
            支持已有容器（元素 / 选择器）。
          </li>
          <li>
            <code>{"renderHTML(renderable, { mode, normalizeMarkers })"}</code>：默认 page 模式返回
            <code>{"{ html, stateScript }"}</code>，默认保留 marker（可回灌水合）；
            <code>normalizeMarkers: true</code> 仅用于可读快照。SSR 运行时在渲染窗口内临时换入，
            不会污染同进程客户端渲染。
          </li>
          <li>
            <code>hydrateStrict(html | page, renderable, options?)</code>：收集 DOM
            <code>onMismatch</code>、<code>console.error</code> / <code>reportError</code> 的
            <code>[kiko hydrate]</code> 与信号数量 / 类型失配，默认抛结构化
            <code>HydrateStrictError</code>（<code>mismatches</code> + <code>html</code> 快照）；
            <code>strict: false</code> 可继续收集全部 DOM 失配。
          </li>
          <li>
            <code>tick(rounds = 4)</code> / <code>flush</code>、<code>waitFor(fn, opts)</code> /
            <code>waitForText(target, expected, opts)</code>；
            <code>fireEvent(el, type, init?)</code>
            按事件类型选择构造器并返回事件对象。
          </li>
        </ul>
        <p class="note">
          细节、事件默认值与限制见 <code>packages/testing/README.md</code> 与
          <code>skills/kiko/testing</code>。
        </p>
      </section>

      <section id="check" class="api-section">
        <h2>@kikojs/check</h2>
        <p>
          <code>kiko-check</code> / <code>kiko check</code> 用 oxc-parser 捕获 React 习惯在 kiko 中
          的静默失效（hook、<code>key</code> prop、函数式 <code>set</code>、
          <code>{"when={() => ...}"}</code>、JSX 条件表达式、store
          直接赋值、路由快照直接取字段等）。
        </p>
        <CodeBlock src="./assets/snippets/tooling-check.ts" lang="ts" />
        <table>
          <thead>
            <tr>
              <th>code</th>
              <th>级别</th>
              <th>修复方向</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>useReactHook</code>
              </td>
              <td>error</td>
              <td>
                <code>createSignal</code> / <code>computed</code> / <code>effect</code> /
                <code>onMount</code> / <code>onCleanup</code> / <code>createStore</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>showForGetter</code> / <code>functionChildren</code>
              </td>
              <td>error</td>
              <td>传响应式源本身；只有控制流组件接受渲染 thunk</td>
            </tr>
            <tr>
              <td>
                <code>signalGetInJsx</code> / <code>signalSetUpdater</code> /{" "}
                <code>jsxConditional</code>
              </td>
              <td>warning</td>
              <td>
                <code>{"<div>{sig}</div>"}</code>、<code>sig.set(sig.get() + 1)</code>、
                <code>{"<Show when={cond}>"}</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>keyProp</code> / <code>paramsSnapshot</code> / <code>storeDirectAssign</code>
              </td>
              <td>warning</td>
              <td>
                <code>For getKey</code>、<code>computed(() =&gt; useParams().id)</code>、
                <code>store.x.set(v)</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>parseError</code>
              </td>
              <td>error</td>
              <td>修复语法后重跑</td>
            </tr>
          </tbody>
        </table>
        <p class="note">
          <code>--json</code> 输出 <code>{"{ diagnostics, files, errorCount, warningCount }"}</code>
          ； 退出码 <code>0</code> 无 error、<code>1</code> 有 error、<code>2</code> 用法错误。
          完整规则、低误报设计与限制见 <code>packages/check/README.md</code> 与
          <code>skills/kiko/check</code>。
        </p>
      </section>

      <section id="workflow" class="api-section">
        <h2>推荐工作流</h2>
        <ol style="color: var(--muted)">
          <li>
            用 <code>bun create kiko my-app</code> 起项目，或按 <code>src/app.tsx</code> +
            <code>src/client.tsx</code> 约定组织代码。
          </li>
          <li>
            <code>bun run dev</code> 开发：编辑源码后整页 reload；打开 <code>/__kiko/inspect</code>
            、<code>/__kiko/health</code>、<code>/__kiko/errors</code>、
            <code>/__kiko/mismatches</code>
            或通过 <code>/__kiko/mcp</code> 让 AI agent 读取状态。
          </li>
          <li>
            写测试：<code>@kikojs/testing</code> 的 <code>mount</code> 测交互、
            <code>renderHTML</code> +<code>hydrateStrict</code> 测 SSR / 水合失配。
          </li>
          <li>
            <code>bun run check</code> / <code>kiko-check --json src</code> 做静态门禁；
            <code>kiko build</code> 后 <code>kiko start</code> 或 <code>kiko generate</code> +
            <code>kiko preview</code> 验证生产 / SSG。
          </li>
          <li>
            生产部署只暴露 <code>createRequestHandler</code> 与构建后的 <code>dist/client</code>，
            不要挂载 <code>/__kiko/*</code>，不要注入 dev overlay。
          </li>
        </ol>
        <p class="note">
          完整 API 与边界：
          <code>{"packages/{app,cli,create-kiko,devtools,testing,check}/README.md"}</code>；
          设计记录：<code>docs/design/productivity-loop.md</code>（仓库内）。
        </p>
      </section>
    </div>
  </Layout>,
  document.getElementById("root")!,
)
