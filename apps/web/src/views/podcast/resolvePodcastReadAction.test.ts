import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService, podcastApi } from "@noquitlingo/api";
import { resolvePodcastReadAction } from "./resolvePodcastReadAction";
const mocks = vi.hoisted(() => ({
  ownedFile: vi.fn(),
  desktop: vi.fn(),
  ownedCache: vi.fn(),
  position: vi.fn(),
}));
vi.mock("../../utils/desktopAudioLibrary", () => ({
  getValidatedDesktopExportedAudioPath: mocks.ownedFile,
}));
vi.mock("../../utils/desktopBridge", () => ({
  isDesktopRuntime: mocks.desktop,
}));
vi.mock("../../utils/offline", () => ({ isEpisodeOffline: mocks.ownedCache }));
vi.mock("../../utils/localProgress", () => ({
  getLocalPosition: mocks.position,
}));
const preview = {
  id: 42,
  title: "Display only",
  audio_url: "",
  duration_seconds: 100,
  position_seconds: 90,
  progress_percent: 90,
  is_finished: true,
};
const options = () => ({
  allowDownloadedAudio: true,
  localOnly: false,
  expectedScope: "account-a",
  signal: new AbortController().signal,
});
describe("web podcast read actions", () => {
  beforeEach(() => {
    authService.setSessionScope("account-a");
    mocks.desktop.mockReturnValue(false);
    mocks.ownedFile.mockResolvedValue(null);
    mocks.ownedCache.mockResolvedValue(false);
    mocks.position.mockResolvedValue(null);
  });
  afterEach(() => {
    authService.setSessionScope(null);
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.useRealTimers();
  });
  it("uses fresh business metadata and keeps resume authority outside the preview", async () => {
    const live = {
      ...preview,
      audio_url: "https://cdn.test/audio?signature=fresh",
      is_finished: false,
      position_seconds: 12,
    };
    const read = vi
      .spyOn(podcastApi, "getEpisode")
      .mockResolvedValue(live as never);
    expect(await resolvePodcastReadAction(preview, options())).toEqual({
      episode: live,
      startPosition: null,
    });
    expect(read).toHaveBeenCalledWith(42, { signal: expect.any(AbortSignal) });
  });
  it("uses the owned offline cursor without reviving cached progress or completion", async () => {
    mocks.ownedCache.mockResolvedValue(true);
    mocks.position.mockResolvedValue({ position: 24 });
    const read = vi.spyOn(podcastApi, "getEpisode");
    const result = await resolvePodcastReadAction(preview, options());
    expect(result.startPosition).toBe(24);
    expect(result.episode).not.toHaveProperty("is_finished");
    expect(result.episode).not.toHaveProperty("position_seconds");
    expect(result.episode).not.toHaveProperty("progress_percent");
    expect(read).not.toHaveBeenCalled();
  });
  it("uses only a validated desktop record and leaves Local-Only progress to Python", async () => {
    mocks.desktop.mockReturnValue(true);
    mocks.ownedFile.mockResolvedValue("C:/fixture-owned/42_audio.mp3");
    const result = await resolvePodcastReadAction(preview, {
      ...options(),
      localOnly: true,
    });
    expect(result.startPosition).toBe(null);
    expect(mocks.position).not.toHaveBeenCalled();
    expect(mocks.ownedCache).not.toHaveBeenCalled();
  });
  it("never uses a disposable URL to initiate a new download", async () => {
    mocks.ownedCache.mockResolvedValue(true);
    vi.spyOn(podcastApi, "getEpisode").mockRejectedValue(new Error("offline"));
    await expect(
      resolvePodcastReadAction(preview, {
        ...options(),
        allowDownloadedAudio: false,
      }),
    ).rejects.toThrow("offline");
    expect(mocks.ownedCache).not.toHaveBeenCalled();
  });
  it("rejects a late A to B to A lookup", async () => {
    let finish!: (value: never) => void;
    const read = vi.spyOn(podcastApi, "getEpisode").mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = resolvePodcastReadAction(preview, options());
    const assertion = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    authService.setSessionScope("account-b");
    authService.setSessionScope("account-a");
    finish({ ...preview, audio_url: "https://cdn.test/audio" } as never);
    await assertion;
  });
  it("bounds an unavailable metadata request to fifteen seconds", async () => {
    vi.useFakeTimers();
    vi.spyOn(podcastApi, "getEpisode").mockImplementation(
      () => new Promise(() => {}),
    );
    const pending = resolvePodcastReadAction(preview, options());
    const assertion = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
  });
});
