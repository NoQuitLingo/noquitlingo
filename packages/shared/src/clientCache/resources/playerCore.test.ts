import { describe, expect, it, vi } from "vitest";
import {
  playerCoreResource,
  projectPlayerCore,
  type PlayerCoreOptions,
} from "./playerCore";
import { ClientReadCache } from "../clientReadCache";
import { createMemoryCacheStorage } from "../memoryStorage";
import { createCacheKey } from "../identity";

const options: PlayerCoreOptions = {
  sourceType: "podcast",
  contentId: "7",
  locale: "en-US",
};
const bundle = {
  id: "podcast:7",
  source_type: "podcast",
  title: "Transcript",
  audio_url: "https://cdn.test/audio?media_token=secret",
  blocks: [
    {
      type: "audio_segment",
      text: "Listen.",
      start_time: 0,
      end_time: 2,
      sentences: ["Listen."],
      translation: "private",
    },
  ],
  metadata: {
    episode_id: 7,
    feed_id: 2,
    feed_title: "Feed",
    position_seconds: 90,
    is_finished: true,
    job_status: "running",
    raw_error: "private",
    capabilities: { has_audio: true, private: "secret" },
  },
};
describe("player content representation", () => {
  it("preserves transcripts and capabilities without credentials, progress or jobs", () => {
    const projected = projectPlayerCore(bundle, options);
    expect(projected.audio_url).toBeUndefined();
    expect(projected.blocks).toEqual([
      {
        type: "audio_segment",
        text: "Listen.",
        start_time: 0,
        end_time: 2,
        sentences: ["Listen."],
      },
    ]);
    expect(projected.metadata).toEqual({
      feed_title: "Feed",
      episode_id: 7,
      feed_id: 2,
      capabilities: { has_audio: true },
    });
    const resource = playerCoreResource(vi.fn(), options);
    expect(resource.validate(projected)).toBe(true);
    expect(
      resource.validate({
        ...projected,
        metadata: { ...projected.metadata, position_seconds: 90 },
      }),
    ).toBe(false);
  });
  it("keeps only valid episode-clock word ranges without losing untimed sentences", () => {
    const span = { text_start: 2, text_end: 8, start_ms: 12600, end_ms: 13200 };
    const block = {
      type: "audio_segment",
      text: "🌧 Listen",
      start_time: 12.5,
      end_time: 14,
      timed_spans: [{ ...span, raw: "provider data" }],
    };
    const core = projectPlayerCore(
      {
        ...bundle,
        blocks: [
          block,
          { ...block, start_time: 20, end_time: 22 },
          { ...block, text: "short", start_time: 12, end_time: 15 },
        ],
      },
      options,
    );
    expect(core.blocks[0].timed_spans).toEqual([span]);
    expect(core.blocks[1]).toMatchObject({ text: "🌧 Listen", start_time: 20 });
    expect(core.blocks[1]).not.toHaveProperty("timed_spans");
    expect(core.blocks[2]).not.toHaveProperty("timed_spans");
    expect(playerCoreResource(vi.fn(), options).validate(core)).toBe(true);
  });
  it("rejects another episode and malformed transcript time ranges", () => {
    expect(
      projectPlayerCore(
        {
          ...bundle,
          metadata: {
            image_url: "/api/podcast/episode/7/artwork?media_token=secret",
          },
        },
        options,
      ).metadata.image_url,
    ).toBeUndefined();
    expect(() =>
      projectPlayerCore({ ...bundle, id: "podcast:8" }, options),
    ).toThrow();
    expect(() =>
      projectPlayerCore(
        { ...bundle, blocks: [{ ...bundle.blocks[0], end_time: -1 }] },
        options,
      ),
    ).toThrow();
  });
  it("keys audiobook tracks separately and preserves only canonical audio/cue routes", () => {
    const bookOptions: PlayerCoreOptions = {
      sourceType: "audiobook",
      contentId: "Book",
      trackIndex: 2,
      locale: "en-US",
    };
    const book = {
      ...bundle,
      id: "audiobook:Book:2",
      source_type: "audiobook",
      audio_url: "/api/content/audiobook/Book/audio?track=2#t=3.5,7",
      metadata: {
        track_id: "stable-chapter",
        source_revision: "recording-a",
        media_revision: "recording-a",
        managed: true,
        selected_publication_id: "private-choice",
        track_count: 3,
        tracks: [{ index: 2, title: "Chapter", path: "C:/private" }],
        current_position: 12,
        audio_file: "private.mp3",
      },
    };
    const core = projectPlayerCore(book, bookOptions);
    expect(core.audio_url).toBe(book.audio_url);
    expect(core.metadata).toEqual({
      book_id: "Book",
      track_index: 2,
      track_id: "stable-chapter",
      source_revision: "recording-a",
      media_revision: "recording-a",
      managed: true,
      track_count: 3,
      tracks: [{ index: 2, title: "Chapter" }],
    });
    for (const url of [
      "http://127.0.0.1:9000/api/content/audiobook/Book/audio?track=2",
      "/api/content/audiobook/Book/audio?track=2&token=secret",
      "/api/content/audiobook/Other/audio?track=2",
    ]) {
      expect(
        projectPlayerCore({ ...book, audio_url: url }, bookOptions).audio_url,
      ).toBeUndefined();
    }
    expect(createCacheKey(playerCoreResource(vi.fn(), bookOptions))).not.toBe(
      createCacheKey(
        playerCoreResource(vi.fn(), { ...bookOptions, trackIndex: 0 }),
      ),
    );
    expect(playerCoreResource(vi.fn(), bookOptions).validate(core)).toBe(true);
  });
  it("restores subtitles after runtime recreation without another fresh-content request", async () => {
    const storage = createMemoryCacheStorage();
    const request = vi.fn(async () =>
      Response.json(bundle, { headers: { ETag: '"v1"' } }),
    );
    const resource = playerCoreResource(request, options);
    const first = new ClientReadCache(storage);
    first.setScope("backend-a/account-a");
    await first.read(resource);
    first.dispose();
    const second = new ClientReadCache(storage);
    second.setScope("backend-a/account-a");
    const restored = await second.read(resource);
    expect(restored.source).toBe("disk");
    expect(restored.data.blocks[0].text).toBe("Listen.");
    expect(request).toHaveBeenCalledTimes(1);
    second.setScope("backend-b/account-a");
    await second.read(resource);
    expect(request).toHaveBeenCalledTimes(2);
    second.dispose();
  });
  it("honors no-store and sends conditional validators to the explicit endpoint", async () => {
    const request = vi.fn(async () =>
      Response.json(bundle, {
        headers: { "Cache-Control": "private, no-store" },
      }),
    );
    const resource = playerCoreResource(request, options);
    const signal = new AbortController().signal;
    const value = await resource.fetch({
      signal,
      validators: { etag: '"v0"' },
    });
    expect(
      createCacheKey(
        playerCoreResource(request, { ...options, locale: "zh-CN" }),
      ),
    ).toBe(createCacheKey(resource));
    expect(request).toHaveBeenCalledWith(
      "/api/content/player/podcast/7?core=true",
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        headers: { "If-None-Match": '"v0"' },
      }),
    );
    expect(value).toMatchObject({ status: "modified", cacheable: false });
  });
});
