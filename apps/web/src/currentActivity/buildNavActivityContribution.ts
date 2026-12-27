import type {
  ActivityContributionV1,
  ContinueItemActivityState,
  SourcePreviewActivityState,
} from "@noquitlingo/shared/current-activity";
import { getActivityPlatform } from "./platform";

interface NavCollectionInput {
  id: string;
  title?: string;
  count?: number;
}
interface NavSourceInput {
  id: string;
  title?: string;
  sourceType?: string;
  type?: string;
  summary?: string;
  stat?: string;
}
interface NavContinueInput {
  id: string;
  title?: string;
  type?: string;
  progress?: number;
  subtitle?: string;
}
export interface BuildNavActivityContributionInput {
  view: "home" | "collection" | "source" | "search" | string;
  activeCollection?: NavCollectionInput | null;
  activeSource?: NavSourceInput | null;
  collections?: NavCollectionInput[];
  continueItems?: NavContinueInput[];
  sourcePreviews?: NavSourceInput[];
  loading?: boolean;
  error?: string | null;
  updatedAt?: string;
}
function clampProgress(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(100, value))
    : undefined;
}
function toContinueItem(item: NavContinueInput): ContinueItemActivityState {
  return {
    id: String(item.id),
    title: item.title,
    resourceType: item.type,
    progress: clampProgress(item.progress),
    lastPositionLabel: item.subtitle,
  };
}
function toSourcePreview(item: NavSourceInput): SourcePreviewActivityState {
  return {
    id: String(item.id),
    title: item.title,
    type: item.sourceType || item.type,
    shortDescription: item.summary,
    progressLabel: item.stat,
  };
}
export function buildNavActivityContribution(
  input: BuildNavActivityContributionInput,
): ActivityContributionV1 {
  const activeCollection = input.activeCollection || undefined;
  const activeSource = input.activeSource || undefined;
  return {
    id: "web:nav-dashboard",
    platform: getActivityPlatform(),
    domain: "library",
    activity: "browsing",
    title: activeSource?.title || activeCollection?.title || "Home",
    priority: 20,
    updatedAt: input.updatedAt || new Date().toISOString(),
    resource: activeSource
      ? {
          type: "source",
          id: activeSource.id,
          title: activeSource.title,
          collectionId: activeCollection?.id,
          collectionTitle: activeCollection?.title,
        }
      : activeCollection
        ? {
            type: "collection",
            id: activeCollection.id,
            title: activeCollection.title,
          }
        : undefined,
    state: {
      type: "navigation",
      view: input.view,
      activeCollection: activeCollection
        ? { id: activeCollection.id, title: activeCollection.title }
        : undefined,
      activeSource: activeSource
        ? {
            id: activeSource.id,
            title: activeSource.title,
            type: activeSource.sourceType || activeSource.type,
          }
        : undefined,
      collectionCounts: {
        total: (input.collections || []).reduce(
          (sum, item) => sum + Math.max(0, Number(item.count || 0)),
          0,
        ),
        active: activeCollection?.count,
      },
      continueItems: (input.continueItems || [])
        .slice(0, 5)
        .map(toContinueItem),
      sourcePreviews: (input.sourcePreviews || [])
        .slice(0, 8)
        .map(toSourcePreview),
      loading: input.loading,
      error: input.error ? true : undefined,
    },
  };
}
