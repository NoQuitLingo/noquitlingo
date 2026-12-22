import type {
  ActivityResourceRef,
  ActivityContributionV1,
} from "@noquitlingo/shared/current-activity";

import routeRegistryJson from "./productActivityRoutes.json";
import { getActivityPlatform } from "./platform";

export interface ProductActivityRouteDefinition {
  id: string;
  path: string;
  domain: string;
  activity: string;
  journey: string;
  title: string;
  priority: number;
  searchParams?: string[];
  resourceParam?: string;
  resourceType?: string;
  resourceTypeParam?: string;
  detailSourceId?: string;
}

export interface ProductActivityJourney {
  definition: ProductActivityRouteDefinition;
  contribution: ActivityContributionV1;
  domain: string;
  signature: string;
}

export const PRODUCT_ACTIVITY_ROUTES = Object.freeze(
  routeRegistryJson.routes as ProductActivityRouteDefinition[],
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
  definition: ProductActivityRouteDefinition,
  params: Record<string, string>,
): ActivityResourceRef | undefined {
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

export function resolveProductActivityJourney(
  pathname: string,
  search = "",
): ProductActivityJourney | null {
  for (const definition of PRODUCT_ACTIVITY_ROUTES) {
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
      contribution: {
        id: "web:product-journey",
        platform: getActivityPlatform(),
        domain: definition.domain,
        activity: definition.activity,
        title: definition.title,
        priority: definition.priority,
        updatedAt: new Date().toISOString(),
        resource,
        state: {
          type: "generic",
          kind: "journey",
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
