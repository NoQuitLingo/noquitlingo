import {
  createAudiobookTasksActivityContribution,
  createMediaActivityContribution,
} from "../contributionBuilders";
import type {
  ActivityContributionV1,
  ActivityPlatform,
  PlaybackActivityState,
} from "../types";
import { defineActivityDomain } from "./definition";
import type { AudiobookBackgroundTaskActivity } from "./audiobookTaskStore";

/**
 * Audiobook state is projected from the process-wide playback and task
 * authorities. Durable progress and Study Basket evidence remain owned by
 * their domain stores rather than being duplicated as activity facts.
 */
export const audiobookActivityDefinition = defineActivityDomain({
  domain: "audiobook",
  facts: {},
  capabilities: {
    playbackState: {
      projection: "ongoing",
      authority: "app-lived Web Audio, Expo Audio, or native Media3 owner",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "contract",
      test: "stable provider track identity survives route and chapter-order changes",
    },
    backgroundTasks: {
      projection: "ongoing",
      authority: "account-scoped download and transcription task stores",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "contract",
      test: "only the active owner projects tasks and owner scope is never serialized",
    },
  },
} as const);

export interface AudiobookPlaybackActivityInput {
  id: string;
  platform: ActivityPlatform;
  bookId: string;
  bookTitle?: string | null;
  trackId: string;
  trackTitle: string;
  playback: PlaybackActivityState;
  priority?: number;
  updatedAt?: string;
}

export interface AudiobookTasksActivityInput {
  id: string;
  ownerScope: string;
  platform: ActivityPlatform;
  tasks: readonly AudiobookBackgroundTaskActivity[];
  updatedAt?: string;
}

function required(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized) throw new TypeError(`${name} must be non-empty.`);
  return normalized;
}

/** Domain capability facade used by both platform bridges. */
export const audiobookActivity = {
  playback(input: AudiobookPlaybackActivityInput): ActivityContributionV1 {
    const bookId = required(input.bookId, "bookId");
    const trackId = required(input.trackId, "trackId");
    const trackTitle = required(input.trackTitle, "trackTitle");
    return createMediaActivityContribution({
      id: required(input.id, "id"),
      platform: input.platform,
      title: trackTitle,
      priority: input.priority ?? 50,
      updatedAt: input.updatedAt,
      resource: {
        type: "audiobook_chapter",
        id: trackId,
        title: trackTitle,
        sourceId: bookId,
        sourceTitle: input.bookTitle?.trim() || undefined,
      },
      sourceType: "audiobook",
      playback: input.playback,
      activeSegmentIndex: 0,
      segments: [],
    })!;
  },
  backgroundTasks(
    input: AudiobookTasksActivityInput,
  ): ActivityContributionV1 | null {
    return createAudiobookTasksActivityContribution(input);
  },
} as const;
