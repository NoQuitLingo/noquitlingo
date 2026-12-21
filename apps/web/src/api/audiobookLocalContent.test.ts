import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  getDesktopRuntimeInfo,
  isDesktopRuntime,
} from "../utils/desktopBridge";
import { apiGet, getAuthBaseUrl } from "./auth";
import { listAudiobooks } from "./audiobook";
import {
  desktopLocalAudiobookSharesActiveBackend,
  tryGetDesktopLocalAudiobookBundle,
  tryGetDesktopLocalAudiobookCatalog,
  tryGetDesktopLocalAudiobookCatalogSnapshot,
} from "./audiobookLocalContent";

vi.mock("../utils/desktopBridge", () => ({
  getDesktopRuntimeInfo: vi.fn(),
  isDesktopRuntime: vi.fn(),
}));
vi.mock("./auth", () => ({
  apiGet: vi.fn(),
  getAuthBaseUrl: vi.fn(),
}));

describe("desktop local audiobook content", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(getAuthBaseUrl).mockReturnValue("https://cloud.example.test");
    vi.mocked(getDesktopRuntimeInfo).mockResolvedValue({
      platform: "win32",
      appVersion: "0.0.0-test",
      desktopRuntimeMode: "cloud",
      cloudSyncEnabled: true,
      localMergeRequired: false,
      recoveryFallback: false,
      backendMode: "external",
      backendBaseUrl: "https://cloud.example.test",
      backendIsLocal: false,
      localContentBaseUrl: "http://127.0.0.1:8000",
      contentRoot: "D:\\Content",
      dictionaryMode: "off",
      dictionaryBaseUrl: "",
      dictionaryIsLocal: false,
      appUrl: "http://127.0.0.1:5173",
      logPath: "D:\\Logs\\desktop.log",
    });
  });

  it.each([
    ["cloud", "sidecar"],
    ["self-hosted", "managed"],
  ] as const)(
    "uses the %s account catalog without probing the owned %s",
    async (desktopRuntimeMode, backendMode) => {
      const runtime = await getDesktopRuntimeInfo();
      vi.mocked(getDesktopRuntimeInfo).mockResolvedValue({
        ...runtime!,
        desktopRuntimeMode,
        backendMode,
      });
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      vi.mocked(apiGet).mockResolvedValueOnce({
        items: [{ id: "account-book", source_kind: "operator" }],
      });

      await expect(listAudiobooks()).resolves.toMatchObject([
        { id: "account-book", origin: "remote" },
      ]);
      expect(apiGet).toHaveBeenCalledExactlyOnceWith(
        "/api/content/audiobook/library?limit=200&offset=0",
      );
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("keeps a selected loopback account authoritative even when its library fails", async () => {
    const runtime = await getDesktopRuntimeInfo();
    vi.mocked(getDesktopRuntimeInfo).mockResolvedValue({
      ...runtime!,
      desktopRuntimeMode: "self-hosted",
      backendMode: "managed",
    });
    vi.mocked(getAuthBaseUrl).mockReturnValue("http://127.0.0.1:8000");
    const failure = new Error("HTTP 500");
    vi.mocked(apiGet).mockRejectedValueOnce(failure);
    const fetchMock = vi.fn(async () => new Response("[]"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(desktopLocalAudiobookSharesActiveBackend()).resolves.toBe(
      true,
    );
    await expect(listAudiobooks()).rejects.toBe(failure);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not contact a loopback fallback when Desktop disables its backend", async () => {
    const runtime = await getDesktopRuntimeInfo();
    vi.mocked(getDesktopRuntimeInfo).mockResolvedValue({
      ...runtime!,
      backendMode: "off",
      backendBaseUrl: "http://127.0.0.1:8000",
      localContentBaseUrl: undefined,
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      tryGetDesktopLocalAudiobookCatalog("/api/content/audiobook/"),
    ).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("loads a bundle from the explicit local content plane and localizes audio", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: "audiobook:The Corroding:3",
            source_type: "audiobook",
            audio_url:
              "/api/content/audiobook/The%20Corroding/audio?track=3#t=120,180",
            metadata: { track_index: 3 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const bundle = await tryGetDesktopLocalAudiobookBundle<{
      audio_url: string;
    }>("/api/content/audiobook/The%20Corroding?track=3");

    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:8000/api/content/audiobook/The%20Corroding?track=3",
      expect.objectContaining({
        cache: "no-store",
        credentials: "omit",
      }),
    );
    expect(bundle?.audio_url).toBe(
      "http://127.0.0.1:8000/api/content/audiobook/The%20Corroding/audio?track=3#t=120,180",
    );
  });

  it("localizes catalog cover paths without rewriting external artwork", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify([
              {
                id: "local-cover",
                cover_image_url: "/api/content/audiobook/local-cover/cover",
              },
              {
                id: "external-cover",
                cover_image_url: "https://images.example.test/cover.jpg",
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );

    const catalog = await tryGetDesktopLocalAudiobookCatalog<
      Array<{ id: string; cover_image_url: string }>
    >("/api/content/audiobook/");

    expect(catalog).toEqual([
      {
        id: "local-cover",
        cover_image_url:
          "http://127.0.0.1:8000/api/content/audiobook/local-cover/cover",
      },
      {
        id: "external-cover",
        cover_image_url: "https://images.example.test/cover.jpg",
      },
    ]);
  });

  it("reports whether the local content plane is distinct from the active backend", async () => {
    await expect(desktopLocalAudiobookSharesActiveBackend()).resolves.toBe(
      false,
    );

    vi.mocked(getAuthBaseUrl).mockReturnValue("http://127.0.0.1:8000");
    vi.mocked(getDesktopRuntimeInfo).mockResolvedValue({
      platform: "win32",
      appVersion: "0.0.0-test",
      desktopRuntimeMode: "local-only",
      cloudSyncEnabled: false,
      localMergeRequired: false,
      recoveryFallback: false,
      backendMode: "sidecar",
      backendBaseUrl: "http://127.0.0.1:8000",
      backendIsLocal: true,
      localContentBaseUrl: "http://127.0.0.1:8000",
      dictionaryMode: "off",
      dictionaryBaseUrl: "",
      dictionaryIsLocal: false,
      appUrl: "http://127.0.0.1:5173",
      logPath: "D:\\Logs\\desktop.log",
    });

    await expect(desktopLocalAudiobookSharesActiveBackend()).resolves.toBe(
      true,
    );
  });

  it("uses the active account backend when the shell backend is local", async () => {
    vi.mocked(getDesktopRuntimeInfo).mockResolvedValue({
      platform: "win32",
      appVersion: "0.0.0-test",
      desktopRuntimeMode: "local-only",
      cloudSyncEnabled: false,
      localMergeRequired: false,
      recoveryFallback: false,
      backendMode: "external",
      backendBaseUrl: "http://127.0.0.1:8000",
      backendIsLocal: true,
      localContentBaseUrl: "http://127.0.0.1:8000",
      dictionaryMode: "off",
      dictionaryBaseUrl: "",
      dictionaryIsLocal: false,
      appUrl: "http://127.0.0.1:5173",
      logPath: "D:\\Logs\\desktop.log",
    });
    vi.mocked(getAuthBaseUrl).mockReturnValue("https://cloud.example.test");

    await expect(desktopLocalAudiobookSharesActiveBackend()).resolves.toBe(
      false,
    );
  });

  it("returns catalog provenance with the localized snapshot", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify([
              {
                id: "local-book",
                cover_image_url: "/api/content/audiobook/local-book/cover",
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );

    await expect(
      tryGetDesktopLocalAudiobookCatalogSnapshot<
        Array<{ id: string; cover_image_url: string }>
      >("/api/content/audiobook/"),
    ).resolves.toEqual({
      catalog: [
        {
          id: "local-book",
          cover_image_url:
            "http://127.0.0.1:8000/api/content/audiobook/local-book/cover",
        },
      ],
      sharesActiveBackend: false,
    });
  });

  it("uses the legacy loopback backend field for older Desktop shells", async () => {
    vi.mocked(getDesktopRuntimeInfo).mockResolvedValue({
      platform: "win32",
      appVersion: "0.0.0-test",
      desktopRuntimeMode: "local-only",
      cloudSyncEnabled: false,
      localMergeRequired: false,
      recoveryFallback: false,
      backendMode: "sidecar",
      backendBaseUrl: "http://localhost:8765",
      backendIsLocal: true,
      dictionaryMode: "off",
      dictionaryBaseUrl: "",
      dictionaryIsLocal: false,
      appUrl: "http://127.0.0.1:8000",
      logPath: "D:\\Logs\\desktop.log",
    });
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await tryGetDesktopLocalAudiobookCatalog("/api/content/audiobook/");

    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:8765/api/content/audiobook/",
      expect.any(Object),
    );
  });

  it("does not treat a remote backend as the local content plane", async () => {
    vi.mocked(getDesktopRuntimeInfo).mockResolvedValue({
      platform: "win32",
      appVersion: "0.0.0-test",
      desktopRuntimeMode: "cloud",
      cloudSyncEnabled: true,
      localMergeRequired: false,
      recoveryFallback: false,
      backendMode: "external",
      backendBaseUrl: "https://cloud.example.test",
      backendIsLocal: false,
      dictionaryMode: "off",
      dictionaryBaseUrl: "",
      dictionaryIsLocal: false,
      appUrl: "http://127.0.0.1:5173",
      logPath: "D:\\Logs\\desktop.log",
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await tryGetDesktopLocalAudiobookCatalog(
      "/api/content/audiobook/",
    );

    expect(result).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not intercept audiobook requests outside Desktop", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(false);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await tryGetDesktopLocalAudiobookBundle(
      "/api/content/audiobook/book?track=0",
    );

    expect(result).toBeNull();
    expect(getDesktopRuntimeInfo).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects paths that escape the local audiobook endpoint", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await tryGetDesktopLocalAudiobookBundle(
      "https://example.test/api/content/audiobook/book",
    );

    expect(result).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns null on a local miss so callers can use the remote fallback", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 404 })),
    );

    await expect(
      tryGetDesktopLocalAudiobookBundle(
        "/api/content/audiobook/missing?track=0",
      ),
    ).resolves.toBeNull();
  });
});
