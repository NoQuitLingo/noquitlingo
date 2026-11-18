import { apiGet, apiPost } from "../auth";
import { runWithRequestDeadline } from "../requestDeadline";
import type { components } from "../schema";

export type PdfAnnotationInput =
  components["schemas"]["ContentAnnotationLocalCreate"];
export type PdfAnnotationResponse =
  components["schemas"]["ContentAnnotationResponse"];
export type PdfAnnotationCommand =
  components["schemas"]["LocalAnnotationReplayRequest"]["command"];
export type PdfAnnotationReceipt =
  components["schemas"]["LocalAnnotationReplayResponse"];
export type PdfAnnotationSyncPage =
  components["schemas"]["LocalAnnotationSyncResponse"];

export const contentAnnotationsApi = {
  sync(
    sourceId: string,
    revision: string,
    afterId?: number,
    options?: RequestInit,
  ): Promise<PdfAnnotationSyncPage> {
    const query = new URLSearchParams({
      source_id: sourceId,
      document_revision: revision,
    });
    if (afterId !== undefined) query.set("after_id", String(afterId));
    return runWithRequestDeadline(
      (signal) =>
        apiGet(`/api/content/annotations/local?${query}`, {
          ...options,
          signal,
        }),
      15_000,
      options?.signal ?? undefined,
    );
  },
  replay(
    operationId: string,
    command: PdfAnnotationCommand,
    options?: RequestInit,
  ): Promise<PdfAnnotationReceipt> {
    return runWithRequestDeadline(
      (signal) =>
        apiPost(
          "/api/content/annotations/local/replay",
          { version: 1, operation_id: operationId, command },
          { ...options, signal },
        ),
      15_000,
      options?.signal ?? undefined,
    );
  },
};
