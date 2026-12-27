import {
  createI18nRuntime,
  type I18nRuntime,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { beforeAll, describe, expect, it } from "vitest";

import { getActivityFactDefinitions } from "../domains/registry";
import {
  createActivityNarrationProjector,
  formatOngoingActivityMessage,
  formatRecentActivityItemMessage,
} from "../narration";
import type { ActivityHubSnapshotV1 } from "../types";

let english: I18nRuntime;
let chinese: I18nRuntime;

beforeAll(async () => {
  [english, chinese] = await Promise.all([
    createI18nRuntime({ locale: "en-US" }),
    createI18nRuntime({ locale: "zh-CN" }),
  ]);
});

function zh(descriptor: MessageDescriptor): string {
  return chinese.formatMessage(descriptor);
}

function en(descriptor: MessageDescriptor): string {
  return english.formatMessage(descriptor);
}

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
  it("projects locale-neutral foreground and companion messages", () => {
    const projector = createActivityNarrationProjector({
      minimumIntervalMs: 0,
    });
    const narration = projector.project(snapshot(), 1_000);

    expect(narration?.message.id).toBe("activity:narration.combined");
    expect(narration && zh(narration.message)).toBe(
      "正在浏览 Podcast Downloads，同时播放《Episode A》，02:31 / 30:00 · 1.5× · Live CC 已同步",
    );
    expect(narration && en(narration.message)).toBe(
      "Browsing Podcast Downloads, Also playing “Episode A” — 02:31 / 30:00 · 1.5× · Live CC synced",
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
      message: {
        id: "activity:recent.podcast.playbackRateChanged",
        values: { rate: 1.5 },
      },
    });
    expect(narration && zh(narration.message)).toBe("播放速度调整为 1.5×");
    expect(narration && en(narration.message)).toBe(
      "Playback speed changed to 1.5×",
    );
  });

  it("describes an explicit subtitle reveal without claiming difficulty", () => {
    const descriptor = formatRecentActivityItemMessage({
      id: "reveal-1",
      kind: "action",
      type: "media.subtitle_revealed.v1",
      domain: "media",
      startedAt: "2026-08-24T00:00:00.000Z",
      updatedAt: "2026-08-24T00:00:00.000Z",
      payload: { segmentNumber: 3 },
    });
    expect(en(descriptor)).toBe("Revealed subtitle 3");
    expect(zh(descriptor)).toBe("显示了第 3 条字幕");
  });

  it("renders a single segment replay without its versioned type", () => {
    const descriptor = formatRecentActivityItemMessage({
      id: "action-1",
      kind: "action",
      type: "media.segment_replayed.v1",
      domain: "media",
      startedAt: "2026-08-24T00:00:00.000Z",
      updatedAt: "2026-08-24T00:00:00.000Z",
      payload: { segmentNumber: 3 },
    });

    expect(zh(descriptor)).toBe("回听了第 3 个片段");
    expect(en(descriptor)).toBe("Replayed segment 3");
    expect(descriptor.id).not.toContain(".v1");
  });

  it("describes the lookup target, section, and explanation style", () => {
    const descriptor = formatOngoingActivityMessage({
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
    });

    expect(zh(descriptor)).toBe("正在查询“subtle”（查询历史 · 简明解释）");
    expect(en(descriptor)).toBe(
      "Looking up “subtle” (lookup history · simple explanation)",
    );
  });

  it("names accepted Podcast favorites and playlist membership changes", () => {
    const base = {
      id: "action-1",
      kind: "action" as const,
      domain: "podcast",
      startedAt: "2026-08-24T00:00:00.000Z",
      updatedAt: "2026-08-24T00:00:00.000Z",
      resource: {
        type: "podcast_episode" as const,
        id: "episode-1",
        title: "The Daily English Brief",
      },
    };

    expect(
      zh(
        formatRecentActivityItemMessage({
          ...base,
          type: "podcast.favorite_added.v1",
        }),
      ),
    ).toBe("收藏了 Podcast《The Daily English Brief》");
    expect(
      zh(
        formatRecentActivityItemMessage({
          ...base,
          type: "podcast.episode_added_to_playlist.v1",
          payload: { playlistName: "Morning Practice" },
        }),
      ),
    ).toBe(
      "将 Podcast《The Daily English Brief》添加到了 Playlist《Morning Practice》",
    );
  });

  it("names PDF, OCR, and Library outcomes with bounded targets", () => {
    const base = {
      id: "action-1",
      kind: "action" as const,
      startedAt: "2026-08-24T00:00:00.000Z",
      updatedAt: "2026-08-24T00:00:00.000Z",
    };

    expect(
      zh(
        formatRecentActivityItemMessage({
          ...base,
          type: "pdf.highlight_created.v1",
          domain: "pdf",
          resource: { type: "pdf", id: "pdf-1", title: "Design Notes" },
          payload: { pageNumber: 3 },
        }),
      ),
    ).toBe("在《Design Notes》第 3 页创建了高亮");
    expect(
      zh(
        formatRecentActivityItemMessage({
          ...base,
          type: "visual.ocr_completed.v1",
          domain: "visual",
          resource: { type: "comic", id: "comic-1", title: "Book One" },
          payload: { processedCount: 8, totalCount: 10 },
        }),
      ),
    ).toBe("完成了《Book One》的文字识别（8/10 项）");
    expect(
      zh(
        formatRecentActivityItemMessage({
          ...base,
          type: "library.index_refresh_completed.v1",
          domain: "library",
          resource: {
            type: "library_collection",
            id: "reading",
            title: "Reading library index",
          },
          payload: { indexedCount: 12 },
        }),
      ),
    ).toBe("完成了 Reading library index 更新（12 项）");
  });

  it("does not use the generic fallback for any declared Recent Action", () => {
    const missingNarration = getActivityFactDefinitions()
      .filter((definition) => definition.projection === "recent_action")
      .filter(
        (definition) =>
          formatRecentActivityItemMessage({
            id: `action-${definition.type}`,
            kind: "action",
            type: definition.type,
            domain: definition.domain,
            startedAt: "2026-08-24T00:00:00.000Z",
            updatedAt: "2026-08-24T00:00:00.000Z",
            resource: {
              type: "fixture",
              id: "fixture-id",
              title: "Fixture title",
            },
            payload: {},
          }).id === "activity:recent.fallback.action",
      )
      .map((definition) => definition.type);

    expect(missingNarration).toEqual([]);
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
      zh(
        formatRecentActivityItemMessage({
          ...base,
          type: "reading.lookup_opened.v1",
          payload: { term: "subtle" },
        }),
      ),
    ).toBe("查询了“subtle”");
    expect(
      zh(
        formatRecentActivityItemMessage({
          ...base,
          type: "lookup.section_viewed.v1",
          payload: { term: "subtle", section: "history" },
        }),
      ),
    ).toBe("查看了“subtle”的查询历史");
    expect(
      zh(
        formatRecentActivityItemMessage({
          ...base,
          type: "lookup.explanation_style_selected.v1",
          payload: { term: "subtle", style: "simple" },
        }),
      ),
    ).toBe("将“subtle”的解释切换为简明解释");
    expect(
      zh(
        formatRecentActivityItemMessage({
          ...base,
          type: "lookup.related_term_selected.v1",
          payload: { term: "subtle", selectedTerm: "nuanced" },
        }),
      ),
    ).toBe("从“subtle”切换到相关词“nuanced”");
    expect(
      zh(
        formatRecentActivityItemMessage({
          ...base,
          type: "reading.lookup_opened.v1",
          resource: { type: "article", title: "Article title" },
        }),
      ),
    ).toBe("打开了上下文查词");
  });
});
