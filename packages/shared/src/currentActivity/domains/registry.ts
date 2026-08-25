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
    Object.entries(domain.facts).map(([command, fact]) => ({
      domain: domain.domain,
      command,
      ...fact,
    })),
  );
}
