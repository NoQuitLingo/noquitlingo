import {
  type ContentIndexRefreshResponse,
  type ContentIndexStatusResponse,
  type LocalSourceLibrarySource,
  type SourceDownloadItem,
  type SourceOpenResponse,
} from "@lumoralingo/api";

import { apiGet, apiPost } from "../api/auth";
import { isDesktopRuntime, type DesktopSettingsSnapshot } from "./desktopBridge";
import { pickAndImportDesktopLocalTextContent } from "./readingContentAdapter";

type GetLocalSourceLibraryOptions = {
  sourceId?: string | null;
  collectionKey?: string | null;
  itemsLimit?: number;
  itemsOffset?: number;
};

type LocalSourceLibraryResponse = {
  schema_version: string;
  sources: LocalSourceLibrarySource[];
};

type SourceDownloadListResponse = {
  schema_version: string;
  items: SourceDownloadItem[];
};

type LocalTextImportResult = {
  item: {
    id: string;
    title: string;
  };
  unit: {
    source_id: string;
    title: string;
  };
};

function ignoreDesktopSettings(settings?: DesktopSettingsSnapshot | null): void {
  void settings;
}

function getLocalSourceLibraryUrl(options?: GetLocalSourceLibraryOptions): string {
  const params = new URLSearchParams();
  if (options?.sourceId) params.set("source_id", options.sourceId);
  if (options?.collectionKey) params.set("collection_key", options.collectionKey);
  if (typeof options?.itemsLimit === "number") {
    params.set("items_limit", String(options.itemsLimit));
  }
  if (typeof options?.itemsOffset === "number") {
    params.set("items_offset", String(options.itemsOffset));
  }
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return `/api/content/local-source-library${suffix}`;
}

export const sourceLibraryAdapter = {
  canImportLocalTextContent(): boolean {
    return isDesktopRuntime();
  },

  async importLocalTextContent(): Promise<LocalTextImportResult | null> {
    if (!isDesktopRuntime()) {
      return null;
    }
    return pickAndImportDesktopLocalTextContent() as Promise<LocalTextImportResult | null>;
  },

  async getLocalSourceLibrary(
    options?: GetLocalSourceLibraryOptions,
    settings?: DesktopSettingsSnapshot | null,
  ): Promise<LocalSourceLibraryResponse> {
    ignoreDesktopSettings(settings);
    return apiGet(getLocalSourceLibraryUrl(options)) as Promise<LocalSourceLibraryResponse>;
  },

  async listDownloads(
    settings?: DesktopSettingsSnapshot | null,
  ): Promise<SourceDownloadListResponse> {
    ignoreDesktopSettings(settings);
    return apiGet("/api/downloads") as Promise<SourceDownloadListResponse>;
  },

  async getContentIndexStatus(
    options?: { scope?: string },
    settings?: DesktopSettingsSnapshot | null,
  ): Promise<ContentIndexStatusResponse> {
    ignoreDesktopSettings(settings);
    const params = new URLSearchParams();
    params.set("scope", options?.scope ?? "reading");
    return apiGet(
      `/api/content/index/status?${params.toString()}`,
    ) as Promise<ContentIndexStatusResponse>;
  },

  async refreshContentIndex(
    options?: { scope?: string; wait?: boolean },
    settings?: DesktopSettingsSnapshot | null,
  ): Promise<ContentIndexRefreshResponse> {
    ignoreDesktopSettings(settings);
    const params = new URLSearchParams();
    params.set("scope", options?.scope ?? "reading");
    params.set("wait", String(options?.wait ?? false));
    return apiPost(
      `/api/content/index/refresh?${params.toString()}`,
      {},
    ) as Promise<ContentIndexRefreshResponse>;
  },

  async openItem(
    itemDbId: number,
    mode: string,
    settings?: DesktopSettingsSnapshot | null,
  ): Promise<SourceOpenResponse> {
    ignoreDesktopSettings(settings);
    return apiPost(`/api/shelf/items/${itemDbId}/open`, {
      mode,
    }) as Promise<SourceOpenResponse>;
  },
};
