/**
 * Reading API Endpoints
 *
 * All reading-related API calls in one place.
 * Used by both Web and Mobile apps.
 */

import { apiGet } from "../auth";
import type { components } from "../schema";

export type ContentBundleResponse =
  components["schemas"]["ContentBundleResponse"];

export interface ReadingUnitsOptions {
  limit?: number;
  offset?: number;
  mode?: string;
}
type UnitsReader = (
  itemId: string,
  options: ReadingUnitsOptions,
  load: () => Promise<any>,
) => Promise<any>;
let localUnitsReader: UnitsReader | undefined;
export function bindReadingUnitsReader(reader: UnitsReader) {
  localUnitsReader = reader;
  return () => {
    if (localUnitsReader === reader) localUnitsReader = undefined;
  };
}

/**
 * Reading API client
 */
export const readingApi = {
  /**
   * Get list of articles with reading status
   */
  async getArticlesWithStatus(
    filename?: string,
    options?: ReadingUnitsOptions,
  ) {
    const itemId = filename || "";
    const params = new URLSearchParams({
      item_id: itemId,
      include_status: "true",
      mode: options?.mode ?? "reading",
    });
    if (typeof options?.limit === "number") {
      params.set("limit", String(options.limit));
    }
    if (typeof options?.offset === "number") {
      params.set("offset", String(options.offset));
    }
    const load = () => apiGet(`/api/content/units/epub?${params.toString()}`);
    return localUnitsReader
      ? localUnitsReader(itemId, options ?? {}, load)
      : load();
  },

  /**
   * Get single article detail
   */
  async getArticleDetail(
    id: string,
    options?: {
      includeSentences?: boolean;
      includeCollocationBootstrap?: boolean;
      collocationAnchorIndex?: number;
    },
  ) {
    const params = new URLSearchParams({ source_id: id });
    if (options?.includeSentences === false) {
      params.set("include_sentences", "false");
    }
    if (options?.includeCollocationBootstrap === true) {
      params.set("include_collocation_bootstrap", "true");
      if (
        typeof options.collocationAnchorIndex === "number" &&
        Number.isFinite(options.collocationAnchorIndex)
      ) {
        params.set(
          "collocation_anchor_index",
          String(Math.max(0, Math.floor(options.collocationAnchorIndex))),
        );
      }
    }
    return (await apiGet(
      `/api/content/bundle?${params.toString()}`,
    )) as ContentBundleResponse;
  },

  /**
   * Get reading statistics
   */
  async getStats() {
    return apiGet("/api/reading/stats");
  },
};
