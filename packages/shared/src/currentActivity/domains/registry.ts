import { audiobookActivityDefinition } from "./audiobook";
import { libraryActivityDefinition } from "./library";
import { lookupActivityDefinition } from "./lookup";
import { mediaActivityDefinition } from "./media";
import { podcastActivityDefinition } from "./podcast";
import { readingActivityDefinition } from "./reading";
import { reviewActivityDefinition } from "./review";
import { sentenceStudyActivityDefinition } from "./sentenceStudy";
import { visualActivityDefinition } from "./visual";
import { voicePracticeActivityDefinition } from "./voicePractice";

/** Metadata registry only; business projection remains inside each domain module. */
export const activityDomainDefinitions = [
  audiobookActivityDefinition,
  podcastActivityDefinition,
  mediaActivityDefinition,
  reviewActivityDefinition,
  lookupActivityDefinition,
  sentenceStudyActivityDefinition,
  readingActivityDefinition,
  visualActivityDefinition,
  libraryActivityDefinition,
  voicePracticeActivityDefinition,
] as const;

export function getActivityFactDefinitions() {
  return activityDomainDefinitions.flatMap((domain) =>
    Object.entries(domain.facts).map(([factKey, fact]) => ({
      domain: domain.domain,
      factKey,
      ...fact,
    })),
  );
}

export function getActivityCapabilityDefinitions() {
  return activityDomainDefinitions.flatMap((domain) =>
    Object.entries(domain.capabilities).map(([capabilityKey, capability]) => ({
      id: `${domain.domain}.${capabilityKey}`,
      domain: domain.domain,
      capabilityKey,
      ...capability,
    })),
  );
}
