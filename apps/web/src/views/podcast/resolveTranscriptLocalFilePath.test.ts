import { describe, expect, it, vi } from "vitest";

import { resolveTranscriptLocalFilePath } from "./resolveTranscriptLocalFilePath";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { resolveDesktopExportedAudioPathForPlayback } from "../../utils/desktopAudioLibrary";

vi.mock("../../utils/desktopBridge", () => ({
  isDesktopRuntime: vi.fn(() => false),
}));

vi.mock("../../utils/desktopAudioLibrary", () => ({
  resolveDesktopExportedAudioPathForPlayback: vi.fn(async () => null),
}));

describe("resolveTranscriptLocalFilePath", () => {
  it("returns null outside desktop runtime", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(false);

    await expect(resolveTranscriptLocalFilePath(21190)).resolves.toBeNull();
    expect(resolveDesktopExportedAudioPathForPlayback).not.toHaveBeenCalled();
  });

  it("reuses playback path resolution on desktop", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(resolveDesktopExportedAudioPathForPlayback).mockResolvedValue(
      "C:/content/nce-content-download-test/podcasts/21190_episode.mp3",
    );

    await expect(resolveTranscriptLocalFilePath(21190)).resolves.toBe(
      "C:/content/nce-content-download-test/podcasts/21190_episode.mp3",
    );
    expect(resolveDesktopExportedAudioPathForPlayback).toHaveBeenCalledWith(
      21190,
    );
  });
});
