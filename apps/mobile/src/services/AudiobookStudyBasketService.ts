import { randomUUID } from "expo-crypto";
import { ApiError, authService, studyBasketApi } from "@lumoralingo/api";
import {
  buildAudiobookStudyScopeId,
  buildAudiobookStudySyncPayload,
  normalizeAudiobookStudyServerSnapshot,
  type AudiobookStudyCollections,
  type AudiobookStudyIdentity,
  type LocalAudiobookStudyDocument,
} from "@lumoralingo/shared";

import { getActiveMobilePersistenceScope } from "../lib/persistenceScope";
import { audiobookDownloadService } from "./AudiobookDownloadService";

async function runtimeMatches(scopeId: string, isCurrent: () => boolean) {
  if (!isCurrent()) return false;
  const active = await getActiveMobilePersistenceScope();
  return isCurrent() && active.scopeId === scopeId;
}

class AudiobookStudyBasketService {
  async stage(input: {
    identity: AudiobookStudyIdentity;
    collections: AudiobookStudyCollections;
    scopeId?: string;
  }): Promise<LocalAudiobookStudyDocument> {
    const active = await getActiveMobilePersistenceScope();
    if (input.scopeId && input.scopeId !== active.scopeId) {
      throw Object.assign(new Error("Audiobook study account changed"), {
        name: "AbortError",
        code: "account_changed",
      });
    }
    return audiobookDownloadService.stageStudyDocument({
      scopeId: input.scopeId ?? active.scopeId,
      identity: input.identity,
      collections: input.collections,
      mutationId: randomUUID(),
    });
  }

  async sync(
    record: LocalAudiobookStudyDocument,
    isCurrent = authService.captureRuntimeGuard(),
  ): Promise<LocalAudiobookStudyDocument> {
    const pending = record.pending;
    if (!pending || !(await runtimeMatches(record.ownerScope, isCurrent))) {
      return record;
    }
    try {
      const response = await studyBasketApi.save(
        "audiobook",
        record.scopeId,
        buildAudiobookStudySyncPayload(record),
      );
      if (
        !(await runtimeMatches(record.ownerScope, isCurrent)) ||
        response.mutation_id !== pending.mutationId ||
        response.content_id !== record.scopeId ||
        response.source_type !== "audiobook"
      )
        return record;
      return audiobookDownloadService.acknowledgeStudyDocument({
        scopeId: record.ownerScope,
        identity: record.identity,
        mutationId: pending.mutationId,
        server: normalizeAudiobookStudyServerSnapshot(
          response,
          record.identity,
        ),
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) return record;
      return record;
    }
  }

  async load(input: {
    identity: AudiobookStudyIdentity;
  }): Promise<LocalAudiobookStudyDocument | null> {
    const scope = await getActiveMobilePersistenceScope();
    const local = await audiobookDownloadService.getStudyDocument(
      input.identity,
      scope.scopeId,
    );
    const isCurrent = authService.captureRuntimeGuard();
    if (local?.pending) return this.sync(local, isCurrent);
    try {
      const response = await studyBasketApi.get(
        "audiobook",
        local?.scopeId ?? buildAudiobookStudyScopeId(input.identity),
      );
      if (!(await runtimeMatches(scope.scopeId, isCurrent))) return local;
      return audiobookDownloadService.storeServerStudyDocument({
        scopeId: scope.scopeId,
        identity: input.identity,
        server: normalizeAudiobookStudyServerSnapshot(response, input.identity),
      });
    } catch {
      return local;
    }
  }
}

export const audiobookStudyBasketService = new AudiobookStudyBasketService();
