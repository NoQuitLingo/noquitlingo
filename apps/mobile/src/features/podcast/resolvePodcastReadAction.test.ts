import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadedEpisode } from "@lumoralingo/store";
import { resolvePodcastReadAction } from "./resolvePodcastReadAction";

const fixture = vi.hoisted(() => ({
  getEpisode: vi.fn(),
  getInfo: vi.fn(),
  getScope: vi.fn(),
  getItem: vi.fn(),
  downloads: {} as Record<string, DownloadedEpisode>,
}));
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  podcastApi: { getEpisode: fixture.getEpisode },
}));
vi.mock("@lumoralingo/store", () => ({
  useDownloadStore: { getState: () => ({ downloads: fixture.downloads }) },
}));
vi.mock("expo-file-system/legacy", () => ({ getInfoAsync: fixture.getInfo }));
vi.mock("../../lib/persistenceScope", () => ({
  getActiveMobilePersistenceScope: fixture.getScope,
}));
vi.mock("../../lib/mmkvStorage", () => ({
  mobileStorageAsync: { getItem: fixture.getItem },
}));
const episode = {
  id: 1,
  guid: "episode-1",
  title: "Current episode",
  audio_url: "https://audio.test/1?signature=current",
  position_seconds: 72,
  is_finished: false,
  transcript_status: "completed",
};
const expectedScope = JSON.stringify(["https://a.test", "account-a"]);
const signal = () => new AbortController().signal;

beforeEach(() => {
  vi.clearAllMocks();
  fixture.downloads = {};
  fixture.getScope.mockResolvedValue({
    scopeId: "scope-a",
    accountId: "account-a",
    backendBaseUrl: "https://a.test",
  });
  fixture.getInfo.mockResolvedValue({ exists: true });
  fixture.getItem.mockResolvedValue(null);
  fixture.getEpisode.mockResolvedValue(episode);
});
afterEach(() => vi.useRealTimers());

describe("podcast read-preview actions", () => {
  it("replays an explicit local file whose saved cursor reached EOF without claiming completion", async () => {
    fixture.downloads.one = {
      episode: { ...episode, duration_seconds: 100 },
      scopeId: "scope-a",
      localPath: "file:///offline.mp3",
      size: 100,
      downloadedAt: 1,
    };
    fixture.getItem.mockResolvedValue("100");
    const resolved = await resolvePodcastReadAction(1, {
      expectedScope,
      allowDownloadedAudio: true,
      signal: signal(),
    });
    expect(resolved.position_seconds).toBe(0);
    expect(resolved.is_finished).toBe(false);
    expect(fixture.getEpisode).not.toHaveBeenCalled();
  });
  it("fails closed when persistence scope is unavailable or belongs to another binding", async () => {
    for (const scope of [
      { accountId: null, backendBaseUrl: null, scopeId: "global" },
      {
        accountId: "other",
        backendBaseUrl: "https://a.test",
        scopeId: "other",
      },
    ]) {
      fixture.getScope.mockResolvedValue(scope);
      await expect(
        resolvePodcastReadAction(1, {
          expectedScope,
          allowDownloadedAudio: true,
          signal: signal(),
        }),
      ).rejects.toThrow();
    }
    expect(fixture.getInfo).not.toHaveBeenCalled();
    expect(fixture.getEpisode).not.toHaveBeenCalled();
  });
  it("resolves current progress and signed media from the domain owner", async () => {
    expect(
      await resolvePodcastReadAction(1, {
        expectedScope,
        allowDownloadedAudio: false,
        signal: signal(),
      }),
    ).toEqual(episode);
    expect(fixture.getEpisode).toHaveBeenCalledWith(1, {
      signal: expect.any(AbortSignal),
    });
    expect(fixture.getScope).toHaveBeenCalledOnce();
  });
  it("keeps explicit downloads playable offline using locally saved position, not a list preview", async () => {
    fixture.downloads.one = {
      episode,
      scopeId: "scope-a",
      localPath: "file:///offline.mp3",
      size: 100,
      downloadedAt: 1,
    };
    fixture.getItem.mockResolvedValue("93.5");
    expect(
      await resolvePodcastReadAction(1, {
        expectedScope,
        allowDownloadedAudio: true,
        signal: signal(),
      }),
    ).toEqual({ ...episode, position_seconds: 93.5, is_finished: false });
    expect(fixture.getEpisode).not.toHaveBeenCalled();
    expect(fixture.getItem).toHaveBeenCalledWith(
      "mobile:podcast:position:scope-a:1",
    );
  });
  it("never uses another account's download or a missing audio file", async () => {
    fixture.downloads.one = {
      episode,
      scopeId: "scope-b",
      localPath: "file:///other.mp3",
      size: 100,
      downloadedAt: 1,
    };
    await resolvePodcastReadAction(1, {
      expectedScope,
      allowDownloadedAudio: true,
      signal: signal(),
    });
    expect(fixture.getInfo).not.toHaveBeenCalled();
    fixture.downloads.one.scopeId = "scope-a";
    fixture.getInfo.mockResolvedValue({ exists: false });
    await resolvePodcastReadAction(1, {
      expectedScope,
      allowDownloadedAudio: true,
      signal: signal(),
    });
    expect(fixture.getEpisode).toHaveBeenCalledTimes(2);
  });
  it("does not return a late episode after the account/intent signal aborts", async () => {
    let resolve!: (value: typeof episode) => void;
    fixture.getEpisode.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const controller = new AbortController();
    const pending = resolvePodcastReadAction(1, {
      expectedScope,
      allowDownloadedAudio: false,
      signal: controller.signal,
    });
    const assertion = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(fixture.getEpisode).toHaveBeenCalledOnce());
    controller.abort();
    resolve(episode);
    await assertion;
  });
  it("bounds a hung action including JSON decoding", async () => {
    vi.useFakeTimers();
    fixture.getEpisode.mockImplementation(() => new Promise(() => {}));
    const pending = resolvePodcastReadAction(1, {
      expectedScope,
      allowDownloadedAudio: false,
      signal: signal(),
    });
    const assertion = expect(pending).rejects.toMatchObject({
      code: "network.timeout",
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
  });
  it("rejects mismatched or unusable live metadata", async () => {
    fixture.getEpisode.mockResolvedValue({ ...episode, id: 2 });
    await expect(
      resolvePodcastReadAction(1, {
        expectedScope,
        allowDownloadedAudio: false,
        signal: signal(),
      }),
    ).rejects.toThrow();
    fixture.getEpisode.mockResolvedValue({ ...episode, audio_url: "" });
    await expect(
      resolvePodcastReadAction(1, {
        expectedScope,
        allowDownloadedAudio: false,
        signal: signal(),
      }),
    ).rejects.toThrow();
  });
});
