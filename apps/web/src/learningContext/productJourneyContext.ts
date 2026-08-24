import type {
  LearningContextResourceRef,
  LearningContextSurface,
} from "@lumoralingo/shared";

import catalogJson from "./contextCoverageCatalog.json";
import { getLearningContextPlatform } from "./platform";

export interface ProductContextRouteDefinition {
  id: string;
  path: string;
  domain: string;
  surfaceKind: string;
  journey: string;
  title: string;
  priority: number;
  searchParams?: string[];
  resourceParam?: string;
  resourceType?: string;
  resourceTypeParam?: string;
  currentContext: string[];
  requiredFields?: string[];
  events: string[];
  detailSourceId?: string;
  verification?: "structural" | "behavior";
  testEvidence?: string[];
}

export interface ProductJourneyContext {
  definition: ProductContextRouteDefinition;
  surface: LearningContextSurface;
  domain: string;
  signature: string;
}

export const PRODUCT_CONTEXT_ROUTES = Object.freeze(
  catalogJson.routes as ProductContextRouteDefinition[],
);

const MAX_ROUTE_VALUE_LENGTH = 256;

function normalizeRouteValue(value: string): string {
  return value.trim().slice(0, MAX_ROUTE_VALUE_LENGTH);
}

function safeDecodePathPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function splitPath(pathname: string): string[] {
  return pathname
    .split("/")
    .filter(Boolean)
    .map((part) => normalizeRouteValue(safeDecodePathPart(part)));
}

function matchRoute(
  template: string,
  pathname: string,
): Record<string, string> | null {
  const templateParts = splitPath(template);
  const pathParts = splitPath(pathname);
  if (templateParts.length !== pathParts.length) return null;

  const params: Record<string, string> = {};
  for (let index = 0; index < templateParts.length; index += 1) {
    const expected = templateParts[index];
    const actual = pathParts[index];
    if (expected.startsWith(":")) {
      params[expected.slice(1)] = actual;
    } else if (expected !== actual) {
      return null;
    }
  }
  return params;
}

function selectSearch(
  rawSearch: string,
  allowedKeys: readonly string[] | undefined,
): Record<string, string> | undefined {
  if (!allowedKeys?.length) return undefined;
  const params = new URLSearchParams(rawSearch);
  const selected: Record<string, string> = {};
  for (const key of allowedKeys) {
    const value = normalizeRouteValue(params.get(key) || "");
    if (value) selected[key] = value;
  }
  return Object.keys(selected).length ? selected : undefined;
}

function buildResource(
  definition: ProductContextRouteDefinition,
  params: Record<string, string>,
): LearningContextResourceRef | undefined {
  const id = definition.resourceParam
    ? params[definition.resourceParam]
    : undefined;
  if (!id) return undefined;
  const rawType = definition.resourceTypeParam
    ? params[definition.resourceTypeParam]
    : definition.resourceType;
  const resourceType = definition.resourceTypeParam
    ? rawType === "podcast"
      ? "podcast_episode"
      : rawType === "audiobook"
        ? "audiobook_chapter"
        : rawType === "video"
          ? "video"
          : definition.domain
    : rawType || definition.domain;
  return {
    type: resourceType,
    id: normalizeRouteValue(id),
  };
}

export function resolveProductJourneyContext(
  pathname: string,
  search = "",
): ProductJourneyContext | null {
  for (const definition of PRODUCT_CONTEXT_ROUTES) {
    const params = matchRoute(definition.path, pathname);
    if (!params) continue;

    const selectedSearch = selectSearch(search, definition.searchParams);
    const resource = buildResource(definition, params);
    const data = {
      journey: definition.journey,
      routeId: definition.id,
      params: Object.keys(params).length ? params : undefined,
      search: selectedSearch,
    };
    const signature = JSON.stringify(data);
    return {
      definition,
      domain: definition.domain,
      signature,
      surface: {
        id: "web:product-journey",
        platform: getLearningContextPlatform(),
        kind: definition.surfaceKind,
        title: definition.title,
        priority: definition.priority,
        updatedAt: new Date().toISOString(),
        resource,
        focus: {
          type: "journey",
          data,
        },
        metadata: {
          contextCoverage: {
            level: "journey",
            expectedDetailSourceId: definition.detailSourceId,
          },
        },
      },
    };
  }
  return null;
}
