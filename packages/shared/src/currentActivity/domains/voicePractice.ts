import type { ActivityResourceRef } from "../types";
import { defineActivityDomain } from "./definition";
import { publishDomainActivityFact } from "./factFactory";

export const voicePracticeActivityDefinition = defineActivityDomain({
  domain: "voice",
  facts: {
    responseRecorded: {
      type: "voice.practice_response_recorded.v1",
      projection: "recent_action",
      analytics: "specialized_pipeline",
      privacy: "local_content",
      test: "response fact follows accepted practice response",
    },
  },
} as const);

export const voicePracticeActivity = {
  responseRecorded(input: {
    sourceId: string;
    resource: ActivityResourceRef;
    intention: string;
    step: string;
    prompt?: string;
    sourceWord?: string;
    occurredAt?: string;
    id?: string;
  }) {
    const intention = input.intention.trim();
    if (!intention) throw new TypeError("intention must be non-empty.");
    return publishDomainActivityFact({
      definition: voicePracticeActivityDefinition.facts.responseRecorded,
      domain: "voice",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: {
        intention,
        step: input.step.trim() || "unknown",
        prompt: input.prompt?.trim() || undefined,
        sourceWord: input.sourceWord?.trim() || undefined,
      },
    });
  },
} as const;
