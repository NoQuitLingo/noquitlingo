import type { ActivityContributionV1 } from "@lumoralingo/shared/current-activity";
import { getActivityPlatform } from "./platform";

const SENSITIVE_QUERY_KEY_PATTERN =
  /authorization|access[_-]?token|refresh[_-]?token|token|cookie|password|secret/i;

function getRouteKind(pathname: string): string {
  if (pathname.startsWith("/reading")) return "reading";
  if (pathname.startsWith("/player")) return "media";
  if (pathname.startsWith("/podcast")) return "podcast";
  if (pathname.startsWith("/audiobook")) return "audiobook";
  if (pathname.startsWith("/nav")) return "library";
  if (pathname.startsWith("/review")) return "review";
  if (pathname.startsWith("/comic")) return "comic";
  if (pathname.startsWith("/pdf")) return "pdf";
  if (pathname.startsWith("/voice")) return "voice";
  return "unknown";
}

function getRouteName(pathname: string): string {
  const kind = getRouteKind(pathname);
  const names: Record<string, string> = {
    library: "Dashboard",
    reading: "Reading",
    media: "Player",
    podcast: "Podcast",
    audiobook: "Audiobook",
    review: "Review",
    comic: "Comics",
    pdf: "PDF",
    voice: "Voice",
  };
  return names[kind] || "Route";
}

function buildSafeSearch(search: string): Record<string, string> | undefined {
  const output: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(search).entries()) {
    if (SENSITIVE_QUERY_KEY_PATTERN.test(key)) continue;
    output[key] = value.length > 200 ? `${value.slice(0, 199)}…` : value;
  }
  return Object.keys(output).length > 0 ? output : undefined;
}

export function buildRouteActivityContribution(input: {
  pathname: string;
  search?: string;
  updatedAt?: string;
}): ActivityContributionV1 {
  const pathname = input.pathname || "/";
  const routeKind = getRouteKind(pathname);
  return {
    id: "web:route",
    platform: getActivityPlatform(),
    domain: "navigation",
    activity: "routing",
    title: getRouteName(pathname),
    priority: 0,
    updatedAt: input.updatedAt || new Date().toISOString(),
    state: {
      type: "route",
      pathname,
      search:
        pathname.startsWith("/auth/") ||
        pathname === "/login" ||
        pathname === "/register"
          ? undefined
          : buildSafeSearch(input.search || ""),
      routeKind,
      routeName: getRouteName(pathname),
    },
  };
}
