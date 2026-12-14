import {
  apiDelete,
  apiGet,
  apiPost,
  apiPut,
  apiPutForm,
  type ApiRequestInit,
} from "../auth";
import type { components } from "../schema";
import {
  getLocalPodcastClipAccess,
  type PodcastClipSaved,
} from "./podcast-clip-local";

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
export type PodcastReviewSessionResponse = Omit<
  components["schemas"]["PodcastReviewSessionResponse"],
  "id" | "scope_key"
> & { id: string | number; scope_key?: string };
export type PodcastReviewAnswerResponse =
  components["schemas"]["PodcastReviewAnswerResponse"];
export type PodcastReviewClipResponse =
  components["schemas"]["PodcastReviewClipResponse"];
export type PodcastRecentClipRequest =
  components["schemas"]["PodcastRecentClipRequest"];

const encoded = (value: string | number) => encodeURIComponent(String(value));

export const podcastReviewApi = {
  createRecentClip(
    episodeId: number,
    payload: PodcastRecentClipRequest,
    options?: { signal?: AbortSignal },
  ): Promise<PodcastReviewClipResponse> {
    return apiPost(
      `/api/podcast-review/episodes/${encoded(episodeId)}/recent-clips`,
      payload,
      { ...options, mutationNotification: "none" },
    );
  },
  getEvidence(
    episodeId: string | number,
    sessionKey: string,
    learningLanguage: PodcastReviewEvidenceInput["learning_language"],
  ): Promise<PodcastReviewEvidenceResponse[]> {
    return apiGet(
      `/api/podcast-review/episodes/${encoded(episodeId)}/evidence?session_key=${encoded(sessionKey)}&learning_language=${encoded(learningLanguage)}`,
    );
  },

  putEvidence(
    episodeId: string | number,
    payload: PodcastReviewEvidenceInput,
    options?: ApiRequestInit,
  ): Promise<PodcastReviewEvidenceResponse> {
    return apiPut(
      `/api/podcast-review/episodes/${encoded(episodeId)}/evidence`,
      payload,
      options,
    );
  },

  removeEvidence(
    episodeId: string | number,
    sessionKey: string,
    evidenceKey: string,
    learningLanguage: PodcastReviewEvidenceInput["learning_language"],
  ) {
    return apiDelete(
      `/api/podcast-review/episodes/${encoded(episodeId)}/evidence/${encoded(evidenceKey)}?session_key=${encoded(sessionKey)}&learning_language=${encoded(learningLanguage)}`,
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
    fileName = "clip.m4a",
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
    const local = getLocalPodcastClipAccess();
    if (local) return local.inventory();
    return apiGet("/api/podcast-review/inventory");
  },

  startSession(
    queueKind: "new" | "due",
    limit = 20,
    episodeId?: number,
    preferredClipId?: number,
  ): Promise<PodcastReviewSessionResponse> {
    const local = getLocalPodcastClipAccess();
    if (local) return local.start(queueKind, limit, episodeId, preferredClipId);
    return apiPost("/api/podcast-review/sessions", {
      queue_kind: queueKind,
      limit,
      ...(episodeId ? { episode_id: episodeId } : {}),
      ...(preferredClipId ? { preferred_clip_id: preferredClipId } : {}),
    });
  },

  getSession(
    sessionId: string | number,
  ): Promise<PodcastReviewSessionResponse> {
    const local = getLocalPodcastClipAccess();
    if (local) return local.session(sessionId);
    return apiGet(`/api/podcast-review/sessions/${encoded(sessionId)}`);
  },

  answer(
    sessionId: string | number,
    sessionItemId: string | number,
    payload: {
      outcome: "understood" | "still_unclear";
      assistance: Record<string, boolean>;
    },
  ): Promise<PodcastReviewAnswerResponse | PodcastClipSaved> {
    const local = getLocalPodcastClipAccess();
    if (local) return local.answer(sessionId, sessionItemId, payload);
    return apiPost(
      `/api/podcast-review/sessions/${encoded(sessionId)}/items/${encoded(sessionItemId)}/answer`,
      payload,
    );
  },
};
