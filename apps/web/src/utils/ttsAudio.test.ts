import { beforeEach, describe, expect, it, vi } from "vitest";

const { authFetchMock, desktopBridgeMock } = vi.hoisted(() => ({
  authFetchMock: vi.fn(),
  desktopBridgeMock: {
    isDesktopRuntime: vi.fn(),
    loadDesktopSettingsSnapshot: vi.fn(),
    getDesktopRuntimeInfo: vi.fn(),
  },
}));

vi.mock("../api/auth", () => ({
  authFetch: authFetchMock,
}));

vi.mock("./desktopBridge", () => desktopBridgeMock);

import { playAuthenticatedTts, stopAndReleaseTts } from "./ttsAudio";

class MockAudio {
  src: string;
  playbackRate = 1;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  pause = vi.fn();
  play = vi.fn(async () => {});

  constructor(src: string) {
    this.src = src;
  }
}

describe("ttsAudio", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    desktopBridgeMock.isDesktopRuntime.mockReturnValue(false);
    desktopBridgeMock.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "cloud",
    });
    desktopBridgeMock.getDesktopRuntimeInfo.mockResolvedValue({
      backendMode: "external",
      backendBaseUrl: "https://api.example.com",
    });

    Object.defineProperty(globalThis, "URL", {
      configurable: true,
      value: {
        createObjectURL: vi.fn(() => "blob:tts-audio"),
        revokeObjectURL: vi.fn(),
      },
    });

    Object.defineProperty(globalThis, "Audio", {
      configurable: true,
      value: MockAudio,
    });
  });

  it("fetches TTS with auth and plays returned audio blob", async () => {
    authFetchMock.mockResolvedValue({
      ok: true,
      blob: async () => new Blob(["audio"]),
    });

    const handle = await playAuthenticatedTts("ecommerce");

    expect(authFetchMock).toHaveBeenCalledWith("/api/tts?text=ecommerce");
    expect(handle.audio.play).toHaveBeenCalledTimes(1);
    expect(handle.objectUrl).toBe("blob:tts-audio");
  });

  it("calls the active backend TTS endpoint in Desktop Local-Only mode", async () => {
    desktopBridgeMock.isDesktopRuntime.mockReturnValue(true);
    desktopBridgeMock.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "local-only",
    });
    desktopBridgeMock.getDesktopRuntimeInfo.mockResolvedValue({
      backendMode: "sidecar",
      backendBaseUrl: "http://127.0.0.1:8000",
    });
    authFetchMock.mockResolvedValue({
      ok: true,
      blob: async () => new Blob(["audio"]),
    });

    await playAuthenticatedTts("local only");

    expect(authFetchMock).toHaveBeenCalledWith("/api/tts?text=local%20only");
  });

  it("does not block TTS when stale Local-Only settings are backed by an external Desktop backend", async () => {
    desktopBridgeMock.isDesktopRuntime.mockReturnValue(true);
    desktopBridgeMock.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "local-only",
    });
    desktopBridgeMock.getDesktopRuntimeInfo.mockResolvedValue({
      backendMode: "external",
      backendBaseUrl: "https://api.example.com",
    });
    authFetchMock.mockResolvedValue({
      ok: true,
      blob: async () => new Blob(["audio"]),
    });

    await playAuthenticatedTts("production backend");

    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/tts?text=production%20backend",
    );
  });

  it("throws on non-ok TTS response and revokes object URL", async () => {
    authFetchMock.mockResolvedValue({
      ok: false,
      status: 401,
    });

    await expect(playAuthenticatedTts("blocked")).rejects.toThrow(
      "TTS request failed (401)",
    );

    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("stops previous playback and revokes object url", () => {
    const previous = {
      audio: new MockAudio("blob:old"),
      objectUrl: "blob:old",
      release: vi.fn(() => {
        URL.revokeObjectURL("blob:old");
      }),
    } as unknown as NonNullable<Parameters<typeof stopAndReleaseTts>[0]>;

    stopAndReleaseTts(previous);

    expect(previous.audio.pause).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:old");
    expect(previous.release).toHaveBeenCalledTimes(1);
  });
});
