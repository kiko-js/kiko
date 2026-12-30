/**
 * @kikojs/hmr API 参考页：独立 HMR 端点、通用核心与 Bun / Node 接入。
 */
import { render } from "@kikojs/dom"
import { Layout, Toc } from "../shared"
import type { TocItem } from "../shared"
import { CodeBlock } from "../code"

const TOC: TocItem[] = [
  { id: "overview", label: "概览" },
  { id: "install", label: "安装与入口" },
  { id: "endpoint", label: "独立端点（/hmr）" },
  { id: "hub", label: "createHmrHub" },
  { id: "bun", label: "Bun 接入" },
  { id: "vite", label: "Vite 接入" },
  { id: "node", label: "Node 接入" },
  { id: "client", label: "客户端" },
  { id: "cache", label: "缓存击穿（dev）" },
  { id: "protocol", label: "协议" },
  { id: "transform", label: "模块改写" },
  { id: "state", label: "状态保留" },
  { id: "example", label: "完整示例" },
]

render(
  <Layout page="hmr" mainClass="api-grid">
    <Toc items={TOC} />

    <div>
      <section id="overview" class="api-section">
        <h2>概览</h2>
        <p>
          <code>@kikojs/hmr</code> 提供 React Fast Refresh 语义的热替换运行时，并把 HMR
          的通信层抽成一个<strong>独立端点</strong>：客户端连到 <code>/hmr</code>（路径可配置），
          通过 <strong>SSE 或 WebSocket</strong> 接收更新。
        </p>
        <ul style="color: var(--muted)">
          <li>
            <strong>框架无关：</strong>核心 Hub 只依赖 Fetch API（
            <code>Request</code> / <code>Response</code> / <code>ReadableStream</code>），Bun / Deno
            / Cloudflare Workers / Node 18+ 都能直接接入；更新事件由宿主
            <code>publish()</code> 推入。
          </li>
          <li>
            <strong>路径无关：</strong>
            <code>hub.handle(request)</code> 处理交给它的任意请求， 不解析 URL 路由；挂在{" "}
            <code>/hmr</code> 还是别的路径由适配器决定。模块 id 也是不透明字符串，不要求是文件路径。
          </li>
          <li>
            <strong>传输可切换：</strong>浏览器客户端默认走 SSE（纯 Fetch API，跨代理最稳）， 也可选{" "}
            <code>ws</code>，或 <code>auto</code> 先试 WebSocket 再回落 SSE。
          </li>
          <li>
            <strong>状态保留：</strong>组件原位热替换，组件内部信号按创建序恢复旧值，
            模块级信号直接复用旧信号对象——状态不丢。
          </li>
        </ul>
        <div class="note">
          架构：<strong>通用代码</strong>（<code>@kikojs/hmr</code>：协议 / Hub / 客户端 / 注册表；
          <code>@kikojs/hmr/transform</code>：模块改写；<code>@kikojs/hmr/watcher</code>：文件监听）
          + <strong>接入方式</strong>（<code>@kikojs/hmr/bun</code>、<code>@kikojs/hmr/vite</code>、
          <code>@kikojs/hmr/node</code>）。 根入口保持浏览器 / SSR 安全，不引入{" "}
          <code>oxc-parser</code> / <code>node:fs</code>；<code>oxc-parser</code> 是可选
          peer，仅在做模块改写的宿主里懒加载（首次调用
          <code>transformForHmr</code> 时才加载）。
        </div>
      </section>

      <section id="install" class="api-section">
        <h2>安装与入口</h2>
        <p>
          通用代码与接入入口分开导出。使用打包器插件（<code>@kikojs/hmr/bun</code> 或{" "}
          <code>@kikojs/hmr/vite</code>）或直接调用 <code>transformForHmr</code> 时，还需要安装可选
          peer <code>oxc-parser</code>（ <code>bun add -d oxc-parser</code>）；Vite
          接入还需要宿主安装 <code>vite</code>（可选 peer，<code>vite &gt;= 5</code>）。仅用运行时 /
          客户端 / 端点时无需安装。
          <code>signal-polyfill</code> 是必需的 peer dependency，需与其它 <code>@kikojs/*</code>{" "}
          包共享同一份实例（重复副本会在入口加载时抛错）。
        </p>
        <CodeBlock src="./assets/snippets/hmr-install.sh" lang="shell" />
        <table>
          <thead>
            <tr>
              <th>入口</th>
              <th>内容</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>@kikojs/hmr</code>
              </td>
              <td>
                通用核心：协议、服务端 Hub（<code>createHmrHub</code>）、客户端（
                <code>connectHmr</code> / <code>ensureHmrClient</code>）、开发期缓存击穿工具（
                <code>devFetch</code> / <code>withDevCache</code> / <code>withNoCache</code>
                ）与注册表 运行时。浏览器 / SSR 安全。
              </td>
            </tr>
            <tr>
              <td>
                <code>@kikojs/hmr/client</code>
              </td>
              <td>浏览器侧入口（客户端 + 注册表应用层 + 缓存击穿工具），插件注入的胶水使用它。</td>
            </tr>
            <tr>
              <td>
                <code>@kikojs/hmr/server</code>
              </td>
              <td>仅服务端 Hub / 协议（不含浏览器客户端）。</td>
            </tr>
            <tr>
              <td>
                <code>@kikojs/hmr/transform</code>
              </td>
              <td>
                通用模块改写（<code>transformForHmr</code>）。<code>oxc-parser</code> 是可选
                peer，首次调用时懒加载；未安装会抛出带 <code>bun add -d oxc-parser</code>{" "}
                提示的错误。
              </td>
            </tr>
            <tr>
              <td>
                <code>@kikojs/hmr/watcher</code>
              </td>
              <td>
                通用递归文件监听（<code>createPathWatcher</code> / <code>toModuleId</code>）。
              </td>
            </tr>
            <tr>
              <td>
                <code>@kikojs/hmr/bun</code>
              </td>
              <td>
                Bun 接入：打包插件（<code>kikoHmr</code>）+ <code>createBunHmr</code>（fetch /
                websocket）。
              </td>
            </tr>
            <tr>
              <td>
                <code>@kikojs/hmr/node</code>
              </td>
              <td>
                Node 接入：<code>createNodeHmr</code>、<code>toNodeListener</code>（
                <code>node:http</code>）、<code>bindSocket</code>。
              </td>
            </tr>
            <tr>
              <td>
                <code>@kikojs/hmr/vite</code>
              </td>
              <td>
                Vite 接入：开发期插件 <code>kikoHmr</code>（改写 + <code>import.meta.hot</code>{" "}
                自接受 + 自动挂载 <code>/hmr</code> 端点）。
              </td>
            </tr>
            <tr>
              <td>
                <code>@kikojs/dom/hmr</code>
              </td>
              <td>
                DOM 宿主接线层（注入 <code>HmrDomAdapters</code> 并安装全局注册表）。
              </td>
            </tr>
          </tbody>
        </table>
      </section>

      <section id="endpoint" class="api-section">
        <h2>独立端点（/hmr）</h2>
        <p>
          端点是一个普通的 HTTP 路由，默认路径 <code>/hmr</code>：
        </p>
        <table>
          <thead>
            <tr>
              <th>请求</th>
              <th>行为</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>GET /hmr</code>
              </td>
              <td>
                <code>text/event-stream</code>（SSE）。建立后立刻发送
                <code>connected</code>，之后推送 <code>update</code> / <code>reload</code> /{" "}
                <code>ping</code>。
              </td>
            </tr>
            <tr>
              <td>
                <code>GET /hmr</code> + <code>Upgrade: websocket</code>
              </td>
              <td>升级为 WebSocket，收发同一套 JSON 消息。</td>
            </tr>
            <tr>
              <td>
                <code>POST /hmr</code>
              </td>
              <td>
                客户端 → 服务端消息（如 <code>hello</code>）；SSE 是单向通道，客户端消息走 POST。
              </td>
            </tr>
          </tbody>
        </table>
        <p>
          <code>
            createBunHmr({"{"} path: "/__hmr" {"}"})
          </code>{" "}
          之类可以改路径；核心
          <code>HmrHub</code> 始终不认识路径，只处理交给它的请求。
        </p>
      </section>

      <section id="hub" class="api-section">
        <h2>createHmrHub</h2>
        <p>
          服务端连接池 + 广播中心。任何 Fetch API 宿主都可直接用它实现
          <code>/hmr</code>；WebSocket 等长连接把 socket 包成 <code>HmrSink</code> 接入同一广播。
        </p>
        <CodeBlock src="./assets/snippets/hmr-hub.ts" lang="ts" />
        <table>
          <thead>
            <tr>
              <th>成员</th>
              <th>签名</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>handle</code>
              </td>
              <td>
                <code>{"(request: Request) => Promise<Response>"}</code>
              </td>
              <td>获取端点响应：GET → SSE 流，POST → 接收客户端消息。</td>
            </tr>
            <tr>
              <td>
                <code>publish</code>
              </td>
              <td>
                <code>{"(modules: string | string[]) => void"}</code>
              </td>
              <td>广播模块更新。</td>
            </tr>
            <tr>
              <td>
                <code>reload</code>
              </td>
              <td>
                <code>{"(reason?: string) => void"}</code>
              </td>
              <td>广播整页重载。</td>
            </tr>
            <tr>
              <td>
                <code>subscribe</code>
              </td>
              <td>
                <code>{"(sink: HmrSink) => () => void"}</code>
              </td>
              <td>接入长连接，返回退订函数。</td>
            </tr>
            <tr>
              <td>
                <code>receive</code>
              </td>
              <td>
                <code>{"(data: string, sink?) => void"}</code>
              </td>
              <td>处理 WebSocket 等传输上收到的原始消息。</td>
            </tr>
            <tr>
              <td>
                <code>close</code>
              </td>
              <td>
                <code>{"() => void"}</code>
              </td>
              <td>关闭所有连接并停止心跳。</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section id="bun" class="api-section">
        <h2>Bun 接入</h2>
        <p>
          在 <code>bunfig.toml</code> 启用打包插件（把顶层组件改写为注册表包装并注入端点胶水）：
        </p>
        <CodeBlock src="./assets/snippets/hmr-bunfig.toml" lang="toml" />
        <p>
          然后给 <code>Bun.serve</code> 接入 fetch / websocket 入口。<code>createBunHmr</code>{" "}
          返回的 <code>fetch</code> 只处理本端点，其它请求返回 <code>undefined</code> 交回宿主。
        </p>
        <CodeBlock src="./assets/snippets/hmr-server.ts" lang="ts" />
        <table>
          <thead>
            <tr>
              <th>选项</th>
              <th>默认值</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>path</code>
              </td>
              <td>
                <code>{'"/hmr"'}</code>
              </td>
              <td>端点路径。</td>
            </tr>
            <tr>
              <td>
                <code>watch</code>
              </td>
              <td>
                <code>false</code>
              </td>
              <td>
                <code>true</code> / 目录 / 目录数组：用 <code>fs.watch</code>（recursive）监听变化并
                自动 <code>publish()</code>。
              </td>
            </tr>
            <tr>
              <td>
                <code>include</code>
              </td>
              <td>
                <code>{"/\\.(tsx|jsx|ts)$/"}</code>
              </td>
              <td>
                参与 HMR 的文件（始终排除 <code>.d.ts</code> 与测试文件）。
              </td>
            </tr>
            <tr>
              <td>
                <code>allowedOrigins</code>
              </td>
              <td>同源</td>
              <td>
                允许的 Origin 白名单；默认只允许同源，传 <code>"*"</code> 关闭校验。无 Origin
                的请求（非浏览器客户端）放行。跨源请求（含 WebSocket 升级）返回 403。
              </td>
            </tr>
            <tr>
              <td>
                <code>cwd</code>
              </td>
              <td>
                <code>process.cwd()</code>
              </td>
              <td>模块 id 规范化基准，与打包插件一致。</td>
            </tr>
            <tr>
              <td>
                <code>hub</code>
              </td>
              <td>新建</td>
              <td>复用已有 Hub。</td>
            </tr>
            <tr>
              <td>
                <code>heartbeatMs</code>
              </td>
              <td>
                <code>15000</code>
              </td>
              <td>
                心跳间隔，<code>0</code> 关闭。
              </td>
            </tr>
          </tbody>
        </table>
        <p>
          SSE 是长连接，而 <code>Bun.serve</code> 默认 10 秒空闲就断开连接——比默认心跳还快，
          连接被切在 chunked 流中间，浏览器就报{" "}
          <code>net::ERR_INCOMPLETE_CHUNKED_ENCODING 200 (OK)</code>。把 <code>server</code> 透传给{" "}
          <code>hmr.fetch</code> 后，适配器会按 Bun 官方 SSE 指南对该请求调用{" "}
          <code>server.timeout(request, 0)</code> 关掉空闲超时；若宿主不传 <code>server</code>
          （或自建 fetch 入口），需自行设置 <code>idleTimeout: 0</code>，或把{" "}
          <code>heartbeatMs</code> 调到 10 秒以内。
        </p>
      </section>

      <section id="vite" class="api-section">
        <h2>Vite 接入</h2>
        <p>
          <code>@kikojs/hmr/vite</code> 提供一个 Vite 插件：开发期（<code>apply: "serve"</code>） 在
          Vite 内置 TSX 转译<strong>之前</strong>（<code>enforce: "pre"</code>）把项目根内的顶层组件
          改写为注册表包装，并注入 <code>import.meta.hot.accept</code> 自接受粘合；组件重求值后由{" "}
          <code>__kiko_hmr.moduleUpdated</code>{" "}
          触发原位热替换，状态保留。生产构建不经过插件，产物中没有 HMR 胶水。
        </p>
        <p>
          安装可选 peer <code>oxc-parser</code> 后，在 <code>vite.config.ts</code>{" "}
          中加入插件即可（与 <code>@tailwindcss/vite</code> 等其它插件并列）：
        </p>
        <CodeBlock src="./assets/snippets/hmr-vite.ts" lang="ts" />
        <ul style="color: var(--muted)">
          <li>
            <strong>改写范围与 Bun 一致：</strong>只改写 Vite <code>root</code> 内的项目源码，
            <code>node_modules</code> 与根外的 monorepo 框架源码不改写（避免循环依赖）； 模块 id
            以相对 <code>root</code> 的正斜杠路径规范化。
          </li>
          <li>
            <strong>组件替换走 Vite 自带 HMR：</strong>模块被 Vite 重新求值后，{" "}
            <code>import.meta.hot.accept</code> 回调把新模块交给 kiko 注册表（<code>managed</code>{" "}
            ，端点不重复导入）；非组件模块（如导出模块级信号的 <code>store.ts</code>）不作为 accept
            边界，更新冒泡到引用它的组件，模块级信号按「模块 + 创建序」复用旧对象。
          </li>
          <li>
            <strong>独立端点自动挂载：</strong>插件在 <code>configureServer</code> 中把{" "}
            <code>createNodeHmr</code> 挂到 Vite 中间件（默认 <code>/hmr</code>），插件注入的
            客户端默认连接它。组件替换不需要它参与；它保留给与其它宿主一致的客户端连接、{" "}
            <code>publish()</code> / <code>reload()</code> 广播（可通过 <code>plugin.api.hmr</code>{" "}
            访问适配器）。 传 <code>path: false</code>{" "}
            关闭端点时，改写器自动跳过端点客户端登记；也可单独传 <code>clientModule: false</code>。
          </li>
          <li>
            <strong>与 Tailwind CSS 一起用：</strong> <code>kikoHmr()</code> 与{" "}
            <code>tailwindcss()</code> 都是普通 Vite 插件，按任意顺序并列在 <code>plugins</code>{" "}
            中即可；改 Tailwind 类名时由 Vite 走 CSS HMR，组件状态不丢。
          </li>
        </ul>
        <table>
          <thead>
            <tr>
              <th>选项</th>
              <th>默认值</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>root</code>
              </td>
              <td>
                Vite <code>config.root</code>
              </td>
              <td>改写范围与模块 id 基准；一般无需设置，自动读取解析后的 Vite root。</td>
            </tr>
            <tr>
              <td>
                <code>include</code>
              </td>
              <td>
                <code>{"/\\.(tsx|jsx|ts)$/"}</code>
              </td>
              <td>参与 HMR 改写的文件。</td>
            </tr>
            <tr>
              <td>
                <code>runtimeModule</code> / <code>clientModule</code>
              </td>
              <td>
                <code>@kikojs/dom/hmr</code> / <code>@kikojs/hmr/client</code>
              </td>
              <td>
                注入的运行时与端点客户端模块；<code>clientModule: false</code> 跳过端点登记。
              </td>
            </tr>
            <tr>
              <td>
                <code>path</code>
              </td>
              <td>
                <code>{'"/hmr"'}</code>
              </td>
              <td>
                独立端点路径；<code>false</code> 不挂端点（并默认跳过端点客户端登记）。自定义路径时
                客户端默认仍连 <code>/hmr</code>，可在入口前设{" "}
                <code>
                  globalThis.__KIKO_HMR__ = {"{"} url: "/custom-hmr" {"}"}
                </code>
                。
              </td>
            </tr>
            <tr>
              <td>
                <code>hub</code>
              </td>
              <td>新建</td>
              <td>
                复用已有 Hub，与 <code>createBunHmr</code> / <code>createNodeHmr</code> 一致。
              </td>
            </tr>
            <tr>
              <td>
                <code>heartbeatMs</code> / <code>allowedOrigins</code>
              </td>
              <td>
                <code>15000</code> / 同源
              </td>
              <td>透传给 Hub（SSE 心跳间隔、Origin 白名单）。</td>
            </tr>
          </tbody>
        </table>
        <div class="note">
          Vite 插件自动挂载端点后，改写器默认仍会注入{" "}
          <code>
            acceptHmrModule(moduleId, {"{"} url, managed {"}"})
          </code>
          ；有 <code>import.meta.hot</code>{" "}
          时端点只通知、不重新导入模块，所以不会出现同一次保存替换两次。
        </div>
      </section>

      <section id="node" class="api-section">
        <h2>Node 接入</h2>
        <p>
          Node 没有内置 bundler，也不提供 <code>import.meta.hot</code>：<code>createNodeHmr</code>{" "}
          提供纯 Fetch API 的 <code>fetch</code>，用 <code>toNodeListener</code> 桥接{" "}
          <code>node:http</code>（响应体流式写回，SSE 实时）， 用 <code>bindSocket</code> 把{" "}
          <code>ws</code> 等 EventEmitter 风格 WebSocket 接进同一 Hub。改写后的模块由端点驱动（
          <code>managed: false</code>）按模块 URL 重新导入。
        </p>
        <CodeBlock src="./assets/snippets/hmr-node.ts" lang="ts" />
        <table>
          <thead>
            <tr>
              <th>成员</th>
              <th>签名</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>fetch</code>
              </td>
              <td>
                <code>{"(request: Request) => Response | Promise<Response> | undefined"}</code>
              </td>
              <td>非本端点返回 undefined，可交给上层框架。</td>
            </tr>
            <tr>
              <td>
                <code>toNodeListener</code>
              </td>
              <td>
                <code>{"(hmr, options?) => (req, res) => void"}</code>
              </td>
              <td>
                <code>node:http</code> 适配器；<code>options.fallback</code> 处理未命中请求。
              </td>
            </tr>
            <tr>
              <td>
                <code>bindSocket</code>
              </td>
              <td>
                <code>{"(socket) => () => void"}</code>
              </td>
              <td>把 WebSocket 接进 Hub，返回解绑函数。</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section id="client" class="api-section">
        <h2>客户端</h2>
        <p>
          插件注入的胶水会自动 <code>ensureHmrClient()</code> 连接端点；也可以手动使用{" "}
          <code>connectHmr</code>。宿主可以在模块脚本之前设置 <code>globalThis.__KIKO_HMR__</code>{" "}
          配置端点与传输：
        </p>
        <CodeBlock src="./assets/snippets/hmr-client.ts" lang="ts" />
        <p>
          <code>connectHmr()</code> 的连接选项：<code>url</code>（默认 <code>/hmr</code>）、
          <code>transport</code>（<code>"sse"</code> / <code>"ws"</code> / <code>"auto"</code>）、
          <code>reconnect</code>、<code>minReconnectDelayMs</code> /{" "}
          <code>maxReconnectDelayMs</code>； 另有 <code>cacheBust</code>（默认按{" "}
          <code>isDevMode()</code>，开发期每次（重）连给连接 URL 带上时间戳参数，SSE 下的客户端 POST
          声明 <code>cache: "no-store"</code>）与 <code>stamp</code>
          （时间戳来源，测试可注入固定值）。
        </p>
        <div class="note">
          模块胶水仅在没有 bundler HMR（<code>import.meta.hot</code>）时才按{" "}
          <code>import.meta.url</code> 重新导入模块；Bun 自带 HMR 时由 accept
          回调负责替换，端点只负责通知。需要宿主自行加载模块时，传 <code>loadModule</code>{" "}
          覆盖默认的 <code>import()</code>。
        </div>
      </section>

      <section id="cache" class="api-section">
        <h2>缓存击穿（dev cache bypass）</h2>
        <p>
          开发时「改了代码，浏览器拿到的还是旧的」通常不是 HMR 没工作，而是 缓存：开发服务器 返回的
          HTML / JS / CSS 命中了浏览器或反向代理缓存，前端 GET 拿到旧响应，或端点通知后 按同一个 URL
          重新 <code>import()</code> 拿到缓存里的旧模块。开发期统一用
          <strong>时间戳 param</strong> 与<strong>按资源类型分级的缓存头</strong>绕开，生产构建
          一律透传。
        </p>
        <h3>开发服务器静态资源</h3>
        <p>
          <code>
            withDevCache(response, {"{"} url {"}"})
          </code>{" "}
          按资源类型自动选择策略——
          <strong>内容变没变靠文件名和回源校验判断，而不是靠浏览器猜</strong>：
        </p>
        <table>
          <thead>
            <tr>
              <th>资源</th>
              <th>策略</th>
              <th>响应头</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>HTML 导航响应</td>
              <td>
                <code>no-store</code>
              </td>
              <td>不落盘、不复用：旧壳引用旧资源是开发期最典型的「改了没生效」。</td>
            </tr>
            <tr>
              <td>未带内容 hash 的 JS / CSS / vendor</td>
              <td>
                <code>revalidate</code>
              </td>
              <td>
                <code>no-cache, must-revalidate, max-age=0</code>：每次都回源校验， 服务端给了{" "}
                <code>etag</code> / <code>last-modified</code> 就命中 304——
                拿不到旧文件，也不用重下没变的 vendor。
              </td>
            </tr>
            <tr>
              <td>
                文件名带内容 hash（<code>app-9f8e7d6c.js</code>、
                <code>index-00000000111d3582.js</code>）
              </td>
              <td>
                <code>immutable</code>
              </td>
              <td>
                <code>public, max-age=31536000, immutable</code>：内容变了文件名就变，
                可以放心长缓存。
              </td>
            </tr>
          </tbody>
        </table>
        <p>
          判定用 <code>DEV_HASHED_ASSET</code>（<code>.</code> / <code>-</code> 分隔的 ≥8
          位十六进制段 + 扩展名），<code>my-component.js</code> 这类普通命名不会被误判；可用{" "}
          <code>hashed</code> 传自定义模式，或 <code>kind</code> 显式指定{" "}
          <code>"no-store" | "revalidate" | "immutable"</code>。<code>dev: false</code>（或{" "}
          <code>NODE_ENV=production</code>）时原样透传，同一份处理器 可以直接用于生产。
        </p>
        <div class="note">
          <strong>Bun 内置 dev server 的例外：</strong>
          <code>
            Bun.serve({"{"} routes: {"{"} "/*": html {"}"} {"}"})
          </code>{" "}
          的 HTML 与其 <code>/_bun/*</code> 资源由 Bun 直接返回，用户代码无法改写这些响应头（Bun
          只给
          <code>etag</code>，浏览器按协商缓存处理）。需要完全控制时，用自己的 <code>fetch</code>{" "}
          返回这些资源（见 <code>examples/ssr</code>），或把静态 / vendor 目录交给自己的路由并用{" "}
          <code>withDevCache</code>；纯 API 响应则用 <code>withNoCache</code>。
        </div>
        <h3>前端请求与 HMR 通道</h3>
        <table>
          <thead>
            <tr>
              <th>场景</th>
              <th>行为</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                前端 GET（<code>devFetch</code>）
              </td>
              <td>
                开发模式下追加 <code>?kiko-dev=&lt;时间戳&gt;</code> 并声明{" "}
                <code>cache: "no-store"</code>；其它方法只声明不缓存；
                <code>NODE_ENV=production</code> 时与原生 <code>fetch</code> 完全一致。
              </td>
            </tr>
            <tr>
              <td>HMR 端点连接</td>
              <td>
                <code>connectHmr</code> 的 SSE / WebSocket GET 默认按 <code>isDevMode()</code>{" "}
                携带时间戳 param（每次重连换新），SSE 下的客户端 POST 声明{" "}
                <code>cache: "no-store"</code>；<code>cacheBust: false</code> 可关闭。
              </td>
            </tr>
            <tr>
              <td>端点响应</td>
              <td>
                <code>createHmrHub</code> 的 SSE / POST / 预检响应一律带{" "}
                <code>no-store, no-cache, no-transform, must-revalidate, max-age=0</code> 与{" "}
                <code>pragma</code> / <code>expires</code>——HMR 通道没有任何可复用性。
              </td>
            </tr>
            <tr>
              <td>模块重新导入</td>
              <td>
                无 bundler HMR 时按「页面会话时间戳 + 自增序」拼 <code>?kiko-hmr=…</code>
                ；整页刷新后计数归零也不会撞上上一次会话缓存的 URL。
              </td>
            </tr>
          </tbody>
        </table>
        <CodeBlock src="./assets/snippets/hmr-cache.ts" lang="ts" />
        <div class="note">
          开发判定沿用 <code>@kikojs/dom</code> 的约定：
          <code>process.env.NODE_ENV !== "production"</code> 即开发（未设置也算）， bundler
          会把这个表达式静态替换成常量，浏览器 bundle 因此也能正确判定。 生产部署请显式设置{" "}
          <code>NODE_ENV=production</code>。
        </div>
      </section>

      <section id="protocol" class="api-section">
        <h2>协议</h2>
        <p>
          所有消息都是一个带 <code>type</code> 字段的 JSON 对象：
        </p>
        <table>
          <thead>
            <tr>
              <th>方向</th>
              <th>消息</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>服务端 → 客户端</td>
              <td>
                <code>{'{"type":"connected","version":1}'}</code>
              </td>
              <td>连接建立。</td>
            </tr>
            <tr>
              <td>服务端 → 客户端</td>
              <td>
                <code>{'{"type":"update","modules":["src/app.tsx"]}'}</code>
              </td>
              <td>模块变化。</td>
            </tr>
            <tr>
              <td>服务端 → 客户端</td>
              <td>
                <code>{'{"type":"reload","reason":"..."}'}</code>
              </td>
              <td>整页重载。</td>
            </tr>
            <tr>
              <td>服务端 → 客户端</td>
              <td>
                <code>{'{"type":"ping"}'}</code>
              </td>
              <td>心跳。</td>
            </tr>
            <tr>
              <td>客户端 → 服务端</td>
              <td>
                <code>{'{"type":"hello","version":1}'}</code> / <code>{'{"type":"pong"}'}</code>
              </td>
              <td>握手 / 心跳应答。</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section id="transform" class="api-section">
        <h2>模块改写</h2>
        <p>
          通用改写器 <code>transformForHmr()</code> 基于 <code>oxc-parser</code> 的 AST span
          做文本拼接（不重排格式）；接入方式决定是否注入 bundler 粘合（
          <code>bundler: "bun" | "vite" | false</code>）。<code>oxc-parser</code>{" "}
          在首次调用时同步懒加载并缓存，宿主需安装它（<code>bun add -d oxc-parser</code>）：
        </p>
        <ul style="color: var(--muted)">
          <li>
            顶层 PascalCase 组件（函数声明 / <code>const</code> 箭头与函数表达式 / 默认导出）
            改名后注册为 <code>__kiko_hmr.ref(moduleId, name, impl)</code>
            ，引用在调用期解析到稳定包装。
          </li>
          <li>
            注入 <code>beginModule</code> / <code>endModule</code>（模块级信号身份作用域）与{" "}
            <code>
              acceptHmrModule(moduleId, {"{"} url, managed {"}"})
            </code>
            （端点登记）。
          </li>
          <li>
            <code>bundler: "bun" | "vite"</code> 时组件模块再注入{" "}
            <code>import.meta.hot.accept</code> 自接受粘合；
            <code>false</code>（Node 等无 bundler HMR 的接入）不注入，由端点驱动。
            非组件模块只登记端点，不成为 accept 边界（否则更新停止冒泡）。
          </li>
          <li>
            <code>moduleId</code> 由接入层规范化（<code>relative(cwd, file)</code>，正斜杠）；
            核心只把它当不透明字符串。
          </li>
        </ul>
      </section>

      <section id="state" class="api-section">
        <h2>状态保留</h2>
        <ul style="color: var(--muted)">
          <li>
            <strong>组件内部信号：</strong>实例记录本次渲染创建的信号（按创建序 + 类型指纹），
            重跑时恢复旧值；类型变化则重置。
          </li>
          <li>
            <strong>模块级信号：</strong>按「模块 + 创建序」复用旧信号对象，身份与值都保留。
          </li>
          <li>
            <strong>嵌套组件：</strong>更新批次内父级 remount 会按创建序认领同 key 的现成实例，
            子组件状态不丢。
          </li>
          <li>
            <strong>组件删除：</strong>本轮模块求值未重新注册的组件会被卸载并清理 watcher。
          </li>
        </ul>
        <p class="note">
          <code>@kikojs/signal</code> 与 <code>@kikojs/dom</code> 的 <code>createSignal</code>{" "}
          都接入同一 HMR 注册表（组件内部按创建序恢复旧值、模块级复用旧信号对象），行为一致。
        </p>
      </section>

      <section id="example" class="api-section">
        <h2>完整示例</h2>
        <p>仓库内有两个可直接运行的演示，都用 Bun 作为运行时（默认端口不同，可同时启动）：</p>
        <ul style="color: var(--muted)">
          <li>
            <strong>纯前端 SPA：</strong>
            <code>examples/hmr-spa</code>（<code>bun run dev</code>，默认{" "}
            <code>http://localhost:3003</code>）。Bun 开发服务器 +{" "}
            <code>development: {"{ hmr: true }"}</code>，没有服务端路由 / API / SSR：编辑{" "}
            <code>src/counter.tsx</code> 组件原位热替换、计数保留；编辑 <code>src/store.ts</code>{" "}
            模块级信号身份与值保留；编辑 <code>src/app.tsx</code> 子组件实例按创建序认领。
            <code>bun run build</code> 输出可静态托管的 dist（生产构建不含 HMR 运行时）。
          </li>
          <li>
            <strong>全栈：</strong>
            <code>examples/hmr-fullstack</code>（<code>bun run dev</code> →{" "}
            <code>bun --hot server.tsx</code>，默认 <code>http://localhost:3004</code>
            ）。一个进程同时 装前端（HTML import + 打包器 HMR）与后端（<code>/api/*</code>
            ，实现放在仅服务端模块里）。 编辑客户端组件：不刷新页面、计数与已拉取数据保留；编辑{" "}
            <code>src/server/db.ts</code>：<code>bun --hot</code> 软重载服务端模块，{" "}
            <code>createPathWatcher</code> 经独立 <code>/hmr</code> 端点（
            <code>createBunHmr</code>）广播 <code>reload</code>，浏览器整页刷新拿到新的 API 行为。
          </li>
        </ul>
        <p>两个示例的 Bun 接线都是这个形状：</p>
        <CodeBlock src="./assets/snippets/hmr-server.ts" lang="ts" />
        <p>Node 接入同一套协议与运行时：</p>
        <CodeBlock src="./assets/snippets/hmr-node.ts" lang="ts" />
      </section>
    </div>
  </Layout>,
  document.getElementById("root")!,
)
