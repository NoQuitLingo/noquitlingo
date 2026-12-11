import { apiGet, apiPut } from "../auth";
import type { components } from "../schema";

export type StudyBasketSourceType = "podcast" | "audiobook";
export type StudyBasketPayload = components["schemas"]["StudyBasketPayload"];
export type StudyBasketResponse = components["schemas"]["StudyBasketResponse"];
export type StudyBasketLookupItem =
  components["schemas"]["StudyBasketLookupItem"];
export type StudyBasketSentenceItem =
  components["schemas"]["StudyBasketSentenceItem"];
export type StudyBasketUnclearMarkItem =
  components["schemas"]["StudyBasketUnclearMarkItem"];

const studyBasketPath = (
  sourceType: StudyBasketSourceType,
  contentId: string,
) =>
  `/api/study-basket/${encodeURIComponent(sourceType)}/${encodeURIComponent(
    contentId,
  )}`;

export const studyBasketApi = {
  get(
    sourceType: StudyBasketSourceType,
    contentId: string,
    options?: { signal?: AbortSignal },
  ): Promise<StudyBasketResponse> {
    return apiGet(
      studyBasketPath(sourceType, contentId),
      options,
    ) as Promise<StudyBasketResponse>;
  },

  save(
    sourceType: StudyBasketSourceType,
    contentId: string,
    payload: StudyBasketPayload,
  ): Promise<StudyBasketResponse> {
    return apiPut(
      studyBasketPath(sourceType, contentId),
      payload,
    ) as Promise<StudyBasketResponse>;
  },
};
