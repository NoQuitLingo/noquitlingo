import {
  getEpubCatalog,
  getEpubUnitsWithStatus,
  getReadingBundle as getRemoteReadingBundle,
} from "../api/reading";
import type { ContentAnchor } from "@lumoralingo/api";

import { contentProgressAdapter } from "./contentProgressAdapter";
import type { DesktopSettingsSnapshot } from "./desktopBridge";

type ReadingBundleOptions = {
  includeSentences?: boolean;
};

type ReadingUnitsOptions = {
  limit?: number;
  offset?: number;
};

function ignoreDesktopSettings(settings?: DesktopSettingsSnapshot | null): void {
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
  settings,
}: {
  sourceId: string;
  sourceType?: string;
  anchorKind: ContentAnchor["kind"];
  total: number;
  settings?: DesktopSettingsSnapshot | null;
}) {
  return contentProgressAdapter.putProgress(
    {
      source_type: sourceType,
      source_id: sourceId,
      anchor: {
        kind: anchorKind,
        index: Math.max(0, Math.floor(total) - 1),
      },
    },
    settings,
  );
}
