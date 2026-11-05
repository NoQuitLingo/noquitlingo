import { beforeEach, describe, expect, it } from "vitest";

import {
  clearCurrentActivityForTest,
  getCurrentActivityContext,
} from "../store";
import {
  getActivityCapabilityDefinitions,
  getActivityFactDefinitions,
} from "../domains/registry";
import { podcastActivity, podcastTaskActivity } from "../domains/podcast";
import { mediaActivity } from "../domains/media";
import { visualActivity } from "../domains/visual";
import { libraryActivity } from "../domains/library";
import { getPodcastBackgroundTasks } from "../domains/podcastTaskStore";
import { getSemanticBackgroundTasks } from "../domains/semanticTaskStore";
import { recordReviewObservationActivity } from "../domains/review";
import { recordLookupObservationActivity } from "../domains/lookup";
import {
  buildSentenceStudyObservationAnalyticsEvent,
  type SentenceStudyObservation,
} from "../domains/sentenceStudy";
import type { ReviewQueueObservation } from "../../hooks/useReviewQueue";
import type { LookupObservation } from "../../hooks/useWordExplainer";
import {
  createPodcastPlaybackActivityContribution,
  createPodcastTasksActivityContribution,
  createSemanticTasksActivityContribution,
} from "../contributionBuilders";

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
      expect(definition.factKey).toBeTruthy();
      expect(definition.projection).toMatch(
        /^(recent_action|pattern_input|recent_action_and_pattern|diagnostic|none)$/,
      );
      expect(definition.analytics).toBeTruthy();
      expect(definition.privacy).toBeTruthy();
      expect(definition.test).toBeTruthy();
    }
  });

  it("classifies semantic capabilities independently from known Facts", () => {
    const capabilities = getActivityCapabilityDefinitions();
    const facts = getActivityFactDefinitions();
    const factKeysByDomain = new Map<string, Set<string>>();
    for (const fact of facts) {
      const keys = factKeysByDomain.get(fact.domain) ?? new Set<string>();
      keys.add(fact.factKey);
      factKeysByDomain.set(fact.domain, keys);
    }

    expect(capabilities.length).toBeGreaterThan(35);
    expect(new Set(capabilities.map((entry) => entry.id)).size).toBe(
      capabilities.length,
    );
    for (const capability of capabilities) {
      expect(capability.authority).toBeTruthy();
      expect(capability.platforms.length).toBeGreaterThan(0);
      expect(capability.test).toBeTruthy();
      expect(capability.projection).toMatch(
        /^(ongoing|recent_action|ongoing_and_recent|pattern_input|diagnostic|none)$/,
      );
      expect(capability.coverage).toMatch(/^(journey|contract|none)$/);
      if (capability.projection === "none") {
        expect(capability.coverage).toBe("none");
        expect(capability.reason).toBeTruthy();
      } else {
        expect(capability.coverage).not.toBe("none");
      }
      for (const factKey of capability.factKeys) {
        expect(factKeysByDomain.get(capability.domain)?.has(factKey)).toBe(
          true,
        );
      }
    }

    for (const fact of facts) {
      expect(
        capabilities.some(
          (capability) =>
            capability.domain === fact.domain &&
            capability.factKeys.includes(fact.factKey as never),
        ),
      ).toBe(true);
    }

    expect(
      capabilities.find(
        (capability) => capability.id === "podcast.transcription",
      ),
    ).toMatchObject({
      projection: "ongoing_and_recent",
      coverage: "contract",
    });
  });

  it("media.subtitleReveal records a local action without inferring learning difficulty", () => {
    mediaActivity.subtitleRevealed({
      sourceId: "web:unified-player",
      resource: { type: "podcast_episode", id: "42" },
      segmentIndex: 7,
      startSec: 30,
      endSec: 35,
      trigger: "keyboard",
    });
    expect(getCurrentActivityContext().recent[0]).toMatchObject({
      type: "media.subtitle_revealed.v1",
      kind: "action",
      payload: {
        segmentIndex: 7,
        segmentNumber: 8,
        startSec: 30,
        endSec: 35,
        trigger: "keyboard",
      },
    });
    expect(
      getActivityFactDefinitions().find(
        (fact) => fact.type === "media.subtitle_revealed.v1",
      ),
    ).toMatchObject({ analytics: "none", privacy: "identifier_only" });
    expect(getCurrentActivityContext().recent[0].payload).not.toHaveProperty(
      "difficulty",
    );
  });

  it("records Podcast facts only through the typed domain capability", () => {
    const resource = { type: "podcast_episode", id: "episode-1" } as const;
    // Distinct event times avoid the random-ID tie-breaker within one millisecond.
    const now = Date.now();
    podcastActivity.playbackRateChanged({
      sourceId: "web:podcast-provider",
      resource,
      rate: 1.5,
      occurredAt: new Date(now - 2_000).toISOString(),
    });
    podcastActivity.liveCaptionsActivated({
      sourceId: "web:podcast-provider",
      resource,
      status: "synced",
      source: "prepared",
      occurredAt: new Date(now - 1_000).toISOString(),
    });
    podcastActivity.liveCaptionsPaused({
      sourceId: "web:podcast-provider",
      resource,
      source: "prepared",
      occurredAt: new Date(now).toISOString(),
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
    const state = contribution?.state;
    if (state?.type !== "podcast_playback") {
      throw new Error("Expected Podcast playback state.");
    }
    expect(state.queue?.items).toHaveLength(8);
  });

  it("covers podcast.transcription as a cross-route task contract", () => {
    const taskRef = {
      taskId: "transcription-job-1",
      platform: "desktop" as const,
      sourceId: "web:podcast-transcription",
      resource: {
        type: "podcast_episode",
        id: "episode-1",
        title: "Episode one",
      },
    };
    podcastTaskActivity.transcriptionStarted({
      ...taskRef,
      operation: "retranscribe",
      executor: "desktop_local",
      stage: "queued",
    });
    podcastTaskActivity.transcriptionStage({
      ...taskRef,
      operation: "retranscribe",
      stage: "saving",
    });
    const contribution = createPodcastTasksActivityContribution({
      id: "web:podcast-background-tasks",
      platform: "desktop",
      tasks: getPodcastBackgroundTasks(),
    });
    expect(contribution?.state).toMatchObject({
      type: "podcast_tasks",
      tasks: [
        {
          id: "transcription-job-1",
          stage: "saving",
          operation: "retranscribe",
        },
      ],
    });

    podcastTaskActivity.transcriptionCompleted(taskRef);
    const failedTaskRef = { ...taskRef, taskId: "transcription-job-2" };
    podcastTaskActivity.transcriptionStarted({
      ...failedTaskRef,
      executor: "server",
      stage: "queued",
    });
    podcastTaskActivity.transcriptionFailed({
      ...failedTaskRef,
      errorCode: "transcription_failed",
    });
    expect(getPodcastBackgroundTasks()).toHaveLength(0);
    const transcriptionTypes = getCurrentActivityContext().recent.map(
      (item) => item.type,
    );
    expect(transcriptionTypes).toHaveLength(4);
    expect(
      transcriptionTypes.filter(
        (type) => type === "podcast.transcription_started.v1",
      ),
    ).toHaveLength(2);
    expect(transcriptionTypes).toEqual(
      expect.arrayContaining([
        "podcast.transcription_completed.v1",
        "podcast.transcription_failed.v1",
      ]),
    );
  });

  it("covers podcast.bulkSubscriptionImport without OPML content", () => {
    podcastActivity.subscriptionsImported({
      sourceId: "mobile:podcast-opml",
      resource: {
        type: "podcast_subscription_collection",
        id: "subscriptions",
      },
      imported: 4,
      skipped: 1,
      failed: 2,
      total: 7,
    });
    expect(getCurrentActivityContext().recent[0]).toMatchObject({
      type: "podcast.subscriptions_imported.v1",
      payload: { imported: 4, skipped: 1, failed: 2, total: 7 },
    });
    expect(JSON.stringify(getCurrentActivityContext())).not.toContain("<opml");
  });

  it("covers visual.ocrLifecycle with global ongoing and terminal state", () => {
    const taskRef = {
      taskId: "ocr-job-1",
      platform: "mobile" as const,
      sourceId: "mobile:visual-ocr",
      resource: { type: "comic", id: "comic-1", title: "Comic one" },
    };
    visualActivity.ocrStarted({ ...taskRef, stage: "queued", progress: 0 });
    visualActivity.ocrProgress({
      ...taskRef,
      stage: "processing",
      progress: 0.5,
    });
    const contribution = createSemanticTasksActivityContribution({
      id: "mobile:visual-background-tasks",
      platform: "mobile",
      domain: "visual",
      tasks: getSemanticBackgroundTasks(),
    });
    expect(contribution?.state).toMatchObject({
      type: "generic",
      kind: "background_tasks",
      data: {
        tasks: [{ id: "ocr-job-1", stage: "processing", progress: 0.5 }],
      },
    });

    visualActivity.ocrFailed({
      ...taskRef,
      errorCode: "Provider secret: do not expose",
    });
    const completedTaskRef = { ...taskRef, taskId: "ocr-job-2" };
    visualActivity.ocrStarted({ ...completedTaskRef, stage: "queued" });
    visualActivity.ocrCompleted({
      ...completedTaskRef,
      processedCount: 4,
      totalCount: 4,
    });
    expect(getSemanticBackgroundTasks()).toHaveLength(0);
    const ocrTypes = getCurrentActivityContext().recent.map(
      (item) => item.type,
    );
    expect(ocrTypes).toHaveLength(4);
    expect(
      ocrTypes.filter((type) => type === "visual.ocr_started.v1"),
    ).toHaveLength(2);
    expect(ocrTypes).toEqual(
      expect.arrayContaining([
        "visual.ocr_completed.v1",
        "visual.ocr_failed.v1",
      ]),
    );
    expect(JSON.stringify(getCurrentActivityContext())).not.toContain(
      "Provider secret",
    );
  });

  it("covers library.indexRefresh across route-independent task state", () => {
    const taskRef = {
      taskId: "index-job-1",
      platform: "web" as const,
      sourceId: "web:library-index",
      resource: {
        type: "library_collection",
        id: "reading",
        title: "Reading index",
      },
    };
    libraryActivity.indexRefreshStarted({ ...taskRef, stage: "queued" });
    libraryActivity.indexRefreshProgress({
      ...taskRef,
      stage: "processing",
      progress: 0.25,
    });
    expect(getSemanticBackgroundTasks()).toMatchObject([
      { id: "index-job-1", domain: "library", stage: "processing" },
    ]);
    libraryActivity.indexRefreshCompleted({ ...taskRef, indexedCount: 12 });
    const failedTaskRef = { ...taskRef, taskId: "index-job-2" };
    libraryActivity.indexRefreshStarted({
      ...failedTaskRef,
      stage: "processing",
    });
    libraryActivity.indexRefreshFailed({
      ...failedTaskRef,
      errorCode: "index_refresh_failed",
    });
    expect(getSemanticBackgroundTasks()).toHaveLength(0);
    const indexTypes = getCurrentActivityContext().recent.map(
      (item) => item.type,
    );
    expect(indexTypes).toHaveLength(4);
    expect(
      indexTypes.filter((type) => type === "library.index_refresh_started.v1"),
    ).toHaveLength(2);
    expect(indexTypes).toEqual(
      expect.arrayContaining([
        "library.index_refresh_completed.v1",
        "library.index_refresh_failed.v1",
      ]),
    );
  });

  it("covers podcast.downloads scoped tasks and every terminal outcome", () => {
    const base = {
      platform: "mobile" as const,
      sourceId: "mobile:podcast-download-manager",
      resource: {
        type: "podcast_episode",
        id: "episode-1",
        title: "Episode one",
      },
    };
    const completed = { ...base, taskId: "download-completed" };
    podcastTaskActivity.downloadStarted({ ...completed, progress: 0 });
    podcastTaskActivity.downloadProgress({ ...completed, progress: 0.5 });
    expect(getPodcastBackgroundTasks()).toMatchObject([
      { id: "download-completed", progress: 0.5 },
    ]);
    podcastTaskActivity.downloadCompleted(completed);

    const cancelled = { ...base, taskId: "download-cancelled" };
    podcastTaskActivity.downloadStarted(cancelled);
    podcastTaskActivity.downloadCancelled(cancelled);

    const failed = { ...base, taskId: "download-failed" };
    podcastTaskActivity.downloadStarted(failed);
    podcastTaskActivity.downloadFailed({
      ...failed,
      errorCode: "Provider response must not leak",
    });
    podcastActivity.downloadRemoved({
      sourceId: base.sourceId,
      resource: base.resource,
    });
    podcastActivity.downloadsCleared({
      sourceId: base.sourceId,
      resource: {
        type: "podcast_download_collection",
        id: "account-scope",
      },
      removedCount: 2,
    });

    const types = getCurrentActivityContext().recent.map((item) => item.type);
    expect(types).toHaveLength(8);
    expect(
      types.filter((type) => type === "podcast.download_started.v1"),
    ).toHaveLength(3);
    expect(types).toEqual(
      expect.arrayContaining([
        "podcast.downloads_cleared.v1",
        "podcast.download_removed.v1",
        "podcast.download_failed.v1",
        "podcast.download_cancelled.v1",
        "podcast.download_completed.v1",
      ]),
    );
    expect(JSON.stringify(getCurrentActivityContext())).not.toContain(
      "Provider response",
    );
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
