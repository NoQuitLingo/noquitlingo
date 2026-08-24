import type { LearningContextResourceRef } from "../types";
import { createDomainContextEvent } from "./eventFactory";

interface VoicePracticeResponseInput {
  sourceId: string;
  surfaceId?: string;
  resource: LearningContextResourceRef;
  intention: string;
  step: string;
  prompt?: string;
  sourceWord?: string;
  observedAt?: string;
  id?: string;
}

export const voicePracticeContext = {
  events: {
    response(input: VoicePracticeResponseInput) {
      const intention = input.intention.trim();
      if (!intention) {
        throw new TypeError("intention must be a non-empty string.");
      }
      return createDomainContextEvent({
        id: input.id,
        type: "voice.practice_response.v1",
        domain: "voice",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        payload: {
          intention,
          step: input.step.trim() || "unknown",
          prompt: input.prompt?.trim() || undefined,
          sourceWord: input.sourceWord?.trim() || undefined,
        },
      });
    },
  },
} as const;
