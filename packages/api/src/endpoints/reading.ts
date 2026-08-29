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

/**
 * Reading API client
 */
export const readingApi = {
  /**
   * Get list of articles with reading status
   */
  async getArticlesWithStatus(
    filename?: string,
    options?: { limit?: number; offset?: number; mode?: string },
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
    return apiGet(`/api/content/units/epub?${params.toString()}`);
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
    console.log("[readingApi.getArticleDetail] Requesting source_id:", id);
    try {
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
      const data = (await apiGet(
        `/api/content/bundle?${params.toString()}`,
      )) as ContentBundleResponse;
      console.log(
        "[readingApi.getArticleDetail] Response preview:",
        JSON.stringify(data).substring(0, 200),
      );
      return data;
    } catch (error) {
      console.error("[readingApi.getArticleDetail] Error:", error);
      throw error;
    }
  },

  /**
   * Get reading statistics
   */
  async getStats() {
    return apiGet("/api/reading/stats");
  },
};
