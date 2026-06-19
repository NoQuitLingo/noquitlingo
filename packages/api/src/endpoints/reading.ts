/**
 * Reading API Endpoints
 *
 * All reading-related API calls in one place.
 * Used by both Web and Mobile apps.
 */

import { apiGet } from "../auth";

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
  async getArticleDetail(id: string, options?: { includeSentences?: boolean }) {
    console.log("[readingApi.getArticleDetail] Requesting source_id:", id);
    try {
      const params = new URLSearchParams({ source_id: id });
      if (options?.includeSentences === false) {
        params.set("include_sentences", "false");
      }
      const data = await apiGet(`/api/content/bundle?${params.toString()}`);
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
