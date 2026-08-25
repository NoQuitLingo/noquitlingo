import { beforeEach, describe, expect, it } from "vitest";

import {
  clearCurrentActivityForTest,
  getCurrentActivityContext,
} from "../store";
import { getActivityFactDefinitions } from "../domains/registry";
import { podcastActivity } from "../domains/podcast";
import { recordReviewObservationActivity } from "../domains/review";
import { recordLookupObservationActivity } from "../domains/lookup";
import {
  buildSentenceStudyObservationAnalyticsEvent,
  type SentenceStudyObservation,
} from "../domains/sentenceStudy";
import type { ReviewQueueObservation } from "../../hooks/useReviewQueue";
import type { LookupObservation } from "../../hooks/useWordExplainer";
import { createPodcastPlaybackActivityContribution } from "../contributionBuilders";

describe("Activity domain capabilities", () => {
  beforeEach(() => clearCurrentActivityForTest());

  it("exhaustively classifies every public semantic fact", () => {
    const definitions = getActivityFactDefinitions();
    expect(definitions.length).toBeGreaterThan(20);
    expect(new Set(definitions.map((entry) => entry.type)).size).toBe(
      definitions.length,
    );
    for (const definition of definitions) {
      expect(definition.domain).toBeTruthy();
      expect(definition.command).toBeTruthy();
      expect(definition.projection).toMatch(
        /^(recent_action|pattern_input|recent_action_and_pattern|diagnostic|none)$/,
      );
      expect(definition.analytics).toBeTruthy();
      expect(definition.privacy).toBeTruthy();
      expect(definition.test).toBeTruthy();
    }
  });

  it("records Podcast facts only through the typed domain capability", () => {
    const resource = { type: "podcast_episode", id: "episode-1" } as const;
    podcastActivity.playbackRateChanged({
      sourceId: "web:podcast-provider",
      resource,
      rate: 1.5,
      occurredAt: new Date().toISOString(),
    });
    podcastActivity.liveCaptionsActivated({
      sourceId: "web:podcast-provider",
      resource,
      status: "synced",
      source: "prepared",
      occurredAt: new Date().toISOString(),
    });
    expect(
      getCurrentActivityContext().recent.map((item) => [item.kind, item.type]),
    ).toEqual([
      ["action", "podcast.live_captions_activated.v1"],
      ["action", "podcast.playback_rate_changed.v1"],
    ]);
  });

  it("builds the same bounded Podcast playback state for every platform", () => {
    const contribution = createPodcastPlaybackActivityContribution({
      id: "mobile:podcast-playback",
      platform: "mobile",
      currentEpisode: { id: 2, title: "Current episode" },
      currentFeed: { id: 9, title: "Feed" },
      playback: {
        isPlaying: true,
        positionSec: 12,
        durationSec: 60,
        playbackRate: 1.5,
      },
      playbackSource: {
        mode: "playlist",
        playlistId: "playlist-1",
        playlistName: "Saved queue",
        entryPoint: "downloads",
      },
      queue: Array.from({ length: 12 }, (_, index) => ({
        episode: { id: index + 1, title: `Episode ${index + 1}` },
        feed: { id: 9, title: "Feed" },
      })),
      queueIndex: 1,
      liveCaptions: {
        enabled: true,
        status: "listening",
        source: "realtime",
        recentSegments: ["one", "two"],
      },
    });

    expect(contribution?.state).toMatchObject({
      type: "podcast_playback",
      playback: {
        isPlaying: true,
        positionSec: 12,
        durationSec: 60,
        playbackRate: 1.5,
      },
      playbackSource: {
        mode: "playlist",
        id: "playlist-1",
        title: "Saved queue",
        entryPoint: "downloads",
      },
      queue: { currentIndex: 1, itemCount: 12, complete: true },
      liveCaptions: {
        enabled: true,
        status: "listening",
        source: "realtime",
      },
    });
    if (contribution?.state.type !== "podcast_playback") {
      throw new Error("Expected Podcast playback state.");
    }
    expect(contribution.state.queue?.items).toHaveLength(8);
  });

  it("deduplicates Review terminal observations by session sequence", () => {
    const observation = {
      type: "session_completed",
      reviewSessionId: "review-session",
      reviewMode: "due",
      sequence: 7,
      observedAt: new Date().toISOString(),
      reviewedItemCount: 4,
    } satisfies ReviewQueueObservation;
    const first = recordReviewObservationActivity(observation, "web:review");
    const duplicate = recordReviewObservationActivity(
      observation,
      "web:review",
    );
    expect(first).not.toBeNull();
    expect(duplicate).not.toBeNull();
    if (!first || !duplicate) throw new Error("Expected terminal facts.");
    expect(duplicate.id).toBe(first.id);
    expect(getCurrentActivityContext().recent).toHaveLength(1);
  });

  it("preserves assisted got-it as initially unclear", () => {
    const observation = {
      type: "help_responded",
      reviewSessionId: "review-session",
      reviewMode: "due",
      sequence: 3,
      observedAt: new Date().toISOString(),
      item: {
        id: "item-1",
        sourceId: "article-1",
        sentenceText: "Sentence content",
      },
      response: "got_it",
      helpStage: 2,
      advances: true,
    } satisfies ReviewQueueObservation;
    const fact = recordReviewObservationActivity(observation, "web:review");
    expect(fact).not.toBeNull();
    if (!fact) throw new Error("Expected a help response fact.");
    expect(fact.payload).toMatchObject({
      response: "got_it",
      initialResponse: "unclear",
    });
  });

  it("keeps Sentence Study analytics free of learning content", () => {
    const observation = {
      type: "response_recorded",
      studySessionId: "study-session",
      sequence: 4,
      observedAt: new Date().toISOString(),
      sourceType: "article",
      resourceId: "article-1",
      resourceTitle: "Private article title",
      sentenceIndex: 2,
      totalSentences: 10,
      response: "got_it",
      helpStage: 2,
      advances: true,
    } satisfies SentenceStudyObservation;

    const event = buildSentenceStudyObservationAnalyticsEvent(
      observation,
      "web",
    );

    expect(event).toMatchObject({
      content_id: "article-1",
      session_id: "study-session",
      attributes: {
        sequence: 4,
        sentence_index: 2,
        total_sentences: 10,
        response: "got_it",
        help_stage: 2,
        advances: true,
      },
    });
    expect(JSON.stringify(event)).not.toContain("Private article title");
  });

  it("keeps Lookup pronunciation target and trigger explicit", () => {
    const observation = {
      type: "pronunciation_requested",
      inspectorSessionId: "lookup-session",
      sequence: 1,
      observedAt: new Date().toISOString(),
      sceneKind: "reading",
      term: "example",
      sourceType: "article",
      resourceId: "article-1",
    } satisfies LookupObservation;
    const fact = recordLookupObservationActivity(observation, "web:lookup");
    expect(fact.payload).toMatchObject({
      target: "lookup_term",
      trigger: "explicit",
    });
  });
});
