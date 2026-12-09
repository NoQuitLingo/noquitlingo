import { afterEach, expect, it, vi } from "vitest";
import { sampleLocalPodcastClipWaveform } from "./podcastClipWaveform";

afterEach(() => vi.unstubAllGlobals());

it("does not read remote or filesystem audio URLs", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { signal } = new AbortController();

  for (const uri of ["https://publisher.test/audio.m4a", "file:///audio.m4a"]) {
    await expect(
      sampleLocalPodcastClipWaveform(uri, signal),
    ).resolves.toBeUndefined();
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("samples the bounded local lease that feeds the player", async () => {
  const uri = "lumoralingo-media://local/clip";
  const bytes = new Uint8Array([1, 2, 3]);
  const fetch = vi
    .fn()
    .mockResolvedValue(
      new Response(bytes, { headers: { "Content-Length": "3" } }),
    );
  vi.stubGlobal("fetch", fetch);
  class Decoder {
    async decodeAudioData(buffer: ArrayBuffer) {
      expect(new Uint8Array(buffer)).toEqual(bytes);
      return {
        duration: 5,
        getChannelData: () => new Float32Array(64).fill(0.5),
      };
    }
  }
  vi.stubGlobal("OfflineAudioContext", Decoder);
  const { signal } = new AbortController();

  expect(await sampleLocalPodcastClipWaveform(uri, signal)).toEqual(
    Array(64).fill(16),
  );
  expect(fetch).toHaveBeenCalledExactlyOnceWith(uri, { signal });
});
