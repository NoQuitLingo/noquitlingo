import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(async () => ({ status: "pending" })),
  apiPut: vi.fn(),
  desktopLocalAudiobookSharesActiveBackend: vi.fn(),
  tryGetDesktopLocalAudiobookBundle: vi.fn(),
  tryGetDesktopLocalAudiobookCatalogSnapshot: vi.fn(),
}));

vi.mock("./auth", () => ({
  apiGet: mocks.apiGet,
  apiPost: mocks.apiPost,
  apiPut: mocks.apiPut,
}));

vi.mock("./audiobookLocalContent", () => ({
  desktopLocalAudiobookSharesActiveBackend:
    mocks.desktopLocalAudiobookSharesActiveBackend,
  tryGetDesktopLocalAudiobookBundle: mocks.tryGetDesktopLocalAudiobookBundle,
  tryGetDesktopLocalAudiobookCatalogSnapshot:
    mocks.tryGetDesktopLocalAudiobookCatalogSnapshot,
}));

import {
  buildAudiobookPlaybackPath,
  buildAudiobookSourceId,
  getAudiobook,
  getAudiobookProgress,
  listAudiobooks,
  saveAudiobookProgress,
  transcribeAudiobook,
} from "./audiobook";

describe("audiobook api", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.desktopLocalAudiobookSharesActiveBackend.mockResolvedValue(false);
    mocks.tryGetDesktopLocalAudiobookBundle.mockResolvedValue(null);
    mocks.tryGetDesktopLocalAudiobookCatalogSnapshot.mockResolvedValue(null);
  });

  it("unions independent Desktop and remote catalogs without conflating equal folder IDs", async () => {
    mocks.tryGetDesktopLocalAudiobookCatalogSnapshot.mockResolvedValue({
      catalog: [
        { id: "same-folder", title: "Device edition" },
        { id: "device-only", title: "Device only" },
      ],
      sharesActiveBackend: false,
    });
    mocks.apiGet.mockResolvedValue([
      { id: "same-folder", title: "Cloud edition" },
      { id: "cloud-only", title: "Cloud only" },
    ]);

    const catalog = await listAudiobooks();

    expect(catalog).toMatchObject([
      {
        id: "same-folder",
        title: "Device edition",
        origin: "local",
        availability: ["local"],
      },
      {
        id: "device-only",
        origin: "local",
        availability: ["local"],
      },
      {
        id: "same-folder",
        title: "Cloud edition",
        origin: "remote",
        availability: ["remote"],
      },
      {
        id: "cloud-only",
        origin: "remote",
        availability: ["remote"],
      },
    ]);
    expect(new Set(catalog.map((item) => item.catalog_key)).size).toBe(4);
    expect(mocks.apiGet).toHaveBeenCalledWith("/api/content/audiobook/");
  });

  it("merges a mirrored item only when both planes declare the same canonical identity", async () => {
    mocks.tryGetDesktopLocalAudiobookCatalogSnapshot.mockResolvedValue({
      catalog: [
        {
          id: "shared-book",
          canonical_id: "urn:isbn:9780000000001",
          title: "Local copy",
          track_count: 1,
        },
      ],
      sharesActiveBackend: false,
    });
    mocks.apiGet.mockResolvedValue([
      {
        id: "shared-book",
        canonical_id: "urn:isbn:9780000000001",
        title: "Cloud copy",
        track_count: 1,
      },
    ]);

    await expect(listAudiobooks()).resolves.toMatchObject([
      {
        id: "shared-book",
        title: "Local copy",
        origin: "auto",
        availability: ["local", "remote"],
      },
    ]);
  });

  it("keeps canonical matches separate when their track contracts differ", async () => {
    mocks.tryGetDesktopLocalAudiobookCatalogSnapshot.mockResolvedValue({
      catalog: [
        {
          id: "shared-book",
          canonical_id: "urn:isbn:9780000000001",
          title: "One-file edition",
          track_count: 1,
        },
      ],
      sharesActiveBackend: false,
    });
    mocks.apiGet.mockResolvedValue([
      {
        id: "shared-book",
        canonical_id: "urn:isbn:9780000000001",
        title: "Chapter edition",
        track_count: 12,
      },
    ]);

    const catalog = await listAudiobooks();

    expect(catalog).toHaveLength(2);
    expect(catalog.map((item) => item.origin)).toEqual(["local", "remote"]);
  });

  it("keeps the successful catalog when either content plane is unavailable", async () => {
    const localCatalog = [{ id: "device-only", title: "Device only" }];
    mocks.tryGetDesktopLocalAudiobookCatalogSnapshot.mockResolvedValue({
      catalog: localCatalog,
      sharesActiveBackend: false,
    });
    mocks.apiGet.mockRejectedValue(new Error("cloud offline"));

    await expect(listAudiobooks()).resolves.toMatchObject([
      { id: "device-only", origin: "local" },
    ]);

    mocks.tryGetDesktopLocalAudiobookCatalogSnapshot.mockResolvedValue(null);
    mocks.apiGet.mockResolvedValue([{ id: "cloud-only", title: "Cloud only" }]);

    await expect(listAudiobooks()).resolves.toMatchObject([
      { id: "cloud-only", origin: "remote" },
    ]);
  });

  it("uses the authenticated catalog on the shared Desktop backend without duplicating operator books", async () => {
    mocks.desktopLocalAudiobookSharesActiveBackend.mockResolvedValue(true);
    mocks.tryGetDesktopLocalAudiobookCatalogSnapshot.mockResolvedValue({
      catalog: [{ id: "device-book", title: "Device book" }],
      sharesActiveBackend: true,
    });
    mocks.apiGet.mockResolvedValue([
      { id: "device-book", title: "Device book" },
      { id: "managed-book", title: "Managed book", managed: true },
    ]);

    await expect(listAudiobooks()).resolves.toMatchObject([
      {
        id: "device-book",
        origin: "auto",
        availability: ["local"],
      },
      {
        id: "managed-book",
        origin: "remote",
        availability: ["remote"],
      },
    ]);
    expect(mocks.apiGet).toHaveBeenCalledExactlyOnceWith(
      "/api/content/audiobook/",
    );
  });

  it("honors explicit local and remote bundle selection", async () => {
    const localBundle = {
      id: "audiobook:The Corroding:2",
      audio_url:
        "http://127.0.0.1:8000/api/content/audiobook/The%20Corroding/audio?track=2",
    };
    mocks.tryGetDesktopLocalAudiobookBundle.mockResolvedValue(localBundle);

    await expect(getAudiobook("The Corroding", 2, "local")).resolves.toBe(
      localBundle,
    );
    expect(mocks.apiGet).not.toHaveBeenCalled();

    mocks.apiGet.mockResolvedValue({ id: "audiobook:The Corroding:2" });
    await getAudiobook("The Corroding", 2, "remote");
    expect(mocks.tryGetDesktopLocalAudiobookBundle).toHaveBeenCalledTimes(1);
    expect(mocks.apiGet).toHaveBeenCalledWith(
      "/api/content/audiobook/The%20Corroding?track=2",
    );
  });

  it("does not silently open a same-ID remote book after an explicit local miss", async () => {
    mocks.apiGet.mockResolvedValue({ id: "remote-shadow" });

    await expect(getAudiobook("same-id", 0, "local")).rejects.toThrow(
      "no longer available on this device",
    );
    expect(mocks.apiGet).not.toHaveBeenCalled();
  });

  it("scopes progress by media origin on the active account backend", async () => {
    mocks.apiGet.mockResolvedValue({ position_seconds: 42 });
    mocks.apiPut.mockResolvedValue({ success: true });

    await getAudiobookProgress("The Corroding", "local");
    await saveAudiobookProgress(
      "The Corroding",
      { position_seconds: 43 },
      "remote",
    );

    expect(mocks.apiGet).toHaveBeenCalledWith(
      "/api/content/audiobook/The%20Corroding/progress?origin=local",
      undefined,
    );
    expect(mocks.apiPut).toHaveBeenCalledWith(
      "/api/content/audiobook/The%20Corroding/progress?origin=remote",
      { position_seconds: 43 },
    );
  });

  it("keeps device-local learning identities separate from remote source IDs", () => {
    expect(buildAudiobookSourceId("same-book", 2, "remote")).toBe(
      "audiobook:same-book:2",
    );
    expect(buildAudiobookSourceId("same-book", 2, "local")).toBe(
      "audiobook:%40device-local%2Fsame-book:2",
    );
  });

  it("retains origin in casual and timeline routes", () => {
    expect(buildAudiobookPlaybackPath("book one", "local", "casual")).toBe(
      "/audiobook/book%20one?origin=local",
    );
    expect(
      buildAudiobookPlaybackPath("book one", "remote", "timeline", 3),
    ).toBe("/player/audiobook/book%20one?origin=remote&track=3");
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
