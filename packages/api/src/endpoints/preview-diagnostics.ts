import { apiGet, apiPost } from "../auth";
import type { components } from "../schema";

export type PreviewDiagnosticUpload =
  components["schemas"]["PreviewDiagnosticUpload"];
export type PreviewDiagnosticSummary =
  components["schemas"]["PreviewDiagnosticSummary"];
export type PreviewDiagnosticStored =
  components["schemas"]["PreviewDiagnosticStored"];
export type PreviewDiagnosticList =
  components["schemas"]["PreviewDiagnosticList"];

const BASE_PATH = "/api/diagnostics/preview";

export const previewDiagnosticsApi = {
  upload(snapshot: PreviewDiagnosticUpload) {
    return apiPost(
      `${BASE_PATH}/sessions`,
      snapshot,
    ) as Promise<PreviewDiagnosticSummary>;
  },

  list(
    options: {
      userId?: number;
      allUsers?: boolean;
      module?: string;
      limit?: number;
    } = {},
  ) {
    const params = new URLSearchParams();
    if (options.userId !== undefined) {
      params.set("user_id", String(options.userId));
    }
    if (options.allUsers) params.set("all_users", "true");
    if (options.module) params.set("module", options.module);
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    const query = params.toString();
    return apiGet(
      `${BASE_PATH}/sessions${query ? `?${query}` : ""}`,
    ) as Promise<PreviewDiagnosticList>;
  },

  get(sessionId: string) {
    return apiGet(
      `${BASE_PATH}/sessions/${encodeURIComponent(sessionId)}`,
    ) as Promise<PreviewDiagnosticStored>;
  },
};
