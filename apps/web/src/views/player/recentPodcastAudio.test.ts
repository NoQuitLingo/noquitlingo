// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import {
  RecentPodcastAudio,
  type RecentPodcastWindow,
} from "./recentPodcastAudio";
import { useRecentPodcastAudio } from "./useRecentPodcastAudio";
import { runInNewContext } from "node:vm";
import source from "./recentPodcastAudio.worklet.js?raw";

function worklet() {
  const messages: Array<Record<string, any>> = [];
  let Processor: any;
  const globals = {
    sampleRate: 100,
    currentFrame: 0,
    Float32Array,
    AudioWorkletProcessor: class {
      port = {
        onmessage: (_event: any) => {},
        postMessage: (message: any) => messages.push(message),
      };
    },
    registerProcessor: (_name: string, value: any) => {
      Processor = value;
    },
  };
  runInNewContext(source, globals);
  const processor = new Processor();
  const send = (data: any) => processor.port.onmessage({ data });
  const feed = (first: number, end: number) => {
    for (let frame = first; frame < end; frame += 100) {
      globals.currentFrame = frame;
      processor.process([
        [Float32Array.from({ length: 100 }, (_, index) => frame + index)],
      ]);
    }
  };
  send({ type: "reset", epoch: 1, active: true, rate: 1 });
  return { messages, send, feed };
}

describe("recent podcast source lifetime", () => {
  beforeEach(() => {
    const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });
    vi.stubGlobal(
      "AudioContext",
      class {
        audioWorklet = { addModule: async () => undefined };
        destination = {};
        createMediaElementSource = node;
        close = async () => undefined;
      },
    );
    vi.stubGlobal(
      "AudioWorkletNode",
      class {
        port = { postMessage: vi.fn(), onmessage: null };
        connect = vi.fn();
        disconnect = vi.fn();
      },
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it("offers capture only after the worklet initializes and while enabled", async () => {
    const audioRef = { current: document.createElement("audio") };
    const { result, rerender } = renderHook(
      ({ enabled }) => useRecentPodcastAudio(audioRef, enabled),
      { initialProps: { enabled: true } },
    );

    expect(result.current.available).toBe(false);
    await waitFor(() => expect(result.current.available).toBe(true));
    rerender({ enabled: false });
    expect(result.current.available).toBe(false);
  });

  it("keeps a correction across seeks but retires it on reload or transport failure", async () => {
    for (const event of ["loadstart", "emptied", "error"]) {
      const audio = document.createElement("audio");
      const capture = new RecentPodcastAudio(audio);
      await capture.ready;
      const window = { sourceEpoch: 0 } as RecentPodcastWindow;
      audio.dispatchEvent(new Event("seeking"));
      audio.dispatchEvent(new Event("seeked"));
      expect(capture.isSameSource(window)).toBe(true);
      audio.dispatchEvent(new Event(event));
      expect(capture.isSameSource(window)).toBe(false);
      capture.dispose();
    }
  });
});

describe("recent podcast worklet", () => {
  it("keeps bounded history and trims decoded future samples at the requested playhead", () => {
    const { feed, send, messages } = worklet();
    feed(0, 4000);
    send({ type: "snapshot", id: 1, epoch: 1, endFrame: 3900, frames: 3000 });
    const result = messages.at(-1)!;
    const samples = new Float32Array(result.pcm);
    expect(samples.length).toBe(3000);
    expect(samples[0]).toBe(900);
    expect(samples.at(-1)).toBe(3899);
    send({ type: "snapshot", id: 2, epoch: 1, endFrame: 3400, frames: 3000 });
    expect(messages.at(-1)?.unavailable).toBe(true);
  });

  it("does not stitch across a clock gap or a seek/source epoch", () => {
    const { feed, send, messages } = worklet();
    feed(0, 2000);
    feed(2100, 2200);
    expect(messages.at(-1)?.type).toBe("gap");
    send({ type: "snapshot", id: 1, epoch: 1, endFrame: 2200, frames: 1500 });
    expect(messages.at(-1)?.unavailable).toBe(true);
    send({ type: "reset", epoch: 2, active: true, rate: 1 });
    feed(2200, 4000);
    send({ type: "snapshot", id: 2, epoch: 1, endFrame: 3900, frames: 1500 });
    expect(messages.at(-1)?.unavailable).toBe(true);
    send({ type: "snapshot", id: 3, epoch: 2, endFrame: 3900, frames: 1500 });
    expect(new Float32Array(messages.at(-1)!.pcm)[0]).toBe(2400);
  });

  it("preserves paused history rather than replacing it with silence", () => {
    const { feed, send, messages } = worklet();
    feed(0, 2000);
    send({ type: "pause" });
    feed(2000, 6000);
    send({ type: "snapshot", id: 1, epoch: 1, endFrame: 2000, frames: 1500 });
    expect(new Float32Array(messages.at(-1)!.pcm)[0]).toBe(500);
  });
});
