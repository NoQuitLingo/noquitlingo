import { apiGet, apiPost } from "../auth";
import type { components } from "../schema";

export type ReadingPreviewDiagnosticUpload =
  components["schemas"]["ReadingPreviewDiagnosticUpload"];
export type ReadingPreviewDiagnosticSummary =
  components["schemas"]["ReadingPreviewDiagnosticSummary"];
export type ReadingPreviewDiagnosticStored =
  components["schemas"]["ReadingPreviewDiagnosticStored"];
export type ReadingPreviewDiagnosticList =
  components["schemas"]["ReadingPreviewDiagnosticList"];

const BASE_PATH = "/api/diagnostics/reading-preview";

export const readingPreviewDiagnosticsApi = {
  upload(snapshot: ReadingPreviewDiagnosticUpload) {
    return apiPost(
      `${BASE_PATH}/sessions`,
      snapshot,
    ) as Promise<ReadingPreviewDiagnosticSummary>;
  },

  list(options: { userId?: number; allUsers?: boolean; limit?: number } = {}) {
    const params = new URLSearchParams();
    if (options.userId !== undefined) {
      params.set("user_id", String(options.userId));
    }
    if (options.allUsers) params.set("all_users", "true");
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    const query = params.toString();
    return apiGet(
      `${BASE_PATH}/sessions${query ? `?${query}` : ""}`,
    ) as Promise<ReadingPreviewDiagnosticList>;
  },

  get(sessionId: string) {
    return apiGet(
      `${BASE_PATH}/sessions/${encodeURIComponent(sessionId)}`,
    ) as Promise<ReadingPreviewDiagnosticStored>;
  },
};
