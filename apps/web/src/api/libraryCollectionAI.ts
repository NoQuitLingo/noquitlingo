import type { components } from "@lumoralingo/api";

import { apiPost } from "./auth";

export type LibraryCollectionAIApplyRequest =
  components["schemas"]["LibraryCollectionAIApplyRequest"];
export type LibraryCollectionAIApplyResponse =
  components["schemas"]["LibraryCollectionAIApplyResponse"];
export type LibraryCollectionAIBook =
  components["schemas"]["LibraryCollectionAIBook"];
export type LibraryCollectionAICandidate =
  components["schemas"]["LibraryCollectionAICandidate"];
export type LibraryCollectionAIPendingApplyRequest =
  components["schemas"]["LibraryCollectionAIPendingApplyRequest"];
export type LibraryCollectionAIPendingPreviewRequest =
  components["schemas"]["LibraryCollectionAIPendingPreviewRequest"];
export type LibraryCollectionAIPendingPreviewResponse =
  components["schemas"]["LibraryCollectionAIPendingPreviewResponse"];
export type LibraryCollectionAIPreviewQuality =
  components["schemas"]["LibraryCollectionAIPreviewQuality"];
export type LibraryCollectionAIPreviewRequest =
  components["schemas"]["LibraryCollectionAIPreviewRequest"];
export type LibraryCollectionAIPreviewResponse =
  components["schemas"]["LibraryCollectionAIPreviewResponse"];

const requestOptions = (signal?: AbortSignal): RequestInit | undefined =>
  signal ? { signal } : undefined;

export const libraryCollectionAI = {
  async preview(
    payload: LibraryCollectionAIPreviewRequest,
    signal?: AbortSignal,
  ): Promise<LibraryCollectionAIPreviewResponse> {
    return apiPost(
      "/api/content/library-collections/ai/preview",
      payload,
      requestOptions(signal),
    ) as Promise<LibraryCollectionAIPreviewResponse>;
  },

  async apply(
    payload: LibraryCollectionAIApplyRequest,
    signal?: AbortSignal,
  ): Promise<LibraryCollectionAIApplyResponse> {
    return apiPost(
      "/api/content/library-collections/ai/apply",
      payload,
      requestOptions(signal),
    ) as Promise<LibraryCollectionAIApplyResponse>;
  },

  async previewPending(
    payload: LibraryCollectionAIPendingPreviewRequest,
    signal?: AbortSignal,
  ): Promise<LibraryCollectionAIPendingPreviewResponse> {
    return apiPost(
      "/api/content/library-collections/ai/pending/preview",
      payload,
      requestOptions(signal),
    ) as Promise<LibraryCollectionAIPendingPreviewResponse>;
  },

  async applyPending(
    payload: LibraryCollectionAIPendingApplyRequest,
    signal?: AbortSignal,
  ): Promise<LibraryCollectionAIApplyResponse> {
    return apiPost(
      "/api/content/library-collections/ai/pending/apply",
      payload,
      requestOptions(signal),
    ) as Promise<LibraryCollectionAIApplyResponse>;
  },
};
