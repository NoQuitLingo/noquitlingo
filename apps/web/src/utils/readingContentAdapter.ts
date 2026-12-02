import {
  getEpubCatalog,
  getEpubUnitsWithStatus,
  getReadingBundle as getRemoteReadingBundle,
} from "../api/reading";
import {
  authService,
  contentProgressApi,
  type ContentAnchor,
} from "@lumoralingo/api";

import { contentProgressAdapter } from "./contentProgressAdapter";
import type { DesktopSettingsSnapshot } from "./desktopBridge";

type ReadingBundleOptions = {
  includeSentences?: boolean;
};

type ReadingUnitsOptions = {
  limit?: number;
  offset?: number;
};

function ignoreDesktopSettings(
  settings?: DesktopSettingsSnapshot | null,
): void {
  void settings;
}

export async function getReadingCatalog(
  settings?: DesktopSettingsSnapshot | null,
) {
  ignoreDesktopSettings(settings);
  const epubCatalog = await getEpubCatalog();
  return {
    ...epubCatalog,
    items: ((epubCatalog.items || []) as Array<Record<string, unknown>>).map(
      (item) => ({ ...item, source_type: item.source_type || "epub" }),
    ),
  };
}

export async function getReadingUnitsWithStatus(
  itemId: string,
  options?: ReadingUnitsOptions,
  settings?: DesktopSettingsSnapshot | null,
) {
  ignoreDesktopSettings(settings);
  return getEpubUnitsWithStatus(itemId, options);
}

export async function getReadingBundle(
  sourceId: string,
  options: string | ReadingBundleOptions = "",
  settings?: DesktopSettingsSnapshot | null,
) {
  ignoreDesktopSettings(settings);
  return getRemoteReadingBundle(sourceId, options);
}

export async function markReadingUnitCompleted({
  sourceId,
  sourceType = "epub",
  anchorKind,
  total,
  directoryRevision,
  settings,
}: {
  sourceId: string;
  sourceType?: string;
  anchorKind: ContentAnchor["kind"];
  total: number;
  directoryRevision?: string | null;
  settings?: DesktopSettingsSnapshot | null;
}) {
  const anchor: ContentAnchor = {
    kind: anchorKind,
    index: Math.max(0, Math.floor(total) - 1),
  };
  if (sourceType !== "epub" || !directoryRevision) {
    return contentProgressAdapter.putProgress(
      { source_type: sourceType, source_id: sourceId, anchor },
      settings,
    );
  }

  // A replacement chapter can reuse the same source ID and final ordinal.
  const isCurrent = authService.captureRuntimeGuard();
  const request = {
    source_type: sourceType,
    source_id: sourceId,
    anchor,
  } as const;
  const resolved = await contentProgressApi.resolveReadingProgress(request);
  if (
    !isCurrent() ||
    resolved.source_id !== sourceId ||
    resolved.document_revision !== directoryRevision ||
    resolved.total !== total ||
    resolved.anchor.kind !== anchor.kind ||
    resolved.anchor.index !== anchor.index
  ) {
    throw new Error("Reading chapter changed before it could be marked read");
  }
  return contentProgressApi.replayReadingProgress({
    ...request,
    document_revision: directoryRevision,
    content_version: resolved.content_version,
    progress_version: resolved.progress_version,
  });
}
