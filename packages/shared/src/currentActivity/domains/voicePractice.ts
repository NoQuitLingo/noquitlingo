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
  capabilities: {
    activePractice: {
      projection: "ongoing",
      authority: "active Voice Practice session and provider-neutral phase",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "journey",
      test: "session target, step, and bounded prompt remain visible",
    },
    acceptedResponse: {
      projection: "ongoing_and_recent",
      authority: "accepted Voice Practice response transition",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["responseRecorded"],
      coverage: "journey",
      test: "response follows acceptance and retains intention and target",
    },
    diagnosticLab: {
      projection: "none",
      authority: "developer-only Voice Lab probes",
      platforms: ["mobile"],
      factKeys: [],
      coverage: "none",
      test: "diagnostic recording, ASR, TTS, and socket probes stay out of Consumer Context",
      reason:
        "Voice Lab operations diagnose providers and native plumbing; they are not learner domain activity.",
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
