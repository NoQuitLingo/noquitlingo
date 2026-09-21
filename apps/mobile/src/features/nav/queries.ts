import {
  apiGet,
  authFetch,
  sourcesApi,
  type SourceSummaryResponse,
} from "@lumoralingo/api";
import { useClientReadQuery } from "@lumoralingo/shared";
import {
  navigationContinueResource,
  navigationSummaryResource,
} from "@lumoralingo/shared/client-cache";
import { useI18n } from "@lumoralingo/i18n/react";

import { getMobileClientCache } from "../../lib/mobileClientCache";

type ContinueApiItem = {
  id: string;
  source_type: "epub" | "podcast" | "audiobook" | "comic" | "pdf";
  content_id: string;
  source_id?: string;
  mode:
    | "reading"
    | "sentence_study"
    | "podcast_normal"
    | "podcast_intensive"
    | "audiobook_casual"
    | "audiobook_timeline"
    | "visual_reading";
  title: string;
  subtitle?: string;
  chapter_title?: string | null;
  cover_image_url?: string | null;
  progress_percent?: number | null;
  native_progress_label?: string | null;
  updated_at?: string | null;
  path: string;
  source_collection_id?: "reading" | "podcast" | "audiobook" | "visual-reading";
  source_card_id?: string;
};

type ContinueResponse = {
  items?: ContinueApiItem[];
};

export type MobileNavSourceSummary = SourceSummaryResponse;

export const mobileNavQueryKeys = {
  base: (cacheScopeKey: string) => ["mobile-nav", cacheScopeKey] as const,
  continue: (cacheScopeKey: string) =>
    [...mobileNavQueryKeys.base(cacheScopeKey), "continue"] as const,
  sourceSummary: (cacheScopeKey: string) =>
    [...mobileNavQueryKeys.base(cacheScopeKey), "source-summary"] as const,
};

const PENDING_NAV_SCOPE_KEY = "pending-scope";

export async function fetchMobileNavContinueRecords(): Promise<
  ContinueApiItem[]
> {
  const response = (await apiGet(
    "/api/content/continue?limit=20",
  )) as ContinueResponse;
  return Array.isArray(response?.items) ? response.items : [];
}

export async function fetchMobileNavSourceSummary(): Promise<MobileNavSourceSummary> {
  return sourcesApi.getSourceSummary({ previewLimit: 12 });
}

export function useMobileNavContinueQuery(cacheScopeKey: string | null) {
  const effectiveScopeKey = cacheScopeKey ?? PENDING_NAV_SCOPE_KEY;
  const { locale } = useI18n();
  const query = useClientReadQuery({
    cache: getMobileClientCache(),
    resource: navigationContinueResource(authFetch, { locale }),
    queryKey: mobileNavQueryKeys.continue(effectiveScopeKey),
    enabled: Boolean(cacheScopeKey),
  });
  return { ...query, data: query.data?.items };
}

export function useMobileNavSourceSummaryQuery(cacheScopeKey: string | null) {
  const effectiveScopeKey = cacheScopeKey ?? PENDING_NAV_SCOPE_KEY;
  const { locale } = useI18n();
  return useClientReadQuery({
    cache: getMobileClientCache(),
    resource: navigationSummaryResource(authFetch, {
      previewLimit: 12,
      locale,
    }),
    queryKey: mobileNavQueryKeys.sourceSummary(effectiveScopeKey),
    enabled: Boolean(cacheScopeKey),
  });
}
