import type { LearningContextSurface } from "@lumoralingo/shared";
import { getLearningContextPlatform } from "./platform";

const SENSITIVE_QUERY_KEY_PATTERN =
  /authorization|access[_-]?token|refresh[_-]?token|token|cookie|password|secret/i;

function getRouteKind(pathname: string): string {
  if (pathname.startsWith("/reading")) return "reading";
  if (pathname.startsWith("/player")) return "media";
  if (pathname.startsWith("/podcast")) return "podcast";
  if (pathname.startsWith("/audiobook")) return "audiobook";
  if (pathname.startsWith("/nav")) return "nav";
  if (pathname.startsWith("/review")) return "review";
  if (pathname.startsWith("/comic")) return "comic";
  if (pathname.startsWith("/pdf")) return "pdf";
  if (pathname.startsWith("/voice")) return "voice";
  return "unknown";
}

function getRouteName(pathname: string): string {
  const kind = getRouteKind(pathname);
  if (kind === "nav") return "Dashboard";
  if (kind === "reading") return "Reading";
  if (kind === "media") return "Player";
  if (kind === "podcast") return "Podcast";
  if (kind === "audiobook") return "Audiobook";
  if (kind === "review") return "Review";
  if (kind === "comic") return "Visual Reading";
  if (kind === "pdf") return "PDF";
  if (kind === "voice") return "Voice";
  return "Route";
}

function buildSafeSearch(search: string): Record<string, string> | undefined {
  const params = new URLSearchParams(search);
  const output: Record<string, string> = {};
  for (const [key, value] of params.entries()) {
    if (SENSITIVE_QUERY_KEY_PATTERN.test(key)) continue;
    output[key] = value.length > 200 ? `${value.slice(0, 199)}…` : value;
  }
  return Object.keys(output).length > 0 ? output : undefined;
}

export function buildRouteLearningContextSurface(input: {
  pathname: string;
  search?: string;
  updatedAt?: string;
}): LearningContextSurface {
  const pathname = input.pathname || "/";
  const routeKind = getRouteKind(pathname);
  return {
    id: "web:route",
    platform: getLearningContextPlatform(),
    kind: "route",
    title: getRouteName(pathname),
    priority: 0,
    updatedAt: input.updatedAt || new Date().toISOString(),
    focus: {
      type: "route",
      pathname,
      search: buildSafeSearch(input.search || ""),
      routeKind,
      routeName: getRouteName(pathname),
    },
  };
}
