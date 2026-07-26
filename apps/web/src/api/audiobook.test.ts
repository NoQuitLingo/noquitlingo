import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(async () => ({ status: "pending" })),
  apiPut: vi.fn(),
  tryGetDesktopLocalAudiobookBundle: vi.fn(),
  tryGetDesktopLocalAudiobookCatalog: vi.fn(),
}));

vi.mock("./auth", () => ({
  apiGet: mocks.apiGet,
  apiPost: mocks.apiPost,
  apiPut: mocks.apiPut,
}));

vi.mock("./audiobookLocalContent", () => ({
  tryGetDesktopLocalAudiobookBundle: mocks.tryGetDesktopLocalAudiobookBundle,
  tryGetDesktopLocalAudiobookCatalog: mocks.tryGetDesktopLocalAudiobookCatalog,
}));

import {
  getAudiobook,
  getAudiobookProgress,
  listAudiobooks,
  transcribeAudiobook,
} from "./audiobook";

describe("audiobook api", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tryGetDesktopLocalAudiobookBundle.mockResolvedValue(null);
    mocks.tryGetDesktopLocalAudiobookCatalog.mockResolvedValue(null);
  });

  it("loads the Desktop catalog from the local content plane", async () => {
    const localCatalog = [{ id: "The Corroding", title: "The Corroding" }];
    mocks.tryGetDesktopLocalAudiobookCatalog.mockResolvedValue(localCatalog);

    await expect(listAudiobooks()).resolves.toBe(localCatalog);

    expect(mocks.tryGetDesktopLocalAudiobookCatalog).toHaveBeenCalledWith(
      "/api/content/audiobook/",
    );
    expect(mocks.apiGet).not.toHaveBeenCalled();
  });

  it("loads a Desktop audiobook bundle from the local content plane", async () => {
    const localBundle = {
      id: "audiobook:The Corroding:2",
      audio_url:
        "http://127.0.0.1:8000/api/content/audiobook/The%20Corroding/audio?track=2",
    };
    mocks.tryGetDesktopLocalAudiobookBundle.mockResolvedValue(localBundle);

    await expect(getAudiobook("The Corroding", 2)).resolves.toBe(localBundle);

    expect(mocks.tryGetDesktopLocalAudiobookBundle).toHaveBeenCalledWith(
      "/api/content/audiobook/The%20Corroding?track=2",
    );
    expect(mocks.apiGet).not.toHaveBeenCalled();
  });

  it("falls back to the active remote backend when local content is absent", async () => {
    const remoteBundle = {
      id: "audiobook:remote-only:0",
      audio_url: "/api/content/audiobook/remote-only/audio?track=0",
    };
    mocks.apiGet.mockResolvedValue(remoteBundle);

    await expect(getAudiobook("remote-only", 0)).resolves.toBe(remoteBundle);

    expect(mocks.apiGet).toHaveBeenCalledWith(
      "/api/content/audiobook/remote-only?track=0",
    );
  });

  it("keeps progress reads on the active account backend", async () => {
    mocks.apiGet.mockResolvedValue({ position_seconds: 42 });

    await getAudiobookProgress("The Corroding");

    expect(mocks.tryGetDesktopLocalAudiobookBundle).not.toHaveBeenCalled();
    expect(mocks.apiGet).toHaveBeenCalledWith(
      "/api/content/audiobook/The%20Corroding/progress",
    );
  });

  it("sends remote transcription url without API keys", async () => {
    await transcribeAudiobook(
      "book one",
      2,
      true,
      "http://worker/api/transcribe",
    );

    expect(mocks.apiPost).toHaveBeenCalledWith(
      "/api/content/audiobook/book%20one/transcribe?track=2",
      {
        force: true,
        remote_url: "http://worker/api/transcribe",
      },
    );
  });
});
