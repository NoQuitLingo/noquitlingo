import { beforeEach, describe, expect, it, vi } from "vitest";

const { authFetchMock } = vi.hoisted(() => ({
  authFetchMock: vi.fn(),
}));

vi.mock("../api/auth", () => ({
  authFetch: authFetchMock,
}));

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
