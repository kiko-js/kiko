/**
 * @kikojs/router API 参考页（自静态 router.html 迁移，纯客户端渲染）。
 */
import { render } from "@kikojs/dom"
import { Layout, Toc } from "../shared"
import type { TocItem } from "../shared"
import { Code, CodeBlock } from "../code"

const TOC: TocItem[] = [
  { id: "overview", label: "概览" },
  { id: "install", label: "安装与导入" },
  { id: "createrouter", label: "createRouter" },
  {
    id: "components",
    label: "组件",
    children: [
      { id: "router", label: "Router" },
      { id: "link", label: "Link" },
      { id: "outlet", label: "Outlet" },
      { id: "navigate", label: "Navigate" },
    ],
  },
  { id: "hooks", label: "Hooks" },
  {
    id: "data",
    label: "数据加载、action 与错误态",
    children: [{ id: "actions", label: "action / submit / navigation" }],
  },
  { id: "guards", label: "守卫" },
  { id: "history", label: "History" },
  { id: "ssr", label: "SSR 与水合" },
  { id: "utils", label: "工具函数" },
  { id: "types", label: "类型定义" },
  { id: "example", label: "完整示例" },
]

render(
  <Layout page="router" mainClass="api-grid">
    <Toc items={TOC} />

    <div>
      <section id="overview" class="api-section">
        <h2>概览</h2>
        <p>
          基于 signal 的声明式路由库。路由表（<code>RouteRecord[]</code>）+ 组件（Router / Link /
          Outlet）+ hooks 的模型，支持 path / hash / memory 模式、嵌套路由、动态参数、loader / head
          / 状态码、路由守卫、重定向、SSR 与水合、 编程式导航，完全与{" "}
          <a href="./dom.html">@kikojs/dom</a> 和 <a href="./signal.html">@kikojs/signal</a> 集成。
        </p>
        <div class="note">
          路由状态（location / params / query 等）本身就是标准信号（<code>router.location</code>{" "}
          等），可以直接放进 JSX 或 <code>computed</code>；hooks 返回的{" "}
          <code>ReactiveSnapshot</code> 也带响应式节点品牌（<code>isSignal</code>{" "}
          识别），但字段读取是时点快照。
        </div>
      </section>

      <section id="install" class="api-section">
        <h2>安装与导入</h2>
        <Code code={"bun add @kikojs/router"} lang="shell" />
        <CodeBlock src="./assets/snippets/router-install.ts" lang="ts" />
        <p class="note">
          <code>signal-polyfill</code> 是 peer dependency，需与 <code>@kikojs/dom</code> /{" "}
          <code>@kikojs/signal</code> 共享同一份实例；重复副本会在入口加载时直接抛错。
        </p>
      </section>

      <section id="createrouter" class="api-section">
        <h2>createRouter</h2>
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
                <code>createRouter(options: RouterOptions): Router</code>
              </td>
              <td>创建路由器实例，管理路由状态、导航与守卫。</td>
            </tr>
          </tbody>
        </table>
        <h3>RouterOptions</h3>
        <table>
          <thead>
            <tr>
              <th>字段</th>
              <th>类型</th>
              <th>默认值</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>routes</code>
              </td>
              <td>
                <code>RouteRecord[]</code>
              </td>
              <td>—（必填）</td>
              <td>路由表，支持嵌套、动态参数、守卫与重定向。</td>
            </tr>
            <tr>
              <td>
                <code>mode</code>
              </td>
              <td>
                <code>{'"path" | "hash" | "memory"'}</code>
              </td>
              <td>
                <code>{'"path"'}</code>
              </td>
              <td>
                路由模式，决定内部使用的 history adapter；传入 <code>history</code> 时忽略，模式取自{" "}
                <code>history.kind</code>。
              </td>
            </tr>
            <tr>
              <td>
                <code>history</code>
              </td>
              <td>
                <code>HistoryAdapter</code>
              </td>
              <td>—</td>
              <td>
                注入 history 实例（可跨 router 共享）。缺省时按 <code>mode</code>{" "}
                自建并拥有其生命周期；注入时只解绑自身。
              </td>
            </tr>
            <tr>
              <td>
                <code>base</code>
              </td>
              <td>
                <code>string</code>
              </td>
              <td>
                <code>{'""'}</code>
              </td>
              <td>基本路径前缀（path 模式下生效）。</td>
            </tr>
            <tr>
              <td>
                <code>beforeEach</code>
              </td>
              <td>
                <code>RouteGuard | RouteGuard[]</code>
              </td>
              <td>—</td>
              <td>全局前置守卫。</td>
            </tr>
            <tr>
              <td>
                <code>afterEach</code>
              </td>
              <td>
                <code>{"((to, from) => void) | ((to, from) => void)[]"}</code>
              </td>
              <td>—</td>
              <td>全局后置钩子。</td>
            </tr>
            <tr>
              <td>
                <code>scrollBehavior</code>
              </td>
              <td>
                <code>{"(to, from, savedPosition) => …"}</code>
              </td>
              <td>—</td>
              <td>
                导航完成后决定滚动目标；配置后接管 <code>history.scrollRestoration</code>
                （引用计数，最后 dispose 时恢复），支持坐标、元素、平滑滚动与{" "}
                <code>savedPosition</code>。
              </td>
            </tr>
            <tr>
              <td>
                <code>hydrationData</code>
              </td>
              <td>
                <code>{"RouterHydrationData | string | null"}</code>
              </td>
              <td>自动扫描</td>
              <td>
                服务端 → 客户端路由水合数据；不传时自动读取页面中的 <code>#kiko-router-data</code>{" "}
                脚本。路径与匹配链一致时采用 loader 数据 / head / 状态码，不重复执行初始 loader。
              </td>
            </tr>
          </tbody>
        </table>
        <h3>Router 实例</h3>
        <table>
          <thead>
            <tr>
              <th>成员</th>
              <th>类型</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>location / path / params / query / matched / currentRoute</code>
              </td>
              <td>signal</td>
              <td>
                路由状态（标准信号，可直接用于 JSX / computed）。其中 <code>path</code>{" "}
                只含路径部分：query/hash 变化不会触发依赖 <code>matched</code> / <code>params</code>{" "}
                / <code>currentRoute</code> 的订阅。
              </td>
            </tr>
            <tr>
              <td>
                <code>loaderData / head / actionData / actionError / errors</code>
              </td>
              <td>signal</td>
              <td>
                当前匹配链的 loader 数据（按匹配深度下标）、合并后的 head 描述、最近一次 action 数据
                / 错误，以及按匹配深度记录的错误数组（无错为 <code>null</code>）；均为{""}
                <code>Signal.State</code>。
              </td>
            </tr>
            <tr>
              <td>
                <code>navigation</code>
              </td>
              <td>signal</td>
              <td>
                <code>Signal.Computed&lt;'idle' | 'loading' | 'submitting'&gt;</code>
                ：初始加载与普通导航 为 <code>loading</code>，表单提交全程为 <code>submitting</code>
                ，空闲为
                <code>idle</code>。
              </td>
            </tr>
            <tr>
              <td>
                <code>status / notFound</code>
              </td>
              <td>signal</td>
              <td>
                当前 HTTP 状态码（默认 200；未匹配 / catch-all / <code>notFound()</code> 为
                404）与是否 404（<code>Signal.Computed</code>）。
              </td>
            </tr>
            <tr>
              <td>
                <code>ready</code>
              </td>
              <td>Promise</td>
              <td>
                初始导航（首屏守卫、重定向、loader）落定后 resolve 为{" "}
                <code>{"{ ...location, status, head, notFound }"}</code>；SSR 渲染前必须 await。
              </td>
            </tr>
            <tr>
              <td>
                <code>navigate / push / replace</code>
              </td>
              <td>方法</td>
              <td>编程式导航。</td>
            </tr>
            <tr>
              <td>
                <code>submit(to, options?)</code>
              </td>
              <td>方法</td>
              <td>
                表单提交：<code>submitting</code> → 守卫 → leaf action → redirect/notFound →
                重跑目标链 loader → 提交 URL / location / afterEach → <code>idle</code>；返回{" "}
                <code>SubmitResult</code>（
                <code>{"{ status, location, actionData, actionError }"}</code>）。
              </td>
            </tr>
            <tr>
              <td>
                <code>invalidate() / prefetch(to)</code>
              </td>
              <td>方法</td>
              <td>
                <code>invalidate()</code> 原地重跑当前匹配链 loader（不重建组件、不跑守卫 /
                afterEach）；
                <code>prefetch(to)</code> 预取目标链 loader（fullPath 消耗式缓存，失败不抛出）。
              </td>
            </tr>
            <tr>
              <td>
                <code>back / forward / go</code>
              </td>
              <td>方法</td>
              <td>历史前进后退。</td>
            </tr>
            <tr>
              <td>
                <code>beforeEach / afterEach</code>
              </td>
              <td>方法</td>
              <td>运行时注册守卫 / 钩子，返回取消函数。</td>
            </tr>
            <tr>
              <td>
                <code>dispose</code>
              </td>
              <td>方法</td>
              <td>清理监听器与状态。</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section id="components" class="api-section">
        <h2>组件</h2>

        <h3 id="router">Router</h3>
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
                <code>router</code>
              </td>
              <td>
                <code>Router</code>
              </td>
              <td>路由器实例。</td>
            </tr>
            <tr>
              <td>
                <code>children</code>
              </td>
              <td>
                <code>Node</code>
              </td>
              <td>子内容（通常包含 Link、Outlet）。</td>
            </tr>
          </tbody>
        </table>
        <p>
          建立当前路由上下文（供 hooks 与 Link 使用），卸载时调用 <code>router.dispose()</code>。
        </p>

        <h3 id="route">路由表</h3>
        <p>
          路由使用<strong>普通对象数组</strong>声明（<code>RouteRecord</code>），见
          <a href="#createrouter">RouterOptions.routes</a>。kiko 只提供配置式路由——
          路由表是纯数据，便于测试、代码分割与未来的自动化路由（如文件路由）生成。
        </p>
        <p>
          <b>匹配优先级：</b>同一层路由按逐段特异性排序，与声明顺序无关——静态段 &gt; 可选参数 &gt;
          必选参数 &gt; 通配（<code>*</code>），特异性相同时保留声明顺序。因此 <code>/about</code>{" "}
          恒优先于 <code>/:slug</code>，<code>/users/new</code> 优先于 <code>/users/:id</code>，
          <code>*</code> 永远最后作为 404 兜底。
        </p>
        <p>
          <b>可选参数：</b>
          <code>/u/:id?</code> 同时匹配 <code>/u</code>、<code>/u/</code> 与 <code>/u/42</code>；
          可选段也可出现在路径中间（<code>/a/:x?/b</code> 匹配 <code>/a/b</code> 与{" "}
          <code>/a/1/b</code>）。嵌套子路由在每一层各自按同样规则排序。
        </p>
        <p>
          路由记录字段：<code>path</code>、<code>component</code>、<code>loader</code>、
          <code>head</code>、<code>status</code>、children（嵌套相对路径）、
          <code>meta</code>、<code>beforeEnter</code> / <code>beforeLeave</code>、
          <code>redirect</code> 与 <code>keepAlive</code>。路径参数支持 <code>:param</code>、
          <code>:param?</code>、<code>:param(正则)</code> 与段级通配 <code>*</code>（存入{" "}
          <code>params["*"]</code>）。
        </p>

        <h3 id="link">Link</h3>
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
                <code>to</code>
              </td>
              <td>
                <code>string</code>
              </td>
              <td>目标路径。</td>
            </tr>
            <tr>
              <td>
                <code>replace</code>
              </td>
              <td>
                <code>boolean</code>
              </td>
              <td>替换当前历史记录（默认 false）。</td>
            </tr>
            <tr>
              <td>
                <code>state</code>
              </td>
              <td>
                <code>unknown</code>
              </td>
              <td>附加导航状态。</td>
            </tr>
            <tr>
              <td>
                <code>activeClass</code>
              </td>
              <td>
                <code>string</code>
              </td>
              <td>当前路径匹配时添加的 class。</td>
            </tr>
            <tr>
              <td>
                <code>exact</code>
              </td>
              <td>
                <code>boolean</code>
              </td>
              <td>精确匹配时才添加 activeClass（默认前缀匹配）。</td>
            </tr>
            <tr>
              <td>
                <code>children</code>
              </td>
              <td>
                <code>Node</code>
              </td>
              <td>链接内容。</td>
            </tr>
          </tbody>
        </table>
        <p>
          渲染为 <code>{"<a>"}</code>；点击时在 router 上执行导航（<code>ctrl/meta/shift</code>{" "}
          键或非主键点击、<code>target</code> / <code>download</code> / <code>rel="external"</code>{" "}
          时不拦截）。拦截判断依赖委托 handler 的 <code>e.currentTarget</code>（现为持有 handler
          的元素）。
        </p>

        <h3 id="outlet">Outlet</h3>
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
                <code>router</code>
              </td>
              <td>
                <code>Router</code>
              </td>
              <td>指定路由器（可选，默认使用最近的 Router）。</td>
            </tr>
            <tr>
              <td>
                <code>keepAlive</code>
              </td>
              <td>
                <code>{"boolean | { max? }"}</code>
              </td>
              <td>
                离屏保留：切走时只 detach、不清理子树，组件不重跑、状态不丢失，再次进入原样恢复。{" "}
                <code>max</code> 为 LRU 上限（默认 10）。路由表里 <code>RouteRecord.keepAlive</code>{" "}
                或后代路由标记了 keepAlive 时自动生效，这里可覆盖/关闭。
              </td>
            </tr>
            <tr>
              <td>
                <code>keyBy</code>
              </td>
              <td>
                <code>{"(entry, router) => unknown"}</code>
              </td>
              <td>
                自定义实例键。默认只按路由身份（<code>route.path</code>）缓存——query/hash/params
                都是组件内部通过 hook 响应式消费的数据，变化不重建组件；需要按参数/URL 区分实例时
                返回稳定值即可。
              </td>
            </tr>
          </tbody>
        </table>
        <p>
          渲染当前匹配路由的组件，用于嵌套布局。组件函数在同一个路由身份下
          <strong>只执行一次</strong>
          ：query / hash / 本层 params 变化不会重跑组件，而是由 <code>useParams()</code> /{" "}
          <code>useQuery()</code> / <code>router.path</code>{" "}
          等信号驱动页面数据更新（分页、筛选等）。切到其他路由时，默认清理旧子树；开启{" "}
          <code>keepAlive</code> 后离屏保留，回来时原状态恢复。
        </p>
        <div class="note">
          路由组件里请用 hooks 的响应式访问器（放进 <code>computed</code> / effect / signal
          绑定），不要依赖一次性 props 快照——props.params / props.query 只在首次渲染时定格。 注意{" "}
          <code>useParams().id</code> 这类<strong>字段读取是时点快照</strong>，直接写在 JSX
          或普通表达式里不会随后续导航更新；请用 <code>computed(() =&gt; useParams().id)</code>{" "}
          再绑定。
        </div>
        <p>
          路由组件体里直接创建的 <code>effect</code> / <code>createResource</code> /{" "}
          <code>onCleanup</code> 归属当前路由分支持有的组件 owner：路由切走时释放，开启{" "}
          <code>keepAlive</code> 时随离屏条目保留，LRU 淘汰或 <code>Outlet</code> 卸载时释放。
        </p>
        <CodeBlock src="./assets/snippets/router-keepalive.tsx" lang="tsx" />

        <h3 id="navigate">Navigate</h3>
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
                <code>to</code>
              </td>
              <td>
                <code>string</code>
              </td>
              <td>跳转目标。</td>
            </tr>
            <tr>
              <td>
                <code>replace</code>
              </td>
              <td>
                <code>boolean</code>
              </td>
              <td>替换当前历史记录（默认 true）。</td>
            </tr>
          </tbody>
        </table>
        <p>
          客户端挂载后由 effect 触发导航（每次只导航一次），不渲染任何 DOM；SSR 输出为空。
          服务端重定向请使用守卫 / loader + <code>await router.ready</code> + HTTP 3xx。
        </p>
      </section>

      <section id="hooks" class="api-section">
        <h2>Hooks</h2>
        <table>
          <thead>
            <tr>
              <th>Hook</th>
              <th>返回</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>useRouter()</code>
              </td>
              <td>
                <code>Router</code>
              </td>
              <td>获取当前 router 实例（Router 外调用抛错）。</td>
            </tr>
            <tr>
              <td>
                <code>useParams()</code>
              </td>
              <td>
                <code>RouteParams</code>
              </td>
              <td>
                当前动态路由参数的响应式快照（字段读取为时点值；用{" "}
                <code>computed(() =&gt; useParams().id)</code> 响应变化）。
              </td>
            </tr>
            <tr>
              <td>
                <code>useQuery()</code>
              </td>
              <td>
                <code>RouteQuery</code>
              </td>
              <td>当前查询参数的响应式快照（字段读取为时点值）。</td>
            </tr>
            <tr>
              <td>
                <code>useLocation()</code>
              </td>
              <td>
                <code>RouteLocation</code>
              </td>
              <td>当前 location 的响应式快照（字段读取为时点值）。</td>
            </tr>
            <tr>
              <td>
                <code>useRoute()</code>
              </td>
              <td>
                <code>{"{ route, matched, params, query, location }"}</code>
              </td>
              <td>完整路由上下文的响应式快照（字段读取为时点值）。</td>
            </tr>
            <tr>
              <td>
                <code>tryUseRouter()</code>
              </td>
              <td>
                <code>{"Router | null"}</code>
              </td>
              <td>安全获取 router，Router 外返回 null。</td>
            </tr>
            <tr>
              <td>
                <code>useNavigate()</code>
              </td>
              <td>
                <code>{"(to, options?) => Promise<void>"}</code>（<code>to</code> 也可传数字触发{" "}
                <code>go</code>）
              </td>
              <td>获取绑定当前 router 的导航函数（Router 内调用）。</td>
            </tr>
            <tr>
              <td>
                <code>useLoaderData(index?)</code>
              </td>
              <td>
                <code>{"ReactiveSnapshot<T | undefined>"}</code>
              </td>
              <td>
                当前路由组件所属匹配项（或指定深度）的 loader 数据；参数 / query 变化重跑 loader
                后快照原地更新，组件不重建。
              </td>
            </tr>
            <tr>
              <td>
                <code>useNavigation()</code>
              </td>
              <td>
                <code>ReactiveSnapshot&lt;{"'idle' | 'loading' | 'submitting'"}&gt;</code>
              </td>
              <td>
                当前导航状态（表单提交全程为 <code>submitting</code>）。
              </td>
            </tr>
            <tr>
              <td>
                <code>useSubmit()</code>
              </td>
              <td>
                <code>{"(to, options?) => Promise<SubmitResult>"}</code>
              </td>
              <td>绑定当前 router 的表单提交函数。</td>
            </tr>
            <tr>
              <td>
                <code>useActionData&lt;T&gt;()</code>
              </td>
              <td>
                <code>{"ReactiveSnapshot<T | undefined>"}</code>
              </td>
              <td>
                最近一次 action 成功返回的数据（普通导航后为 <code>undefined</code>）。
              </td>
            </tr>
            <tr>
              <td>
                <code>useActionError&lt;T&gt;()</code>
              </td>
              <td>
                <code>{"ReactiveSnapshot<T | null>"}</code>
              </td>
              <td>
                最近一次 action 抛出的非控制流错误（无错为 <code>null</code>）。
              </td>
            </tr>
            <tr>
              <td>
                <code>useRouteError(index?)</code>
              </td>
              <td>
                <code>{"ReactiveSnapshot<T | null>"}</code>
              </td>
              <td>当前 / 指定匹配深度的 loader / action 错误。</td>
            </tr>
            <tr>
              <td>
                <code>useIsActive(to, {"{ exact? }"})</code>
              </td>
              <td>
                <code>ReactiveSnapshot&lt;boolean&gt;</code>
              </td>
              <td>
                当前路径是否命中 <code>to</code>，与 <code>Link</code> 同款分段匹配。
              </td>
            </tr>
            <tr>
              <td>
                <code>useMatch(pattern)</code>
              </td>
              <td>
                <code>{"ReactiveSnapshot<RouteParams | null>"}</code>
              </td>
              <td>
                当前路径对任意 <code>pattern</code> 的匹配参数，未匹配为 <code>null</code>。
              </td>
            </tr>
          </tbody>
        </table>
        <p class="note">
          hooks 返回<strong>响应式快照</strong>（<code>ReactiveSnapshot</code>）：可直接调用{" "}
          <code>()</code>、读 <code>.get()</code>，也可访问字段。注意字段访问（如{" "}
          <code>useParams().id</code>）是<strong>时点快照</strong>，不会建立后续更新；要响应式
          消费请把整个 hook 调用放进 <code>computed</code> / effect，例如{" "}
          <code>computed(() =&gt; useParams().id)</code>，再绑定到 JSX。快照本身带响应式节点标记 （
          <code>isSignal</code> 识别），可直接作为 <code>Show</code> 的 <code>when</code> /{" "}
          <code>For</code> 的 <code>each</code> / JSX 绑定的响应式源（例如{" "}
          <code>{'<Show when={useIsActive("/users")}>…</Show>'}</code> 会随路径变化）。同一路由
          身份下组件函数只执行一次，query/hash/参数变化不重跑组件；也可以直接用{" "}
          <code>router.location</code> / <code>router.params</code> 等信号。
        </p>
        <CodeBlock src="./assets/snippets/router-hooks.tsx" lang="tsx" />
      </section>

      <section id="data" class="api-section">
        <h2>数据加载、action 与错误态</h2>
        <p>
          路由记录提供 <code>loader</code> / <code>action</code> / <code>errorComponent</code> /{" "}
          <code>head</code> 与 <code>status</code>，把数据获取、表单提交、错误态、文档 head 与 HTTP
          状态纳入路由生命周期。loader 在导航提交前并行执行并阻塞本次导航（旧页面保持可见）；参数 /
          query 变化会重新执行 loader 并原地更新快照，而组件函数只执行一次。
        </p>
        <CodeBlock src="./assets/snippets/router-data.tsx" lang="tsx" />
        <table>
          <thead>
            <tr>
              <th>字段</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>loader</code>
              </td>
              <td>
                接收 <code>{"{ params, query, location, route, router, signal }"}</code>
                ，返回任意值或 Promise。<code>signal</code> 在新导航覆盖、重定向或 router dispose 时
                abort；可抛出或返回 <code>redirect()</code> / <code>redirectReplace()</code> /{" "}
                <code>notFound(data?)</code>。 结果按匹配深度存入 <code>router.loaderData</code>
                ，通过 <code>useLoaderData()</code> 读取。
              </td>
            </tr>
            <tr>
              <td>
                <code>action</code>
              </td>
              <td>
                接收 <code>{"{ request, params, query, location, route, router, signal }"}</code>
                ；在 <code>router.submit</code> / <code>useSubmit</code> 时由目标匹配链
                <strong>最深层（leaf）</strong>路由执行， 之后重跑目标链 loader。{""}
                <code>request</code> 由 router 按目标 URL 构造（<code>origin</code> +{" "}
                <code>base</code> +<code>fullPath</code>；SSR 默认 <code>http://localhost</code>
                ），支持 <code>await ctx.request.formData()</code>。返回值写入{" "}
                <code>router.actionData</code>； <code>redirect()</code> / <code>notFound()</code>{" "}
                只有作为 helper 描述符（返回值或抛出）才走控制流。
              </td>
            </tr>
            <tr>
              <td>
                <code>errorComponent</code>
              </td>
              <td>
                该匹配深度存在 loader / action 错误时由 <code>{"<Outlet>"}</code> 渲染，{""}
                <code>ctx = {"{ error, route, params, query, location, router, reset }"}</code>（
                <code>error</code> /<code>params</code> / <code>query</code> / <code>location</code>{" "}
                为响应式快照）；<code>reset()</code> 清除本层及更深错误并重跑 loader。未定义{" "}
                <code>errorComponent</code> 时仍渲染路由组件（错误可在 <code>router.errors</code> /
                <code>useRouteError()</code> 中读取）。
              </td>
            </tr>
            <tr>
              <td>
                <code>head</code>
              </td>
              <td>
                <code>HeadDescriptor</code>（<code>title</code> / <code>meta</code> /{" "}
                <code>links</code>）、字符串（等价 <code>{"{ title }"}</code>）或基于 loader
                数据的函数 （支持异步）。匹配链按父→子合并（子级 title 覆盖父级，meta / links
                追加）；客户端 <code>{"<Router>"}</code> 自动写 <code>document.head</code>{" "}
                并在卸载时清理，服务端用 <code>renderHead(router)</code> 输出 HTML。
              </td>
            </tr>
            <tr>
              <td>
                <code>status</code>
              </td>
              <td>
                路由 HTTP 状态码（缺省 200；catch-all / 未匹配 / <code>notFound()</code> 为 404），
                通过 <code>router.status</code> 读取；<code>router.notFound</code> 表示是否 404。
              </td>
            </tr>
          </tbody>
        </table>
        <div class="note">
          <code>useLoaderData(index?)</code> 返回 <code>ReactiveSnapshot</code>：可调用 /{" "}
          <code>.get()</code>， 字段读取仍是时点快照。初始路由带 loader 时，
          <code>{"<Outlet>"}</code> 会等数据落定后再执行路由组件。loader 抛出{" "}
          <code>notFound()</code> 时以 404 落定并渲染 catch-all，同时保留布局前缀的 loader 数据；
          <code>redirect()</code> 会作废其它 loader 并重新完整跑守卫链。loader 抛出非控制流错误会
          记录到 <code>router.errors[index]</code> 并 <code>reportError</code>，导航仍提交
          location。
        </div>
        <h3 id="actions">action / submit / navigation</h3>
        <p>
          表单提交用 <code>useSubmit()</code>（或 <code>router.submit(to, options?)</code>）：流程为{" "}
          <code>navigation = submitting</code> → 守卫 → 目标 leaf 路由的 <code>action</code>（leaf
          无 action 跳过）→ redirect / notFound 处理 → 重跑目标链 loader → 提交 URL / location /
          afterEach → <code>idle</code>。options 支持 <code>method</code>（默认 POST）、
          <code>formData</code>（<code>FormData</code> 或普通对象：数组重复 append、
          <code>undefined</code> 跳过）、
          <code>headers</code>、<code>replace</code>、<code>state</code>；返回{" "}
          <code>SubmitResult</code>（<code>status: "committed" | "blocked" | "stale"</code>）。同
          URL 提交且未 <code>replace</code> 不新增历史条目。
        </p>
        <CodeBlock src="./assets/snippets/router-actions.tsx" lang="tsx" />
        <p class="note">
          <strong>控制流区别</strong>：action <strong>返回值</strong>中只有 <code>redirect()</code>{" "}
          /<code>redirectReplace()</code> / <code>notFound()</code> helper 描述符才算控制流——恰好含{" "}
          <code>path</code> 字段的普通对象仍是 <code>actionData</code>；<strong>抛出</strong>
          的结构同形对象按控制流处理。
          <code>action</code> 非控制流抛错写入 <code>router.actionError</code> 与{" "}
          <code>router.errors[leafIndex]</code>； 普通导航与提交会清除 action 状态，
          <code>invalidate()</code> 保留。SSR 可在 <code>await router.ready</code>
          后直接 <code>await router.submit(...)</code> 再渲染。
        </p>
        <p>
          <strong>invalidate / prefetch</strong>：<code>await router.invalidate()</code>{" "}
          重新执行当前 URL 匹配链 loader 并提交新数据（保留 location / state 与组件实例、不跑守卫 /
          afterEach；更新 loaderData / head / errors / notFound；期间{" "}
          <code>navigation = loading</code>；清空 prefetch 缓存）。
          <code>await router.prefetch(to)</code> 预取目标链 loader：缓存键为含 query / hash 的{" "}
          <code>fullPath</code>（不含 state），结果缓存整条 data phase
          供下一次同路径导航复用一次（消耗后删除； 不执行 loader / 函数 head）；并发去重、在途
          prefetch 会被同路径导航等待复用；失败不抛出并丢弃缓存； 带 action 的 submit
          不使用并作废目标缓存；SSR 下为无操作。
        </p>
        <p>
          <strong>hash 自动滚动</strong>：未配置 <code>scrollBehavior</code> 且导航目标带{" "}
          <code>#id</code> 时， 提交后下一帧查找 <code>#id</code> 并 <code>scrollIntoView</code>
          （找不到忽略；SSR 无操作）；配置了 <code>scrollBehavior</code> 时完全由钩子接管。
        </p>
        <p class="note">
          SSR 时用 <code>serializeRouterData(router)</code> 生成 <code>RouterHydrationData</code>，
          <code>renderRouterDataScript(router)</code>（或{" "}
          <code>renderRouterDataScriptFromData(data)</code>）输出 <code>#kiko-router-data</code>{" "}
          脚本。客户端 <code>createRouter</code> 自动扫描该脚本，或通过{" "}
          <code>{"createRouter({ hydrationData })"}</code> 显式传入；location
          与匹配链一致时直接采用数据 / head / status，不重复执行 loader。
        </p>
      </section>

      <section id="guards" class="api-section">
        <h2>守卫</h2>
        <p>
          守卫通过 <code>beforeEach</code>（全局）或{" "}
          <code>RouteRecord.beforeEnter / beforeLeave</code>
          （路由级）注册。守卫返回 <code>true</code>（放行）、<code>false</code>（阻止）、
          <code>string</code>（重定向路径）或 <code>RedirectDescriptor</code>；支持异步（
          <code>Promise</code>）。
        </p>
        <p>
          执行顺序与 Vue Router 一致：全局 <code>beforeEach</code> → 离开守卫{" "}
          <code>beforeLeave</code>（最深子路由向父路由）→ 目标路由的 <code>redirect</code> →
          进入守卫 <code>beforeEnter</code>（父路由向子路由）。重定向目标会重新完整跑一遍
          守卫链与重定向（受重定向深度上限保护），首屏渲染的 <code>router.ready</code> 在整条
          链落定后才 resolve。
        </p>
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
                <code>createAuthGuard</code>
              </td>
              <td>
                <code>createAuthGuard(predicate, redirectTo): RouteGuard</code>
              </td>
              <td>认证守卫：predicate 返回 falsy 时重定向。</td>
            </tr>
            <tr>
              <td>
                <code>combineGuards</code>
              </td>
              <td>
                <code>combineGuards(...guards): RouteGuard</code>
              </td>
              <td>组合多个守卫，按顺序执行，遇到第一个拦截结果立即返回。</td>
            </tr>
          </tbody>
        </table>
        <CodeBlock src="./assets/snippets/router-guards.tsx" lang="tsx" />
      </section>

      <section id="history" class="api-section">
        <h2>History</h2>
        <p>
          <code>createRouter</code> 按 <code>mode</code> 自动选择 adapter：path 模式用{" "}
          <code>createPathHistory</code>（History API），hash 模式用 <code>createHashHistory</code>
          （hashchange），memory 模式用 <code>createMemoryHistory</code>（纯内存条目栈，无 DOM
          依赖，适用于测试 / SSR / 非浏览器环境）。三个工厂也可单独创建；传入 <code>history</code>{" "}
          时 <code>mode</code> 取自 <code>history.kind</code>，同一实例可被多个 router 共享。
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
                <code>createPathHistory(base?)</code>
              </td>
              <td>基于 History API 的 path 模式 adapter。</td>
            </tr>
            <tr>
              <td>
                <code>createHashHistory()</code>
              </td>
              <td>基于 hashchange 的 hash 模式 adapter。</td>
            </tr>
            <tr>
              <td>
                <code>createMemoryHistory(initial?)</code>
              </td>
              <td>纯内存条目栈，不触碰 URL；SSR 必须使用它。</td>
            </tr>
          </tbody>
        </table>
        <p>
          adapter 接口：<code>kind</code>、
          <code>location: Signal.State&lt;HistoryLocation&gt;</code> （唯一事实源，push / replace /
          go / 浏览器事件都会同步它）、<code>push</code> / <code>replace</code> / <code>go</code> /{" "}
          <code>back</code> / <code>forward</code>、<code>getEntryScroll</code> /{" "}
          <code>setEntryScroll</code>（供 <code>scrollBehavior</code> 使用）与 <code>dispose</code>
          。<code>HistoryLocation = {"{ path, hash, state }"}</code>，其中 <code>path</code> 含
          query，<code>hash</code> 不含 <code>#</code>。
        </p>
        <CodeBlock src="./assets/snippets/router-history.ts" lang="ts" />
      </section>

      <section id="ssr" class="api-section">
        <h2>SSR 与水合</h2>
        <p>
          路由树可在服务端字符串模式下渲染：服务端使用 <code>createMemoryHistory</code> +{" "}
          <code>withSSRRouter</code>（<code>@kikojs/router/server</code>，AsyncLocalStorage
          按请求隔离），并在渲染前 <code>await router.ready</code>；<code>Outlet</code>{" "}
          静态渲染当前匹配，<code>Link</code> 输出静态 <code>{"<a>"}</code>，<code>Navigate</code>{" "}
          输出为空。并发请求不要使用模块级 <code>setActiveRouter</code>。
        </p>
        <CodeBlock src="./assets/snippets/router-ssr.tsx" lang="tsx" />
        <ul style="color: var(--muted); margin-bottom: 22px">
          <li>
            <strong>错误 / action 状态：</strong>
            <code>await router.ready</code> 后 <code>{"<Outlet>"}</code>
            会在 loader / action 错误深度渲染 <code>errorComponent</code>；loader 抛{" "}
            <code>notFound()</code> 仍走 catch-all 且 <code>ready.status === 404</code>。服务端可在
            ready 后直接 <code>await router.submit(...)</code> 执行 action 再渲染，
            <code>useActionData()</code>
            可取到数据；<code>serializeRouterData</code> 在存在错误 / action
            状态时输出可选字段供客户端水合采用。
          </li>
        </ul>
        <div class="note">
          客户端用 <code>hydrate</code> 直接采纳 SSR 产物：<code>{"<Router>"}</code>{" "}
          在渲染帧内解析自身，<code>Outlet</code> 采纳当前路由内容并建立后续导航锚点。客户端按真实
          URL 重建 router，路由表需与服务端一致；<code>#kiko-router-data</code> 或{" "}
          <code>hydrationData</code> 提供 loader 数据 / head / status（以及存在时的 errors /
          actionData / actionError），匹配链一致时跳过重复 loader。SSR 显式传{" "}
          <code>{"<Outlet router={router} />"}</code> 也可（嵌套布局自动向子级传递），但{" "}
          <code>Link</code> 与 hooks 建议统一走 <code>withSSRRouter</code>。
        </div>
      </section>

      <section id="utils" class="api-section">
        <h2>工具函数</h2>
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
                <code>redirect</code>
              </td>
              <td>
                <code>redirect(path, state?): RedirectDescriptor</code>
              </td>
              <td>创建重定向描述（push）。</td>
            </tr>
            <tr>
              <td>
                <code>redirectReplace</code>
              </td>
              <td>
                <code>redirectReplace(path, state?): RedirectDescriptor</code>
              </td>
              <td>创建重定向描述（replace）。</td>
            </tr>
            <tr>
              <td>
                <code>notFound(data?)</code>
              </td>
              <td>
                <code>notFound(data?): NotFoundDescriptor</code>
              </td>
              <td>
                loader 抛出 / 返回后以 404 落定并渲染 catch-all；<code>data</code> 透传给 catch-all
                路由的 loader 数据。
              </td>
            </tr>
            <tr>
              <td>
                <code>buildPath</code>
              </td>
              <td>
                <code>buildPath(path, query?): string</code>
              </td>
              <td>构建带查询字符串的路径。</td>
            </tr>
            <tr>
              <td>
                <code>getQueryValue</code>
              </td>
              <td>
                <code>{"getQueryValue(query, key): string | undefined"}</code>
              </td>
              <td>从 query 对象提取单值（数组取首项）。</td>
            </tr>
            <tr>
              <td>
                <code>pathsEqual</code>
              </td>
              <td>
                <code>pathsEqual(a, b): boolean</code>
              </td>
              <td>比较路径是否匹配（忽略查询串、hash 与尾部斜杠）。</td>
            </tr>
            <tr>
              <td>
                <code>navigateFrom</code>
              </td>
              <td>
                <code>{"navigateFrom(router): (to, options?) => void"}</code>
              </td>
              <td>
                把 router 绑定为导航函数（组件内请用 <code>useNavigate()</code> hook）。
              </td>
            </tr>
            <tr>
              <td>
                <code>defineRoutes</code>
              </td>
              <td>
                <code>defineRoutes(routes)</code>
              </td>
              <td>
                保留路由表字面量类型；配合 <code>RoutePaths</code> 与模块增强{" "}
                <code>RouterPaths</code> 获得全库跳转目标校验。
              </td>
            </tr>
            <tr>
              <td>
                <code>renderHead</code>
              </td>
              <td>
                <code>renderHead(router | descriptor)</code>
              </td>
              <td>
                把 head 描述渲染为 <code>{"<title>"}</code> / <code>{"<meta>"}</code> /{" "}
                <code>{"<link>"}</code> HTML，供 SSR 注入 <code>{"<head>"}</code>。
              </td>
            </tr>
            <tr>
              <td>
                <code>serializeRouterData</code>
              </td>
              <td>
                <code>serializeRouterData(router)</code>
              </td>
              <td>
                生成 <code>RouterHydrationData</code>（location / matched / loader 数据 / status /
                head / notFound；存在时附带 errors / actionData / actionError）。
              </td>
            </tr>
            <tr>
              <td>
                <code>renderRouterDataScript</code>
              </td>
              <td>
                <code>renderRouterDataScript(router)</code> /{" "}
                <code>renderRouterDataScriptFromData(data)</code>
              </td>
              <td>
                输出 <code>#kiko-router-data</code> 内联 JSON 脚本。
              </td>
            </tr>
          </tbody>
        </table>
        <CodeBlock src="./assets/snippets/router-utils.ts" lang="ts" />
      </section>

      <section id="types" class="api-section">
        <h2>类型定义</h2>
        <table>
          <thead>
            <tr>
              <th>类型</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>RouteParams</code>
              </td>
              <td>
                <code>{"Record<string, string>"}</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>RouteQuery</code>
              </td>
              <td>
                <code>{"Record<string, string | string[]>"}</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>RouteMode</code>
              </td>
              <td>
                <code>{'"path" | "hash" | "memory"'}</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>RouteLocation</code>
              </td>
              <td>
                <code>{"{ path, hash, query, fullPath, state, key }"}</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>NavigateOptions</code>
              </td>
              <td>
                <code>{"{ replace?, state? }"}</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>RouteRecord</code>
              </td>
              <td>
                路由配置记录：
                <code>
                  {
                    "{ path, component?, loader?, head?, status?, keepAlive?, children?, meta?, beforeEnter?, beforeLeave?, redirect? }"
                  }
                </code>
              </td>
            </tr>
            <tr>
              <td>
                <code>KeepAlive / KeepAliveOptions</code>
              </td>
              <td>
                <code>{"boolean | { max? }"}</code>——离屏保留开关与 LRU 上限（默认 10）。
              </td>
            </tr>
            <tr>
              <td>
                <code>RouteComponentProps</code>
              </td>
              <td>
                路由组件 props：<code>{"{ params, query, location, router }"}</code>；前三个是{" "}
                <code>ReactiveSnapshot</code>（字段读取为时点快照）。
              </td>
            </tr>
            <tr>
              <td>
                <code>RouteGuardResult</code>
              </td>
              <td>
                <code>{"boolean | string | RedirectDescriptor | undefined"}</code>（可 Promise）
              </td>
            </tr>
            <tr>
              <td>
                <code>RedirectDescriptor</code>
              </td>
              <td>
                <code>{"{ path, replace?, state? }"}</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>RouteGuard</code>
              </td>
              <td>
                <code>{"(to, from, router) => RouteGuardResult"}</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>RouteMatch</code>
              </td>
              <td>
                匹配结果：<code>{"{ route, params, remaining }"}</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>Router</code>
              </td>
              <td>
                路由器实例接口（见 <a href="#createrouter">createRouter</a>）。
              </td>
            </tr>
            <tr>
              <td>
                <code>RouterOptions</code>
              </td>
              <td>
                <code>
                  {
                    "{ mode?, history?, base?, routes?, scrollBehavior?, beforeEach?, afterEach?, hydrationData? }"
                  }
                </code>
              </td>
            </tr>
            <tr>
              <td>
                <code>RouterReadyResult</code>
              </td>
              <td>
                <code>{"RouteLocation & { status, head, notFound }"}</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>RouterHydrationData</code>
              </td>
              <td>
                <code>{"{ v, location, matched, data, status, head?, notFound? }"}</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>HistoryAdapter / HistoryLocation</code>
              </td>
              <td>
                <code>
                  {
                    "{ kind, location, push, replace, go, back, forward, getEntryScroll, setEntryScroll, dispose }"
                  }
                </code>{" "}
                / <code>{"{ path, hash, state }"}</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>RouteLoader / LoaderContext / HeadDescriptor</code>
              </td>
              <td>
                loader 签名与上下文（
                <code>{"{ params, query, location, route, router, signal }"}</code>）， 以及 head
                描述（<code>{"{ title?, meta?, links? }"}</code>）。
              </td>
            </tr>
          </tbody>
        </table>
      </section>

      <section id="example" class="api-section">
        <h2>完整示例</h2>
        <CodeBlock src="./assets/snippets/router-basic.tsx" lang="tsx" />
      </section>
    </div>
  </Layout>,
  document.getElementById("root")!,
)
