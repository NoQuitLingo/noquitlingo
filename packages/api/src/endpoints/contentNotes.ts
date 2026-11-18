import { apiGet, apiPost } from "../auth";
import type { components } from "../schema";
export type ContentNote = components["schemas"]["ContentNoteResponse"];
export type ContentNoteCreate =
  components["schemas"]["ContentNoteCreateRequest"];
export type ContentNoteUpdate =
  components["schemas"]["ContentNoteUpdateRequest"];
export type ContentNoteList = components["schemas"]["ContentNoteListResponse"];
export type ContentNoteTombstone =
  components["schemas"]["ContentNoteDeleteResponse"];
export type LocalNoteCommand =
  | { action: "create"; value: ContentNoteCreate }
  | { action: "update"; note_id: string; value: ContentNoteUpdate }
  | { action: "delete"; note_id: string; expected_version: number };
export interface LocalNoteReceipt {
  operation_id: string;
  note: ContentNote | null;
  tombstone: ContentNoteTombstone | null;
}
export interface ContentNoteSyncPage {
  items: Array<{
    id: string;
    source_type: "epub" | "plain_text";
    source_id: string;
    version: number;
    note: ContentNote | null;
    deleted_at: string | null;
  }>;
  next_id: string | null;
}
export const contentNotesApi = {
  sync(afterId?: string, options?: RequestInit): Promise<ContentNoteSyncPage> {
    return apiGet(
      `/api/content/notes/sync?limit=100${afterId ? `&after_id=${encodeURIComponent(afterId)}` : ""}`,
      options,
    );
  },
  list(
    sourceType: "epub" | "plain_text",
    sourceId: string,
    offset = 0,
    options?: RequestInit,
  ): Promise<ContentNoteList> {
    const parameters = new URLSearchParams({
      source_type: sourceType,
      source_id: sourceId,
      scope: "unit",
      limit: "100",
      offset: String(offset),
    });
    return apiGet(`/api/content/notes?${parameters}`, options);
  },
  get(id: string, options?: RequestInit): Promise<ContentNote> {
    return apiGet(`/api/content/notes/${encodeURIComponent(id)}`, options);
  },
  replay(
    operationId: string,
    command: LocalNoteCommand,
    options?: RequestInit,
  ): Promise<LocalNoteReceipt> {
    return apiPost(
      "/api/content/notes/local-command",
      { operation_id: operationId, command },
      options,
    );
  },
};
