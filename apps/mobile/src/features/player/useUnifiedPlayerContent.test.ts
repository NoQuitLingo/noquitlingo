import { describe, expect, it } from "vitest";

import { setApiBaseUrl } from "../../lib/platform-init";
import { resolveUnifiedPlayerPlaybackUrl } from "./unifiedPlayerPlaybackUrl";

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
