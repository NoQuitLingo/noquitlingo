import { describe, expect, it } from "vitest";

import { setApiBaseUrl } from "../../lib/platform-init";
import { resolveUnifiedPlayerArtworkUrl } from "./unifiedPlayerArtworkUrl";
import { resolveUnifiedPlayerPlaybackUrl } from "./unifiedPlayerPlaybackUrl";
import {
  buildPodcastPlayerQueryKey,
  isPodcastPlayerScopePending,
} from "./useUnifiedPlayerContent";

describe("Podcast unified-player query scope", () => {
  it("preserves the existing Podcast query key shape", () => {
    expect(buildPodcastPlayerQueryKey("account-a", "42")).toEqual([
      "mobile-unified-player",
      "podcast",
      "account-a",
      "42",
    ]);
  });

  it("keeps Podcast cache entries separate across active accounts", () => {
    expect(buildPodcastPlayerQueryKey("account-a", "42")).not.toEqual(
      buildPodcastPlayerQueryKey("account-b", "42"),
    );
  });

  it("keeps Podcast content loading until the active account scope resolves", () => {
    expect(isPodcastPlayerScopePending("podcast", null)).toBe(true);
    expect(
      isPodcastPlayerScopePending("podcast", "account=1|backend=api-a"),
    ).toBe(false);
    expect(isPodcastPlayerScopePending("audiobook", null)).toBe(false);
  });
});

describe("resolveUnifiedPlayerPlaybackUrl", () => {
  it("prefers downloaded podcast audio over the server audio URL", () => {
    setApiBaseUrl("http://localhost:8000");

    expect(
      resolveUnifiedPlayerPlaybackUrl({
        sourceType: "podcast",
        contentId: "42",
        serverAudioUrl: "https://cdn.example.com/42.mp3",
        downloadedAudioPath: "file:///downloads/42.mp3",
      }),
    ).toBe("file:///downloads/42.mp3");
  });

  it("falls back to the server podcast audio URL when no local file exists", () => {
    expect(
      resolveUnifiedPlayerPlaybackUrl({
        sourceType: "podcast",
        contentId: "42",
        serverAudioUrl: "https://cdn.example.com/42.mp3",
        podcastDownloadScopeReady: true,
      }),
    ).toBe("https://cdn.example.com/42.mp3");
  });

  it("resolves a live signed audiobook URL against the active backend", () => {
    setApiBaseUrl("http://localhost:8000");

    expect(
      resolveUnifiedPlayerPlaybackUrl({
        sourceType: "audiobook",
        contentId: "book-1",
        serverAudioUrl:
          "/api/content/audiobook/book-1/audio?playback_token=signed",
      }),
    ).toBe(
      "http://localhost:8000/api/content/audiobook/book-1/audio?playback_token=signed",
    );
  });

  it("waits for podcast download scope before falling back to the server URL", () => {
    expect(
      resolveUnifiedPlayerPlaybackUrl({
        sourceType: "podcast",
        contentId: "42",
        serverAudioUrl: "https://cdn.example.com/42.mp3",
        podcastDownloadScopeReady: false,
      }),
    ).toBeNull();
  });
});

describe("resolveUnifiedPlayerArtworkUrl", () => {
  it("builds the current podcast episode artwork URL from the active backend", () => {
    setApiBaseUrl("http://localhost:8000");

    expect(
      resolveUnifiedPlayerArtworkUrl({
        sourceType: "podcast",
        contentId: "42",
      }),
    ).toBe(
      "http://localhost:8000/api/podcast/episode/42/artwork?variant=thumb",
    );
  });

  it("does not build artwork for audiobook player content", () => {
    expect(
      resolveUnifiedPlayerArtworkUrl({
        sourceType: "audiobook",
        contentId: "book-1",
      }),
    ).toBeNull();
  });
});
