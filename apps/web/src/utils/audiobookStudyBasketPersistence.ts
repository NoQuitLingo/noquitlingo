import { ApiError, authService, studyBasketApi } from "@noquitlingo/api";
import {
  buildAudiobookStudyScopeId,
  buildAudiobookStudySyncPayload,
  normalizeAudiobookStudyServerSnapshot,
  type AudiobookStudyCollections,
  type AudiobookStudyIdentity,
  type LocalAudiobookStudyDocument,
} from "@noquitlingo/shared";

import {
  acknowledgeLocalAudiobookStudyDocument,
  createAudiobookProgressEventId,
  getLocalAudiobookStudyDocument,
  stageLocalAudiobookStudyDocument,
  storeServerAudiobookStudyDocument,
} from "./audiobookDownloads";

function runtimeMatches(ownerScope: string, isCurrent: () => boolean) {
  return isCurrent() && authService.getSessionScope() === ownerScope;
}

export async function stageWebAudiobookStudyBasket(input: {
  ownerScope: string;
  identity: AudiobookStudyIdentity;
  collections: AudiobookStudyCollections;
}): Promise<LocalAudiobookStudyDocument> {
  if (authService.getSessionScope() !== input.ownerScope) {
    throw Object.assign(new Error("Audiobook study account changed"), {
      name: "AbortError",
      code: "account_changed",
    });
  }
  return stageLocalAudiobookStudyDocument({
    ...input,
    mutationId: createAudiobookProgressEventId(),
  });
}

export async function syncWebAudiobookStudyBasket(
  record: LocalAudiobookStudyDocument,
  isCurrent = authService.captureRuntimeGuard(),
): Promise<LocalAudiobookStudyDocument> {
  const pending = record.pending;
  if (!pending || !runtimeMatches(record.ownerScope, isCurrent)) return record;
  try {
    const response = await studyBasketApi.save(
      "audiobook",
      record.scopeId,
      buildAudiobookStudySyncPayload(record),
    );
    if (
      !runtimeMatches(record.ownerScope, isCurrent) ||
      response.mutation_id !== pending.mutationId ||
      response.content_id !== record.scopeId ||
      response.source_type !== "audiobook"
    )
      return record;
    return acknowledgeLocalAudiobookStudyDocument({
      ownerScope: record.ownerScope,
      identity: record.identity,
      mutationId: pending.mutationId,
      server: normalizeAudiobookStudyServerSnapshot(response, record.identity),
    });
  } catch (error) {
    // Version-ahead/history-limit responses require an explicit future recovery
    // UI. Keep the durable mutation rather than pretending it synchronized.
    if (error instanceof ApiError && error.status === 409) return record;
    return record;
  }
}

export async function loadWebAudiobookStudyBasket(input: {
  ownerScope: string;
  identity: AudiobookStudyIdentity;
}): Promise<LocalAudiobookStudyDocument | null> {
  const local = await getLocalAudiobookStudyDocument(
    input.ownerScope,
    input.identity,
  );
  const isCurrent = authService.captureRuntimeGuard();
  if (local?.pending) return syncWebAudiobookStudyBasket(local, isCurrent);
  try {
    const response = await studyBasketApi.get(
      "audiobook",
      local?.scopeId ?? buildAudiobookStudyScopeId(input.identity),
    );
    if (!runtimeMatches(input.ownerScope, isCurrent)) return local;
    return storeServerAudiobookStudyDocument({
      ownerScope: input.ownerScope,
      identity: input.identity,
      server: normalizeAudiobookStudyServerSnapshot(response, input.identity),
    });
  } catch {
    return local;
  }
}
