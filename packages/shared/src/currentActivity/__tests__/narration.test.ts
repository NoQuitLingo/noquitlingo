import { describe, expect, it } from "vitest";

import {
  createActivityNarrationProjector,
  formatOngoingActivityText,
  formatRecentActivityItemText,
} from "../narration";
import type { ActivityHubSnapshotV1 } from "../types";

const snapshot = (): ActivityHubSnapshotV1 => ({
  version: 1,
  generatedAt: "2026-08-24T00:00:00.000Z",
  context: {
    version: 1,
    revision: 1,
    generatedAt: "2026-08-24T00:00:00.000Z",
    ongoing: {
      primary: {
        domain: "podcast",
        activity: "browsing",
        source: {
          producerId: "desktop-renderer",
          sourceId: "web:podcast-downloads",
          platform: "web",
          role: "primary",
          attention: "focused",
        },
        state: {
          type: "generic",
          kind: "podcast_downloads",
          data: { view: "Downloads" },
        },
        updatedAt: "2026-08-24T00:00:00.000Z",
      },
      companions: [
        {
          domain: "podcast",
          activity: "listening",
          source: {
            producerId: "desktop-renderer",
            sourceId: "web:podcast-provider",
            platform: "web",
            role: "companion",
            attention: "background",
          },
          state: {
            type: "podcast_playback",
            playback: {
              isPlaying: true,
              positionSec: 151,
              durationSec: 1800,
              playbackRate: 1.5,
            },
            currentEpisode: { id: "episode-1", title: "Episode A" },
            liveCaptions: {
              enabled: true,
              status: "synced",
              source: "prepared",
            },
          },
          updatedAt: "2026-08-24T00:00:00.000Z",
        },
      ],
    },
    recent: [],
    freshness: {
      updatedAt: "2026-08-24T00:00:00.000Z",
      stale: false,
      staleSourceIds: [],
    },
  },
  sources: [],
  recentFacts: [],
  patterns: [],
  producers: [],
  diagnostics: {
    rejectedFrameCount: 0,
    sizeRejectionCount: 0,
    producerLimitFrameCount: 0,
    duplicateFrameCount: 0,
    retiredInstanceFrameCount: 0,
    sequenceGapCount: 0,
    droppedFactCount: 0,
    sanitizerDroppedFieldCount: 0,
    invalidFactCount: 0,
  },
  coverageGap: { active: false },
});

describe("Current Activity narration", () => {
  it("describes foreground Downloads and Podcast playback together", () => {
    const projector = createActivityNarrationProjector({
      minimumIntervalMs: 0,
    });
    expect(projector.project(snapshot(), 1_000)?.text).toBe(
      "正在浏览 Podcast Downloads，同时播放《Episode A》，02:31 / 30:00 · 1.5× · Live CC 已同步",
    );
  });

  it("narrates a recent action without exposing Fact as a Consumer layer", () => {
    const projector = createActivityNarrationProjector({
      minimumIntervalMs: 0,
    });
    const next = snapshot();
    next.context.recent = [
      {
        id: "action-1",
        kind: "action",
        type: "podcast.playback_rate_changed.v1",
        domain: "podcast",
        startedAt: "2026-08-24T00:00:00.000Z",
        updatedAt: "2026-08-24T00:00:00.000Z",
        payload: { rate: 1.5 },
      },
    ];
    const narration = projector.project(next, 1_000);
    expect(narration).toMatchObject({
      kind: "recent_activity",
      text: "播放速度调整为 1.5×",
    });
  });

  it("renders a single segment replay as friendly text, never its versioned type", () => {
    const text = formatRecentActivityItemText({
      id: "action-1",
      kind: "action",
      type: "media.segment_replayed.v1",
      domain: "media",
      startedAt: "2026-08-24T00:00:00.000Z",
      updatedAt: "2026-08-24T00:00:00.000Z",
      payload: { segmentNumber: 3 },
    });

    expect(text).toBe("回听了第 3 个片段");
    expect(text).not.toContain(".v1");
  });

  it("describes the active lookup target, section, and explanation style", () => {
    expect(
      formatOngoingActivityText({
        domain: "lookup",
        activity: "inspecting_term",
        title: "Lookup Inspector",
        source: {
          producerId: "desktop-renderer",
          sourceId: "web:lookup-inspector",
          platform: "desktop",
          role: "companion",
          attention: "focused",
        },
        state: {
          type: "generic",
          kind: "lookup",
          data: {
            term: "subtle",
            activeSection: "history",
            explanationStyle: "simple",
          },
        },
        updatedAt: "2026-08-24T00:00:00.000Z",
      }),
    ).toBe("正在查询“subtle”（查询历史 · 简明解释）");
  });

  it("includes authoritative lookup parameters in recent narration", () => {
    const base = {
      id: "action-1",
      kind: "action" as const,
      domain: "lookup",
      startedAt: "2026-08-24T00:00:00.000Z",
      updatedAt: "2026-08-24T00:00:00.000Z",
    };

    expect(
      formatRecentActivityItemText({
        ...base,
        type: "reading.lookup_opened.v1",
        payload: { term: "subtle" },
      }),
    ).toBe("查询了“subtle”");
    expect(
      formatRecentActivityItemText({
        ...base,
        type: "lookup.section_viewed.v1",
        payload: { term: "subtle", section: "history" },
      }),
    ).toBe("查看了“subtle”的查询历史");
    expect(
      formatRecentActivityItemText({
        ...base,
        type: "lookup.explanation_style_selected.v1",
        payload: { term: "subtle", style: "simple" },
      }),
    ).toBe("将“subtle”的解释切换为简明解释");
    expect(
      formatRecentActivityItemText({
        ...base,
        type: "lookup.related_term_selected.v1",
        payload: { term: "subtle", selectedTerm: "nuanced" },
      }),
    ).toBe("从“subtle”切换到相关词“nuanced”");
    expect(
      formatRecentActivityItemText({
        ...base,
        type: "reading.lookup_opened.v1",
        resource: { type: "article", title: "Article title" },
      }),
    ).toBe("打开了上下文查词");
  });
});
