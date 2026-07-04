import {
  getEpubCatalog,
  getEpubUnitsWithStatus,
  getPlainTextCatalog,
  getPlainTextUnitsWithStatus,
  getReadingBundle as getRemoteReadingBundle,
  importPlainTextContent,
} from "../api/reading";
import type { ContentAnchor } from "@lumoralingo/api";

import { contentProgressAdapter } from "./contentProgressAdapter";
import {
  pickFileFromDesktopDialog,
  type DesktopSettingsSnapshot,
} from "./desktopBridge";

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

function parsePlainTextItemId(reference: string): string {
  const trimmed = reference.trim();
  if (trimmed.startsWith("plain_text:")) {
    const parts = trimmed.split(":");
    return parts[1] || trimmed;
  }
  return trimmed;
}

function isPlainTextReference(reference: string): boolean {
  const trimmed = reference.trim();
  return trimmed.startsWith("plain_text:") || trimmed.startsWith("plain-text-");
}

function titleFromFileName(fileName: string): string {
  const normalized = fileName.trim();
  if (!normalized) {
    return "Untitled Text";
  }
  const withoutExt = normalized.replace(/\.[^.]+$/, "");
  return withoutExt || normalized;
}

export async function getReadingCatalog(
  settings?: DesktopSettingsSnapshot | null,
) {
  ignoreDesktopSettings(settings);
  const [epubCatalog, plainTextCatalog] = await Promise.all([
    getEpubCatalog(),
    getPlainTextCatalog(),
  ]);
  return {
    ...epubCatalog,
    items: [
      ...((epubCatalog.items || []) as Array<Record<string, unknown>>).map(
        (item) => ({ ...item, source_type: item.source_type || "epub" }),
      ),
      ...((plainTextCatalog.items || []) as Array<Record<string, unknown>>).map(
        (item) => ({
          ...item,
          source_type: "plain_text",
          source_format: item.source_format || "plain_text",
        }),
      ),
    ],
  };
}

export async function getReadingUnitsWithStatus(
  itemId: string,
  options?: ReadingUnitsOptions,
  settings?: DesktopSettingsSnapshot | null,
) {
  ignoreDesktopSettings(settings);
  if (isPlainTextReference(itemId)) {
    return getPlainTextUnitsWithStatus(parsePlainTextItemId(itemId), options);
  }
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

export async function pickAndImportDesktopLocalTextContent() {
  const file = await pickFileFromDesktopDialog({
    title: "Import Text",
    filters: [
      { name: "Text Files", extensions: ["txt", "md", "markdown"] },
      { name: "All Files", extensions: ["*"] },
    ],
  });
  if (!file) {
    return null;
  }

  const text = await file.text();
  return importPlainTextContent({
    title: titleFromFileName(file.name),
    text,
    fileName: file.name,
    mimeType: file.type || "text/plain",
  });
}
