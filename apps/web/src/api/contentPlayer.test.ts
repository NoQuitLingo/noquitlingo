import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  tryGetDesktopLocalAudiobookBundle: vi.fn(),
}));

vi.mock("./auth", () => ({
  apiGet: mocks.apiGet,
}));

vi.mock("./audiobookLocalContent", () => ({
  tryGetDesktopLocalAudiobookBundle: mocks.tryGetDesktopLocalAudiobookBundle,
}));

import { getContentPlayerBundle } from "./contentPlayer";

describe("content player api", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tryGetDesktopLocalAudiobookBundle.mockResolvedValue(null);
  });

  it("uses the Desktop local content plane for audiobook bundles", async () => {
    const localBundle = {
      id: "audiobook:The Corroding:4",
      audio_url:
        "http://127.0.0.1:8000/api/content/audiobook/The%20Corroding/audio?track=4",
    };
    mocks.tryGetDesktopLocalAudiobookBundle.mockResolvedValue(localBundle);
    const params = new URLSearchParams({ track: "4" });
    const controller = new AbortController();

    await expect(
      getContentPlayerBundle("audiobook", "The Corroding", params, {
        signal: controller.signal,
      }),
    ).resolves.toBe(localBundle);

    expect(mocks.tryGetDesktopLocalAudiobookBundle).toHaveBeenCalledWith(
      "/api/content/audiobook/The%20Corroding?track=4",
      { signal: controller.signal },
    );
    expect(mocks.apiGet).not.toHaveBeenCalled();
  });

  it("falls back to the active backend for a missing local audiobook", async () => {
    const remoteBundle = {
      id: "audiobook:remote-only:0",
      audio_url: "/api/content/audiobook/remote-only/audio?track=0",
    };
    mocks.apiGet.mockResolvedValue(remoteBundle);
    const params = new URLSearchParams({ track: "0" });

    await expect(
      getContentPlayerBundle("audiobook", "remote-only", params),
    ).resolves.toBe(remoteBundle);

    expect(mocks.apiGet).toHaveBeenCalledWith(
      "/api/content/player/audiobook/remote-only?track=0",
      undefined,
    );
  });

  it("does not reroute podcast bundles through the audiobook content plane", async () => {
    mocks.apiGet.mockResolvedValue({ id: "7", source_type: "podcast" });

    await getContentPlayerBundle("podcast", "7");

    expect(mocks.tryGetDesktopLocalAudiobookBundle).not.toHaveBeenCalled();
    expect(mocks.apiGet).toHaveBeenCalledWith(
      "/api/content/player/podcast/7",
      undefined,
    );
  });
});
