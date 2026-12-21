import { describe, expect, it, vi } from "vitest";

import { Pcm16StreamPlayer } from "./interactive-tts-audio";

class FakeSource {
  buffer: AudioBuffer | null = null;
  onended: (() => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}

function createFakeAudioContext() {
  const sources: FakeSource[] = [];
  const sampleArrays: Float32Array[] = [];
  const context = {
    state: "suspended",
    currentTime: 2,
    destination: {},
    resume: vi.fn(async () => {
      context.state = "running";
    }),
    close: vi.fn(async () => {
      context.state = "closed";
    }),
    createBuffer: vi.fn((_channels: number, length: number, rate: number) => {
      const samples = new Float32Array(length);
      sampleArrays.push(samples);
      return {
        duration: length / rate,
        getChannelData: () => samples,
      } as unknown as AudioBuffer;
    }),
    createBufferSource: vi.fn(() => {
      const source = new FakeSource();
      sources.push(source);
      return source as unknown as AudioBufferSourceNode;
    }),
  };
  return {
    context: context as unknown as AudioContext,
    rawContext: context,
    sources,
    sampleArrays,
  };
}

describe("Pcm16StreamPlayer", () => {
  it("decodes little-endian PCM and schedules contiguous 24 kHz buffers", async () => {
    const fake = createFakeAudioContext();
    const player = new Pcm16StreamPlayer(() => fake.context);
    await player.resume();

    player.enqueue(new Uint8Array([0x00, 0x80, 0xff, 0x7f]).buffer);
    player.enqueue(new Uint8Array([0x00, 0x00, 0x00, 0x40]).buffer);

    expect(fake.rawContext.resume).toHaveBeenCalledTimes(1);
    expect(Array.from(fake.sampleArrays[0])).toEqual([-1, 32767 / 32768]);
    expect(Array.from(fake.sampleArrays[1])).toEqual([0, 0.5]);
    expect(fake.sources[0].start).toHaveBeenCalledWith(2);
    expect(fake.sources[1].start).toHaveBeenCalledWith(2 + 2 / 24000);
  });

  it("ignores late PCM and stale completions after interrupting a tracked reply", () => {
    const fake = createFakeAudioContext();
    const player = new Pcm16StreamPlayer(() => fake.context);
    const drained = vi.fn();
    const edges: boolean[] = [];
    const unsubscribe = player.subscribePlaying(() =>
      edges.push(player.playing),
    );
    const pcm = new Int16Array(2400).buffer;
    player.beginPlaybackItem("first", drained);
    player.enqueue(pcm);
    const lateEnd = fake.sources[0].onended!;
    fake.rawContext.currentTime += 0.04;
    expect(player.interruptPlayback()).toEqual([{ id: "first", playedMs: 40 }]);
    player.enqueue(pcm);
    expect(player.playing).toBe(false);

    player.beginPlaybackItem("next", drained);
    player.enqueue(pcm);
    player.finish();
    lateEnd();
    expect(player.playing).toBe(true);
    expect(drained).not.toHaveBeenCalled();
    fake.sources[1].onended!();
    expect(drained).toHaveBeenCalledWith("next", 100);
    expect(edges).toEqual([true, false, true, false]);
    unsubscribe();
  });

  it("immediately stops every scheduled source on interruption", async () => {
    const fake = createFakeAudioContext();
    const player = new Pcm16StreamPlayer(() => fake.context);
    await player.resume();
    player.enqueue(new Uint8Array([1, 0, 2, 0]).buffer);
    player.enqueue(new Uint8Array([3, 0, 4, 0]).buffer);

    player.stop();

    expect(fake.sources[0].stop).toHaveBeenCalledTimes(1);
    expect(fake.sources[1].stop).toHaveBeenCalledTimes(1);
    expect(fake.sources[0].disconnect).toHaveBeenCalledTimes(1);
    expect(fake.sources[1].disconnect).toHaveBeenCalledTimes(1);

    await player.close();
    expect(fake.rawContext.close).toHaveBeenCalledTimes(1);
  });
});
