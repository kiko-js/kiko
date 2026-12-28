export { createRouter, getRouteProps } from "./router"
export { Router, Link, Outlet, Navigate } from "./components"
export {
  useRouter,
  useParams,
  useQuery,
  useLocation,
  useRoute,
  tryUseRouter,
  useNavigate,
  useIsActive,
  useMatch,
  useLoaderData,
  setActiveRouter,
  type ReactiveSnapshot,
} from "./hooks"
export {
  redirect,
  redirectReplace,
  notFound,
  buildPath,
  getQueryValue,
  pathsEqual,
  navigateFrom,
  defineRoutes,
} from "./utils"
export {
  renderHead,
  serializeRouterData,
  renderRouterDataScript,
  renderRouterDataScriptFromData,
} from "./head"
export { createAuthGuard, combineGuards } from "./guards"
export { createPathHistory, createHashHistory, createMemoryHistory } from "./history"
export type {
  KeepAlive,
  KeepAliveOptions,
  RouteParams,
  RouteQuery,
  RouteMode,
  RouteLocation,
  NavigateOptions,
  RouteRecord,
  RouteComponentProps,
  RouteGuardResult,
  RedirectDescriptor,
  RouteGuard,
  RouteMatch,
  Router as RouterInstance,
  RouterOptions,
  PathParams,
  ParamsOf,
  RoutePaths,
  ResolveNavPath,
  NavPath,
  RouterPaths,
  RouteMeta,
  HeadDescriptor,
  HeadContext,
  RouteLoader,
  LoaderContext,
  NotFoundDescriptor,
  RouterHydrationData,
  RouterReadyResult,
} from "./types"
export type { Matcher } from "./matcher"
export type { HistoryAdapter, HistoryLocation } from "./types"
