import { beforeEach, describe, expect, it, vi } from "vitest";

interface FakeAudioBufferRecord {
  channels: number;
  length: number;
  sampleRate: number;
  samples: Float32Array | null;
}

interface FakeQueueRecord {
  clearBuffers: ReturnType<typeof vi.fn>;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  enqueueBuffer: ReturnType<typeof vi.fn>;
  onBufferEnded:
    | ((event: { bufferId: string; isLastBufferInQueue: boolean }) => void)
    | null;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

interface FakeContextRecord {
  buffers: FakeAudioBufferRecord[];
  close: ReturnType<typeof vi.fn>;
  destination: object;
  options: { sampleRate?: number } | undefined;
  queue: FakeQueueRecord;
  resume: ReturnType<typeof vi.fn>;
  state: "running" | "closed";
}

const native = vi.hoisted(() => ({
  contexts: [] as FakeContextRecord[],
  observeAudioInterruptions: vi.fn(),
}));

vi.mock("react-native-audio-api", () => {
  class FakeAudioContext {
    readonly destination = {};
    readonly buffers: FakeAudioBufferRecord[] = [];
    readonly options: { sampleRate?: number } | undefined;
    readonly queue: FakeQueueRecord;
    state: "running" | "closed" = "running";
    private nextBufferId = 0;

    constructor(options?: { sampleRate?: number }) {
      this.options = options;
      this.queue = {
        clearBuffers: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        enqueueBuffer: vi.fn(() => `buffer-${++this.nextBufferId}`),
        onBufferEnded: null,
        start: vi.fn(),
        stop: vi.fn(),
      };
      native.contexts.push(this);
    }

    createBufferQueueSource() {
      return this.queue;
    }

    createBuffer(channels: number, length: number, sampleRate: number) {
      const record: FakeAudioBufferRecord = {
        channels,
        length,
        sampleRate,
        samples: null,
      };
      this.buffers.push(record);
      return {
        copyToChannel: (samples: Float32Array) => {
          record.samples = samples.slice();
        },
      };
    }

    resume = vi.fn(async () => undefined);
    close = vi.fn(async () => {
      this.state = "closed";
    });
  }

  return {
    AudioContext: FakeAudioContext,
    AudioManager: {
      observeAudioInterruptions: native.observeAudioInterruptions,
    },
  };
});

import {
  RnaaRealtimeVoiceAudioSession,
  convertPcm16LeToFloat32,
} from "./RnaaRealtimeVoiceAudioSession";

describe("RnaaRealtimeVoiceAudioSession", () => {
  beforeEach(() => {
    native.contexts.length = 0;
    native.observeAudioInterruptions.mockReset();
  });

  it("converts little-endian PCM16 to normalized Float32", () => {
    const pcm = new ArrayBuffer(6);
    const view = new DataView(pcm);
    view.setInt16(0, -32768, true);
    view.setInt16(2, 0, true);
    view.setInt16(4, 32767, true);

    expect(Array.from(convertPcm16LeToFloat32(pcm))).toEqual([
      -1,
      0,
      32767 / 32768,
    ]);
    expect(convertPcm16LeToFloat32(new ArrayBuffer(3))).toHaveLength(0);
  });

  it("queues canonical buffers in order and reports actual queue drain", async () => {
    const onPlaybackChange = vi.fn();
    const session = new RnaaRealtimeVoiceAudioSession({ onPlaybackChange });

    await session.prepare();
    await session.prepare();
    const context = native.contexts[0];
    const frame = new Uint8Array([0, 128, 255, 127]).buffer;

    session.enqueueOutput(frame);
    session.enqueueOutput(frame);

    expect(native.contexts).toHaveLength(1);
    expect(context.options).toEqual({ sampleRate: 24_000 });
    expect(context.resume).toHaveBeenCalledTimes(1);
    expect(context.queue.connect).toHaveBeenCalledWith(context.destination);
    expect(context.queue.start).toHaveBeenCalledOnce();
    expect(context.queue.start).toHaveBeenCalledWith(0, 0);
    expect(context.queue.enqueueBuffer).toHaveBeenCalledTimes(2);
    expect(context.buffers).toHaveLength(2);
    expect(context.buffers[0]).toMatchObject({
      channels: 1,
      length: 2,
      sampleRate: 24_000,
    });
    expect(Array.from(context.buffers[0].samples ?? [])).toEqual([
      -1,
      32767 / 32768,
    ]);
    expect(onPlaybackChange).toHaveBeenCalledTimes(1);
    expect(onPlaybackChange).toHaveBeenLastCalledWith(true);

    context.queue.onBufferEnded?.({
      bufferId: "buffer-1",
      isLastBufferInQueue: false,
    });
    expect(onPlaybackChange).toHaveBeenCalledTimes(1);

    context.queue.onBufferEnded?.({
      bufferId: "buffer-2",
      isLastBufferInQueue: true,
    });
    expect(onPlaybackChange).toHaveBeenLastCalledWith(false);
  });

  it("clears immediately, accepts later output, and closes idempotently", async () => {
    const onPlaybackChange = vi.fn();
    const onError = vi.fn();
    const session = new RnaaRealtimeVoiceAudioSession({
      onError,
      onPlaybackChange,
    });
    const frame = new Uint8Array([1, 0]).buffer;

    await session.prepare();
    const context = native.contexts[0];
    session.enqueueOutput(frame);
    session.clearOutput();
    session.enqueueOutput(frame);

    expect(context.queue.clearBuffers).toHaveBeenCalledTimes(1);
    expect(onPlaybackChange.mock.calls).toEqual([[true], [false], [true]]);

    const lateCallback = context.queue.onBufferEnded;
    await session.close();
    await session.close();
    lateCallback?.({ bufferId: "buffer-2", isLastBufferInQueue: true });
    session.enqueueOutput(frame);

    expect(context.queue.stop).toHaveBeenCalledTimes(1);
    expect(context.queue.disconnect).toHaveBeenCalledTimes(1);
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(native.observeAudioInterruptions.mock.calls).toEqual([
      ["gainTransient"],
      [false],
    ]);
    expect(onPlaybackChange).toHaveBeenLastCalledWith(false);
    expect(onError).not.toHaveBeenCalled();
  });

  it("reports use before prepare and does not queue malformed PCM", async () => {
    const onError = vi.fn();
    const session = new RnaaRealtimeVoiceAudioSession({ onError });

    session.enqueueOutput(new ArrayBuffer(2));
    await session.prepare();
    session.enqueueOutput(new ArrayBuffer(1));

    expect(onError).toHaveBeenCalledWith(
      new Error("The RNAA output session is not prepared."),
    );
    expect(native.contexts[0].queue.enqueueBuffer).not.toHaveBeenCalled();
    await expect(session.startCapture()).rejects.toThrow("does not support");
  });
});
