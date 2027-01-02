import { describe, expect, it } from "vitest";
import {
  savedPodcastQueueEpisode,
  selectSavedPodcastPlayback,
  withPodcastPosition,
  isPodcastResumePositionAtEnd,
} from "./podcastPlayback";

const scope = JSON.stringify(["https://a.test", "account-a"]);
const saved = {
  id: 1,
  feed_id: 7,
  guid: "episode-1",
  title: "Saved episode",
  audio_url: "https://cdn.publisher.test/episode.mp3?updated=123",
  transcript_available: false,
  preview: { id: 1, position_seconds: 72, is_finished: false },
};

const direct = { scope, saved, proxyPlaybackEnabled: false };

describe("stored podcast playback", () => {
  it("admits only matching stable publisher metadata in direct mode", () => {
    expect(selectSavedPodcastPlayback(1, direct)).toMatchObject({
      audio_url: saved.audio_url,
      position_seconds: 0,
      is_finished: false,
    });
    expect(selectSavedPodcastPlayback(2, direct)).toBeUndefined();
    expect(
      selectSavedPodcastPlayback(1, { ...direct, proxyPlaybackEnabled: true }),
    ).toBeUndefined();
    expect(
      selectSavedPodcastPlayback(1, { ...direct, localOnly: true }),
    ).toBeUndefined();
    for (const audio_url of [
      "/api/podcast/audio",
      "http://publisher.test/audio",
      "https://a.test/audio",
      "https://user:pass@publisher.test/audio",
      "https://127.0.0.1/audio",
      "https://publisher.test/audio?Signature=private",
      "https://publisher.test/audio?expires=123",
      "https://nas.internal/audio",
    ])
      expect(
        selectSavedPodcastPlayback(1, {
          ...direct,
          saved: { ...saved, audio_url },
        }),
      ).toBeUndefined();
  });

  it("keeps the owned file first even in proxy or Local-Only mode", () => {
    const owned = {
      id: 1,
      audio_url: "https://cdn.test/old?signature=expired",
      position_seconds: 21,
    };
    expect(
      selectSavedPodcastPlayback(1, {
        ...direct,
        owned,
        proxyPlaybackEnabled: true,
        localOnly: true,
      }),
    ).toEqual({ ...owned, audio_url: "" });
  });

  it("does not preseed a queue with an expired URL or an untimed seek", () => {
    const row = {
      id: 1,
      audio_url: "https://cdn.test/item?token=expired",
      position_seconds: 37,
      is_finished: true,
    };
    expect(savedPodcastQueueEpisode(row, scope)).toMatchObject({
      audio_url: "",
      position_seconds: 0,
      is_finished: false,
    });
    const stable = {
      ...row,
      audio_url: saved.audio_url,
      position_updated_at_ms: 4000,
    };
    expect(savedPodcastQueueEpisode(stable, scope)).toEqual(stable);
  });

  it.each([
    { server: 1000, device: 2000, local: 4, observed: 72, expected: 4 },
    { server: 2000, device: 1000, local: 72, observed: 4, expected: 4 },
    { server: 2000, device: undefined, local: 72, observed: 0, expected: 0 },
    {
      server: undefined,
      device: undefined,
      local: 7,
      observed: 72,
      expected: 7,
    },
  ])(
    "chooses observation time, not distance (server=$server device=$device)",
    ({ server, device, local, observed, expected }) => {
      const episode = selectSavedPodcastPlayback(1, {
        ...direct,
        saved: {
          ...saved,
          preview: {
            ...saved.preview,
            position_seconds: observed,
            position_updated_at_ms: server,
            is_finished: true,
          },
        },
      })!;
      expect(
        withPodcastPosition(episode, {
          position_seconds: local,
          position_updated_at_ms: device,
        }),
      ).toMatchObject({
        position_seconds: expected,
        is_finished: !!server,
      });
    },
  );

  it("does not seek on tied or malformed observations, but keeps explicit completion", () => {
    const seed = { position_seconds: 9, position_updated_at_ms: 123 };
    expect(
      withPodcastPosition(seed, {
        position_seconds: 80,
        position_updated_at_ms: 123,
        is_finished: true,
      }),
    ).toEqual({ ...seed, is_finished: true });
    expect(
      withPodcastPosition(seed, {
        position_seconds: NaN,
        position_updated_at_ms: 456,
      }),
    ).toEqual(seed);
    expect(
      withPodcastPosition(seed, {
        position_seconds: 80,
        position_updated_at_ms: Infinity,
      }),
    ).toEqual(seed);
  });

  it("keeps completion without replacing a newer mid-replay position", () => {
    const replay = withPodcastPosition(
      { position_seconds: 12, position_updated_at_ms: 300 },
      { position_seconds: 100, position_updated_at_ms: 100, is_finished: true },
    );
    expect(replay).toMatchObject({ position_seconds: 12, is_finished: true });
    expect(isPodcastResumePositionAtEnd(replay.position_seconds, 100)).toBe(
      false,
    );
    expect(isPodcastResumePositionAtEnd(100, 100)).toBe(true);
    expect(
      withPodcastPosition({ duration_seconds: 100 }, { position_seconds: 100 }),
    ).toMatchObject({ position_seconds: 0, is_finished: false });
  });
});
