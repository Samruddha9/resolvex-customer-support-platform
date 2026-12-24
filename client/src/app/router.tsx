import type { ComponentType } from "react";
import { usePathname, type RouteParams } from "./navigation";

export type LayoutKind = "auth" | "dashboard" | "portal" | "bare";

export interface ScreenProps {
  params: RouteParams;
}

export interface RouteDef {
  path: string;
  layout: LayoutKind;
  component: ComponentType<ScreenProps>;
  /** "protected" requires an authenticated session; "guest" redirects authed users away. */
  guard?: "protected" | "guest";
}

export function matchPath(pattern: string, pathname: string): RouteParams | null {
  const patternParts = pattern.split("/").filter(Boolean);
  const pathParts = pathname.split("/").filter(Boolean);

  if (patternParts.length !== pathParts.length) return null;

  const params: RouteParams = {};
  for (let i = 0; i < patternParts.length; i++) {
    const p = patternParts[i];
    const actual = pathParts[i];
    if (p.startsWith(":")) {
      params[p.slice(1)] = decodeURIComponent(actual);
    } else if (p !== actual) {
      return null;
    }
  }
  return params;
}

export function matchRoute(pathname: string, routes: RouteDef[]): { route: RouteDef; params: RouteParams } | null {
  for (const route of routes) {
    const params = matchPath(route.path, pathname);
    if (params) return { route, params };
  }
  return null;
}

export function useCurrentRoute(routes: RouteDef[]) {
  const pathname = usePathname();
  return matchRoute(pathname, routes);
}
