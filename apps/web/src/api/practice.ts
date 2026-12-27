import { isLearningLanguage } from "@noquitlingo/language-core";
import { apiGet, apiPost, apiPut } from "./auth";
import type {
  PracticeAIFeedback,
  PracticeContextRead,
  PracticeDaysResponse,
  PracticeRecommendRequest,
  PracticeRecommendResponse,
  PracticeSession,
  PracticeSettings,
  PracticeSettingsUpdate,
  PracticeStep,
  PracticeStepCreatePayload,
  PracticeTodayResponse,
  PracticeTurnRequest,
  PracticeTurnResponse,
  PracticeUserFeedbackPayload,
} from "../views/practice/types";

function assertPracticeLanguage(language: string) {
  if (!isLearningLanguage(language))
    throw new RangeError("unsupported_language");
}

export const getPracticeToday = async (
  timezone: string,
  learningLanguage: string,
) => {
  assertPracticeLanguage(learningLanguage);
  const params = new URLSearchParams({
    timezone,
    learning_language: learningLanguage,
  });
  return apiGet(
    `/api/practice/today?${params.toString()}`,
  ) as Promise<PracticeTodayResponse>;
};

export const recommendPracticeSession = async (
  payload: PracticeRecommendRequest,
) => {
  assertPracticeLanguage(payload.learning_language);
  return apiPost(
    "/api/practice/sessions/recommend",
    payload,
  ) as Promise<PracticeRecommendResponse>;
};

export const getPracticeDays = async (params: {
  learningLanguage: string;
  limit?: number;
  offset?: number;
  q?: string;
  filter?: string;
}) => {
  assertPracticeLanguage(params.learningLanguage);
  const query = new URLSearchParams({
    learning_language: params.learningLanguage,
    limit: String(params.limit ?? 20),
    offset: String(params.offset ?? 0),
  });
  if (params.q?.trim()) query.set("q", params.q.trim());
  if (params.filter?.trim()) query.set("filter", params.filter.trim());
  return apiGet(
    `/api/practice/days?${query.toString()}`,
  ) as Promise<PracticeDaysResponse>;
};

export const getPracticeSession = async (sessionId: number) => {
  return apiGet(
    `/api/practice/sessions/${sessionId}`,
  ) as Promise<PracticeSession>;
};

export const getPracticeSessionContext = async (sessionId: number) => {
  return apiGet(
    `/api/practice/sessions/${sessionId}/context`,
  ) as Promise<PracticeContextRead>;
};

export const postPracticeTurn = async (
  sessionId: number,
  payload: PracticeTurnRequest,
) => {
  return apiPost(
    `/api/practice/sessions/${sessionId}/turns`,
    payload,
  ) as Promise<PracticeTurnResponse>;
};

export const appendPracticeStep = async (
  sessionId: number,
  payload: PracticeStepCreatePayload,
) => {
  return apiPost(
    `/api/practice/sessions/${sessionId}/steps`,
    payload,
  ) as Promise<PracticeStep>;
};

export const requestPracticeAIFeedback = async (
  sessionId: number,
  payload: { user_input: string; prompt?: string },
) => {
  return apiPost(
    `/api/practice/sessions/${sessionId}/ai-feedback`,
    payload,
  ) as Promise<PracticeAIFeedback>;
};

export const completePracticeSession = async (
  sessionId: number,
  payload: { user_feedback?: PracticeUserFeedbackPayload } = {},
) => {
  return apiPost(
    `/api/practice/sessions/${sessionId}/complete`,
    payload,
  ) as Promise<PracticeSession>;
};

export const savePracticeUserFeedback = async (
  sessionId: number,
  payload: PracticeUserFeedbackPayload,
) => {
  return apiPost(
    `/api/practice/sessions/${sessionId}/user-feedback`,
    payload,
  ) as Promise<PracticeSession>;
};

export const continuePracticeSession = async (
  sessionId: number,
  payload: PracticeRecommendRequest,
) => {
  assertPracticeLanguage(payload.learning_language);
  return apiPost(
    `/api/practice/sessions/${sessionId}/continue`,
    payload,
  ) as Promise<PracticeRecommendResponse>;
};

export const getPracticeSettings = async () => {
  return apiGet("/api/practice/settings") as Promise<PracticeSettings>;
};

export const updatePracticeSettings = async (
  payload: PracticeSettingsUpdate,
) => {
  return apiPut("/api/practice/settings", payload) as Promise<PracticeSettings>;
};
