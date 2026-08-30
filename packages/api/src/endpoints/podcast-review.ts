import { apiDelete, apiGet, apiPost, apiPut, apiPutForm } from "../auth";
import type { components } from "../schema";

export type PodcastReviewEvidenceInput =
  components["schemas"]["PodcastReviewEvidenceInput"];
export type PodcastReviewEvidenceResponse =
  components["schemas"]["PodcastReviewEvidenceResponse"];
export type PodcastClipPlanRequest =
  components["schemas"]["PodcastClipPlanRequest"];
export type PodcastClipPlanResponse =
  components["schemas"]["PodcastClipPlanResponse"];
export type PodcastClipPlanConfirmResponse =
  components["schemas"]["PodcastClipPlanConfirmResponse"];
export type PodcastReviewAssetUploadResponse =
  components["schemas"]["PodcastReviewAssetUploadResponse"];
export type PodcastReviewInventoryResponse =
  components["schemas"]["PodcastReviewInventoryResponse"];
export type PodcastReviewSessionResponse =
  components["schemas"]["PodcastReviewSessionResponse"];
export type PodcastReviewAnswerResponse =
  components["schemas"]["PodcastReviewAnswerResponse"];
export type PodcastReviewClipResponse =
  components["schemas"]["PodcastReviewClipResponse"];

const encoded = (value: string | number) => encodeURIComponent(String(value));

export const podcastReviewApi = {
  getEvidence(
    episodeId: string | number,
    sessionKey: string,
  ): Promise<PodcastReviewEvidenceResponse[]> {
    return apiGet(
      `/api/podcast-review/episodes/${encoded(episodeId)}/evidence?session_key=${encoded(sessionKey)}`,
    );
  },

  putEvidence(
    episodeId: string | number,
    payload: PodcastReviewEvidenceInput,
  ): Promise<PodcastReviewEvidenceResponse> {
    return apiPut(
      `/api/podcast-review/episodes/${encoded(episodeId)}/evidence`,
      payload,
    );
  },

  removeEvidence(
    episodeId: string | number,
    sessionKey: string,
    evidenceKey: string,
  ) {
    return apiDelete(
      `/api/podcast-review/episodes/${encoded(episodeId)}/evidence/${encoded(evidenceKey)}?session_key=${encoded(sessionKey)}`,
    );
  },

  createPlan(
    episodeId: string | number,
    payload: PodcastClipPlanRequest,
  ): Promise<PodcastClipPlanResponse> {
    return apiPost(
      `/api/podcast-review/episodes/${encoded(episodeId)}/plans`,
      payload,
    );
  },

  confirmPlan(
    planId: string | number,
    payload: {
      coverage: number;
      planRevision: number;
      idempotencyKey: string;
      selectedCandidateKeys: string[];
    },
  ): Promise<PodcastClipPlanConfirmResponse> {
    return apiPost(`/api/podcast-review/plans/${encoded(planId)}/confirm`, {
      coverage: payload.coverage,
      plan_revision: payload.planRevision,
      idempotency_key: payload.idempotencyKey,
      selected_candidate_keys: payload.selectedCandidateKeys,
    });
  },

  uploadClipAsset(
    clipId: string | number,
    audio: Blob,
    sourceSha256: string,
    fileName = "clip.webm",
  ): Promise<PodcastReviewAssetUploadResponse> {
    const formData = new FormData();
    formData.append("audio", audio, fileName);
    formData.append("source_sha256", sourceSha256);
    return apiPutForm(
      `/api/podcast-review/clips/${encoded(clipId)}/asset`,
      formData,
    );
  },

  getInventory(): Promise<PodcastReviewInventoryResponse> {
    return apiGet("/api/podcast-review/inventory");
  },

  startSession(
    queueKind: "new" | "due",
    limit = 20,
  ): Promise<PodcastReviewSessionResponse> {
    return apiPost("/api/podcast-review/sessions", {
      queue_kind: queueKind,
      limit,
    });
  },

  getSession(
    sessionId: string | number,
  ): Promise<PodcastReviewSessionResponse> {
    return apiGet(`/api/podcast-review/sessions/${encoded(sessionId)}`);
  },

  answer(
    sessionId: string | number,
    sessionItemId: string | number,
    payload: {
      outcome: "understood" | "still_unclear";
      assistance: Record<string, boolean>;
    },
  ): Promise<PodcastReviewAnswerResponse> {
    return apiPost(
      `/api/podcast-review/sessions/${encoded(sessionId)}/items/${encoded(sessionItemId)}/answer`,
      payload,
    );
  },
};
