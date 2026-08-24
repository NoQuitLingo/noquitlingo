import type {
  ContinueItemContext,
  LearningContextSurface,
  SourcePreviewContext,
} from "@lumoralingo/shared";
import { getLearningContextPlatform } from "./platform";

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

export interface BuildNavLearningContextSurfaceInput {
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

function clampProgress(progress: unknown): number | undefined {
  if (typeof progress !== "number" || !Number.isFinite(progress)) {
    return undefined;
  }
  return Math.max(0, Math.min(100, progress));
}

function toContinueItem(item: NavContinueInput): ContinueItemContext {
  return {
    id: String(item.id),
    title: item.title,
    resourceType: item.type,
    progress: clampProgress(item.progress),
    lastPositionLabel: item.subtitle,
  };
}

function toSourcePreview(item: NavSourceInput): SourcePreviewContext {
  return {
    id: String(item.id),
    title: item.title,
    type: item.sourceType || item.type,
    shortDescription: item.summary,
    progressLabel: item.stat,
  };
}

export function buildNavLearningContextSurface(
  input: BuildNavLearningContextSurfaceInput,
): LearningContextSurface {
  const activeCollection = input.activeCollection || undefined;
  const activeSource = input.activeSource || undefined;
  const collections = input.collections || [];
  const totalSources = collections.reduce(
    (sum, collection) => sum + Math.max(0, Number(collection.count || 0)),
    0,
  );
  const sourcePreviews = (input.sourcePreviews || []).slice(0, 8);
  const continueItems = (input.continueItems || []).slice(0, 5);

  return {
    id: "web:nav-dashboard",
    platform: getLearningContextPlatform(),
    kind: "nav",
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
    focus: {
      type: "nav",
      view: input.view,
      activeCollection: activeCollection
        ? {
            id: activeCollection.id,
            title: activeCollection.title,
          }
        : undefined,
      activeSource: activeSource
        ? {
            id: activeSource.id,
            title: activeSource.title,
            type: activeSource.sourceType || activeSource.type,
          }
        : undefined,
      collectionCounts: {
        total: totalSources,
        active: activeCollection?.count,
      },
      continueItems: continueItems.map(toContinueItem),
      sourcePreviews: sourcePreviews.map(toSourcePreview),
      loading: input.loading,
      error: input.error || undefined,
    },
  };
}
