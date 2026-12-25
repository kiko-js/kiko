/**
 * 更新说明页：与上一次发布版本（npm 上 @kikojs/dom 0.4.4 / hmr 0.2.1 /
 * router 0.4.3 / signal 0.1.1）相比的破坏性变更、主要功能变化与升级步骤。
 */
import { render } from "@kikojs/dom"
import { Layout, Toc } from "../shared"
import type { TocItem } from "../shared"
import { CodeBlock } from "../code"

const TOC: TocItem[] = [
  { id: "versions", label: "版本基线" },
  { id: "breaking", label: "破坏性变更" },
  { id: "features", label: "主要新增功能" },
  { id: "fixes", label: "重要修复与行为变化" },
  { id: "upgrade", label: "升级步骤" },
]

render(
  <Layout page="changelog" mainClass="api-grid">
    <Toc items={TOC} />

    <div>
      <section id="versions" class="api-section">
        <h2>版本基线</h2>
        <p>
          本页对比「上一次已发布版本」与当前主干（未发布，截至 2026-12-25）之间的差异。 发布状态以
          npm 为准：
        </p>
        <table>
          <thead>
            <tr>
              <th>包</th>
              <th>上一次发布（npm）</th>
              <th>当前仓库</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>@kikojs/dom</code>
              </td>
              <td>
                <code>0.4.4</code>
              </td>
              <td>
                <code>0.4.5</code>（release PR #10 合并，未发布到 npm）
              </td>
            </tr>
            <tr>
              <td>
                <code>@kikojs/hmr</code>
              </td>
              <td>
                <code>0.2.1</code>
              </td>
              <td>
                <code>0.2.1</code> + 未发布提交
              </td>
            </tr>
            <tr>
              <td>
                <code>@kikojs/router</code>
              </td>
              <td>
                <code>0.4.3</code>
              </td>
              <td>
                <code>0.4.3</code> + 未发布提交
              </td>
            </tr>
            <tr>
              <td>
                <code>@kikojs/signal</code>
              </td>
              <td>
                <code>0.1.1</code>
              </td>
              <td>
                <code>0.1.1</code> + 未发布提交
              </td>
            </tr>
          </tbody>
        </table>
        <div class="note">
          <code>@kikojs/dom@0.4.5</code> 在 PR #10 合并时只升了版本号与 CHANGELOG，尚未产生 npm
          发布与 git tag；本页描述的变更要从下一次发布（0.4.5 及之后）才会真正出现在 npm
          上。升级前请核对实际安装到的版本。
        </div>
      </section>

      <section id="breaking" class="api-section">
        <h2>破坏性变更</h2>
        <p>以下变化会改变既有代码的安装方式、路由匹配结果或运行时行为，升级时需要逐项检查：</p>
        <table>
          <thead>
            <tr>
              <th>项</th>
              <th>变化</th>
              <th>影响 / 需要做什么</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <strong>依赖模型</strong>
              </td>
              <td>
                <code>signal-polyfill</code> 从 <code>dependencies</code> 改为{" "}
                <strong>peerDependency</strong>（<code>@kikojs/dom</code> /{" "}
                <code>@kikojs/signal</code> / <code>@kikojs/router</code> / <code>@kikojs/hmr</code>{" "}
                均如此）；<code>@kikojs/hmr</code> 的 <code>oxc-parser</code> 从{" "}
                <code>dependencies</code> 改为<strong>可选 peer</strong>（<code>@kikojs/dom</code>{" "}
                仍是其 devDependency）。
              </td>
              <td>
                自己安装 <code>signal-polyfill@^0.2.0</code>，并确保整个运行时<b>只有一份副本</b>
                （monorepo / 双包加载尤其注意）。包入口会做单例检查：检测到两份不同实例直接抛{" "}
                <code>Multiple copies of signal-polyfill detected at runtime</code>。锁文件里有多个
                版本时用 <code>bun dedupe signal-polyfill</code> 等收敛。
              </td>
            </tr>
            <tr>
              <td>
                <strong>dom 不再静态依赖 hmr</strong>
              </td>
              <td>
                <code>@kikojs/dom</code> 不再在运行时 <code>import @kikojs/hmr</code>，改为在 dev
                路径通过全局注册表 <code>globalThis[Symbol.for("kiko:hmr")]</code> 可选访问；{" "}
                <code>@kikojs/hmr</code> 成为 <code>@kikojs/dom</code> 的<b>可选 peer</b>。
              </td>
              <td>
                只安装 <code>@kikojs/dom</code> 的 SPA 不再被拖入 HMR 运行时；需要 HMR 时继续装{" "}
                <code>@kikojs/hmr</code> 并使用 <code>@kikojs/dom/hmr</code> 接线。 纯 SPA
                不需要额外操作。
              </td>
            </tr>
            <tr>
              <td>
                <strong>路由匹配优先级</strong>
              </td>
              <td>
                同一层路由不再按声明顺序匹配，而是按逐段特异性排序：
                <b>静态段（4）&gt; 可选参数（2）&gt; 必选参数（1）&gt; 通配（0）</b>；
                特异性相同才保留声明顺序。<code>/about</code> 恒优先于 <code>/:slug</code>，
                <code>/users/new</code> 优先于 <code>/users/:id</code>。
              </td>
              <td>
                如果你依赖「先声明先匹配」把 <code>*</code> / <code>/:slug</code> 放在前面做兜底，
                行为会变：<code>*</code> 现在永远最后，参数路由让位于同层更具体的静态路由。 需要 404
                兜底请保留顶层 <code>path: "*"</code>，并检查原先依赖声明顺序的歧义路由。
              </td>
            </tr>
            <tr>
              <td>
                <strong>可选参数匹配范围</strong>
              </td>
              <td>
                <code>/u/:id?</code> 现在同时匹配 <code>/u</code>、<code>/u/</code> 与{" "}
                <code>/u/42</code>（旧实现只匹配带斜杠的形态）；可选段可以出现在路径中间，如{" "}
                <code>/a/:x?/b</code> 匹配 <code>/a/b</code> 与 <code>/a/1/b</code>。
              </td>
              <td>
                原先「可选参数缺省时不匹配」的写法（如把它当占位或依赖 404 兜底）需要调整路由表。
              </td>
            </tr>
            <tr>
              <td>
                <strong>生产环境水合默认恢复策略</strong>
              </td>
              <td>
                <code>hydrate()</code> 在 <code>NODE_ENV=production</code> 下默认{" "}
                <code>recover: "client"</code>：失配节点会被客户端重建/回填替换，DOM 以客户端为准，
                已恢复的告警保持静默（<code>onMismatch</code> 仍会调用）。开发/测试环境默认{" "}
                <code>"warn"</code>，行为与旧版一致（告警 + 尽量对齐，不重建）。
              </td>
              <td>
                生产 DOM 在 SSR 失配时可能被客户端改写（旧版只告警不重建）。需要保留旧行为请显式{" "}
                <code>hydrate(root, el, {'{ recover: "warn" }'})</code>；测试/CI 仍可用{" "}
                <code>strict: true</code> 把失配升级为 throw。
              </td>
            </tr>
            <tr>
              <td>
                <strong>组件生命周期归属</strong>
              </td>
              <td>
                组件体内（不在 effect 里）直接创建的 <code>effect</code> /{" "}
                <code>createResource</code> / <code>onCleanup</code> 现在归属当前组件
                owner：路由切换、
                <code>render</code>/<code>hydrate</code> 卸载、For 条目移除、Show 函数 children
                换出等 节点回收时一起释放；此前它们只挂在外层 effect scope
                上，组件卸载后仍持续响应信号。 Show 静态 children
                按既有契约在换出期间保留绑定、换回复用，Show 自身 dispose 时释放。
              </td>
              <td>
                依赖「组件卸载后副作用仍存活」的代码会失效（这是修复泄漏；纯 signal 顶层创建仍需手动
                dispose）。<code>onCleanup</code> 在 effect 外、但处于组件体内的调用现在有实际效果；
                组件外仍是 no-op。
              </td>
            </tr>
            <tr>
              <td>
                <strong>watcher 清理语义</strong>
              </td>
              <td>
                信号绑定的 dispose 变为<b>永久</b>：节点清理后，已排队的微任务不会再把 watcher
                重新武装；复用同一节点时保留原绑定，不再先拆后建。
              </td>
              <td>
                正常升级无感；如果你的测试断言「同一节点在卸载后仍会被旧 watcher 更新」或依赖
                卸载后又复活绑定，结论会变（旧行为是泄漏）。
              </td>
            </tr>
          </tbody>
        </table>
        <div class="note">
          <b>没有</b>移除公开导出或产生不兼容的函数签名变化（只新增导出与可选参数）。依赖面的
          变化（peerDependency / 可选 peer） 与默认恢复策略是本次升级最需要留意的两点。
        </div>
      </section>

      <section id="features" class="api-section">
        <h2>主要新增功能</h2>
        <table>
          <thead>
            <tr>
              <th>功能</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <strong>水合失配恢复与诊断 API</strong>
              </td>
              <td>
                <code>hydrate()</code> 新增 <code>recover</code>（<code>"warn" | "client"</code>，
                <code>true</code>/<code>false</code> 为别名）与 <code>onMismatch</code>；导出类型{" "}
                <code>HydrateMismatch</code> / <code>HydrateRecover</code> /{" "}
                <code>HydratePosition</code>。诊断含 <code>kind</code> / <code>message</code> /{" "}
                <code>path</code> / <code>position</code> / <code>expected</code> /{" "}
                <code>found</code> / <code>node</code> / <code>recovered</code> /{" "}
                <code>strict</code>，可接埋点上报。
              </td>
            </tr>
            <tr>
              <td>
                <strong>多根 / 嵌套水合的独立上下文</strong>
              </td>
              <td>
                每个 <code>hydrate()</code> 根持有独立 <code>HydrateContext</code>（游标、清理登记、{" "}
                <code>strict</code>/<code>recover</code>/<code>onMismatch</code>
                ）；顶层根各自持有信号 恢复槽位，顺序水合多个 Islands 不再互相串扰，根内嵌套{" "}
                <code>hydrate()</code> 不传 <code>state</code>{" "}
                时复用外层恢复窗口。同时水合前会扫描并推进 <code>data-kiko-vN</code>{" "}
                计数器，客户端新建的 <code>&lt;Style&gt;</code> 不会再撞上 SSR 的 scope id。
              </td>
            </tr>
            <tr>
              <td>
                <strong>组件 owner 生命周期</strong>
              </td>
              <td>
                <code>render</code> / <code>hydrate</code> / 路由 <code>Outlet</code>（含 keepAlive
                与 LRU 淘汰）/ Show / For / Suspend / ErrorBoundary / NoSSR 的函数 children / HMR
                热替换实例都建立组件 owner；组件体里的 <code>effect</code> /{" "}
                <code>createResource</code> / <code>onCleanup</code> 随组件卸载、分支换出或路由切换
                自动释放。
              </td>
            </tr>
            <tr>
              <td>
                <strong>HMR 开发期缓存击穿工具</strong>
              </td>
              <td>
                <code>@kikojs/hmr</code>（及 <code>/client</code>）根入口新增 <code>devFetch</code>{" "}
                / <code>withNoCache</code> / <code>withDevCache</code> / <code>cacheBustUrl</code> /{" "}
                <code>noCacheHeaders</code> / <code>isDevMode</code> 等：开发模式 GET 自动带{" "}
                <code>?kiko-dev=…</code> 并声明 <code>cache: "no-store"</code>；开发服务器 HTML{" "}
                <code>no-store</code>、未 hash 的 JS/CSS 回源校验、带内容 hash 的资源{" "}
                <code>immutable</code>；HMR 端点与模块重新导入 一律禁用缓存。生产环境原样透传。
              </td>
            </tr>
            <tr>
              <td>
                <strong>客户端连接默认绕开缓存</strong>
              </td>
              <td>
                <code>connectHmr()</code> 的 SSE / WebSocket GET 默认按 <code>isDevMode()</code>{" "}
                携带时间戳参数（每次重连换新），新增 <code>cacheBust</code> 与 <code>stamp</code>{" "}
                选项；无 bundler HMR 时模块重新导入的 URL 改为「页面会话时间戳 + 自增序」。
              </td>
            </tr>
            <tr>
              <td>
                <strong>SSR 与客户端的属性名对齐</strong>
              </td>
              <td>
                客户端与 SSR 共用同一份 prop → 属性名映射：<code>className</code>→<code>class</code>
                、<code>aria*</code>、HTML IDL 小写属性（<code>tabIndex</code>→<code>tabindex</code>
                ）、<code>xlink:</code>/<code>xml:</code> 命名空间与 SVG 大小写敏感属性（
                <code>viewBox</code>、<code>gradientUnits</code> 等）。
              </td>
            </tr>
            <tr>
              <td>
                <strong>Bun SSE 长连接修复</strong>
              </td>
              <td>
                <code>createBunHmr().fetch</code> 收到 <code>server</code> 时对 SSE GET 调用{" "}
                <code>server.timeout(request, 0)</code>，避免 Bun 默认 10 秒空闲超时把流切断（
                <code>ERR_INCOMPLETE_CHUNKED_ENCODING</code>）；<code>BunHmrUpgradeServer</code>{" "}
                增加可选 <code>timeout?</code> 以兼容旧版/最小注入对象。
              </td>
            </tr>
          </tbody>
        </table>
      </section>

      <section id="fixes" class="api-section">
        <h2>重要修复与行为变化</h2>
        <ul style="color: var(--muted)">
          <li>
            <b>DocumentFragment 分支修复：</b>
            <code>toNodes</code> 把 <code>DocumentFragment</code> 展平为子节点（此前空 fragment
            留在分支快照里，换出时 <code>removeChild</code> 抛 <code>NotFoundError</code>，UI
            卡在旧分支）；水合分支通过 <code>PendingNode</code> 的 <code>rebuild</code> 钩子重新
            物化，避免降级成 <code>[object Object]</code>；<code>Style</code> 的 watcher 改挂在
            anchor 上。
          </li>
          <li>
            <b>节点复用与顺序：</b>
            <code>swapNodes</code> / <code>swapBranch</code> 在前后快照共有的节点上保留 DOM
            身份与绑定；信号出现在数组/分支值时按 marker 建绑定（<code>toNodes([sig])</code>）；{" "}
            <code>For</code> / <code>Show</code> 的清理不再误删被复用节点。
          </li>
          <li>
            <b>首屏空路由水合：</b>
            首个水合路由渲染为空时 <code>Outlet</code> 仍保留锚点，后续导航不会丢内容。
          </li>
          <li>
            <b>SSR 属性输出变化：</b>
            SSR 与客户端现在共用同一份属性名映射：<code>className</code> 输出 <code>class</code>、
            <code>ariaLabel</code> 输出 <code>aria-label</code>、HTML IDL camelCase（如{" "}
            <code>tabIndex</code> → <code>tabindex</code>）小写、
            <code>xlink*</code> / <code>xml*</code> 输出命名空间属性，SVG 大小写敏感属性保持规范
            拼写。依赖旧 SSR 输出或快照测试的需要更新。
          </li>
          <li>
            <b>文档澄清：ErrorBoundary 的 children 契约：</b>
            函数 children 是渲染 thunk（在 <code>Signal.Computed</code> 中求值，读取的 signal
            变化时重跑并重建）；JSX 占位写法保持组件只执行一次。
          </li>
          <li>
            <b>HMR 端点响应头：</b>
            SSE / POST / 预检 / 405 / 400 以及 Bun/Node 适配器的升级失败与错误响应统一带{" "}
            <code>no-store</code> 等禁用缓存头；Bun 适配器会在 <code>hmr.fetch</code> 中只对{" "}
            <code>GET</code> 关闭该请求空闲超时，POST 等短响应不受影响。
          </li>
        </ul>
        <p>路由匹配示例（无需按声明顺序摆放）：</p>
        <CodeBlock src="./assets/snippets/upgrade-route-match.tsx" lang="tsx" />
      </section>

      <section id="upgrade" class="api-section">
        <h2>升级步骤</h2>
        <p class="note">
          下列步骤在包含这些变更的版本发布后适用；当前 npm 上最新版本仍是 0.4.4 / 0.2.1 / 0.4.3 /
          0.1.1。
        </p>
        <ol style="color: var(--muted)">
          <li>
            <b>安装新版本并补齐 peer：</b>
            <code>bun add @kikojs/dom@latest @kikojs/signal@latest</code>（用到路由/HMR 时再加{" "}
            <code>@kikojs/router</code> / <code>@kikojs/hmr</code>）。确认项目里有{" "}
            <code>signal-polyfill@^0.2.0</code>，并且只解析到<b>一份</b>实例 （必要时{" "}
            <code>bun dedupe signal-polyfill</code>）。
          </li>
          <li>
            <b>检查路由表：</b>
            删除对「声明顺序优先」的依赖；<code>*</code> 兜底放顶层；确认 <code>/u/:id?</code>{" "}
            这类可选参数现在会匹配缺省段。
          </li>
          <li>
            <b>检查水合行为：</b>
            如果依赖「生产环境只告警不重建」，显式传 <code>recover: "warn"</code>；需要收集失配 时接{" "}
            <code>onMismatch</code>。多根水合无需再手动串行隔离，但每次 <code>hydrate()</code>{" "}
            仍须是单个同步栈。
          </li>
          <li>
            <b>检查组件体副作用：</b>
            组件顶层创建的 <code>effect</code> / <code>createResource</code> /{" "}
            <code>onCleanup</code> 现在会随组件卸载 / 节点回收释放；如果希望它在组件外持续存在，
            移到模块级并自行管理 <code>dispose()</code>。
          </li>
          <li>
            <b>HMR 宿主：</b>把 <code>server</code> 透传给 <code>hmr.fetch(request, server)</code>
            （SSE 需要）， 或自行关闭空闲超时；用 <code>oxc-parser</code>{" "}
            做模块改写的宿主继续把它装在项目里（
            <code>bun add -d oxc-parser</code>），仅用运行时/客户端/端点则不需要。
          </li>
        </ol>
        <CodeBlock src="./assets/snippets/dom-hydrate-recover.tsx" lang="tsx" />
        <CodeBlock src="./assets/snippets/dom-lifecycle-owner.tsx" lang="tsx" />
      </section>
    </div>
  </Layout>,
  document.getElementById("root")!,
)
