import type { RecentPodcastReplayAudio } from "@lumoralingo/shared";
import workletUrl from "./recentPodcastAudio.worklet.js?url";
import { getPodcastPlaybackAudioGraph } from "../../context/podcast/podcastPlaybackAudioGraph";

export type RecentPodcastWindow = {
  pcmBase64: string;
  mediaStartSeconds: number;
  mediaEndSeconds: number;
  epoch: number;
  sourceEpoch: number;
  captureStage: "post_speed";
  playbackRate: number;
  replayAudio?: RecentPodcastReplayAudio;
};

type Clock = { media: number; context: number; rate: number };
type WorkletResult = {
  epoch: number;
  endFrame: number;
  pcm: ArrayBuffer;
  unavailable?: boolean;
};

export class RecentPodcastAudio {
  private readonly context: AudioContext;
  private node?: AudioWorkletNode;
  private readonly source: MediaElementAudioSourceNode;
  private epoch = 0;
  private sourceEpoch = 0;
  private blocked = true;
  private enabled = true;
  private pausedClock?: Clock;
  private requestId = 0;
  private disposed = false;
  private readonly pending = new Map<
    number,
    (value: WorkletResult | null) => void
  >();
  private readonly listeners: Array<[string, () => void]> = [];
  readonly ready: Promise<void>;

  constructor(private readonly audio: HTMLAudioElement) {
    const graph = getPodcastPlaybackAudioGraph(audio);
    this.context = graph.context;
    this.source = graph.source;
    this.ready = this.setup();
    this.listen("playing", () => {
      this.blocked = false;
      this.pausedClock = undefined;
      this.reset();
      void this.context.resume().catch(() => undefined);
    });
    this.listen("pause", () => {
      this.pausedClock = this.clock();
      this.node?.port.postMessage({ type: "pause" });
    });
    for (const event of [
      "waiting",
      "seeking",
      "emptied",
      "loadstart",
      "error",
    ]) {
      this.listen(event, () => {
        if (event === "loadstart" || event === "emptied" || event === "error")
          this.sourceEpoch++;
        this.blocked = true;
        this.pausedClock = undefined;
        this.reset();
      });
    }
    this.listen("seeked", () => {
      this.blocked = audio.readyState < 3;
      this.pausedClock = audio.paused ? this.clock() : undefined;
      this.reset();
    });
    this.listen("ratechange", () => {
      this.pausedClock = audio.paused ? this.clock() : undefined;
      this.reset();
    });
  }

  private listen(event: string, handler: () => void) {
    this.audio.addEventListener(event, handler);
    this.listeners.push([event, handler]);
  }

  private clock(): Clock {
    return {
      media: this.audio.currentTime,
      context: this.context.currentTime,
      rate: this.audio.playbackRate,
    };
  }

  private async setup() {
    await this.context.audioWorklet.addModule(workletUrl);
    if (this.disposed) return;
    this.node = new AudioWorkletNode(this.context, "recent-podcast-audio");
    this.node.port.onmessage = ({ data }) => {
      if (data.type === "gap") {
        if (data.epoch === this.epoch) this.reset();
        return;
      }
      this.pending.get(data.id)?.(data);
      this.pending.delete(data.id);
    };
    this.source.connect(this.node);
    this.node.connect(this.context.destination);
    this.blocked = this.audio.readyState < 3;
    this.reset();
    if (!this.audio.paused) await this.context.resume();
  }

  setEnabled(enabled: boolean) {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.reset();
  }

  private reset() {
    this.epoch++;
    for (const resolve of this.pending.values()) resolve(null);
    this.pending.clear();
    this.node?.port.postMessage({
      type: "reset",
      epoch: this.epoch,
      rate: this.audio.playbackRate,
      active: this.enabled && !this.blocked && !this.audio.paused,
    });
  }

  isSameSource(window: RecentPodcastWindow): boolean {
    return !this.disposed && window.sourceEpoch === this.sourceEpoch;
  }

  isCurrent(window: RecentPodcastWindow): boolean {
    return (
      this.enabled &&
      !this.disposed &&
      !this.blocked &&
      window.epoch === this.epoch
    );
  }

  async snapshot(
    seconds: 15 | 30,
    includeReplay = false,
  ): Promise<RecentPodcastWindow | null> {
    await this.ready;
    if (
      !this.enabled ||
      !this.node ||
      this.disposed ||
      this.blocked ||
      this.audio.seeking ||
      this.context.state !== "running"
    )
      return null;
    const clock = this.pausedClock ?? this.clock();
    if (clock.rate < 0.5 || clock.rate > 3) return null;
    const epoch = this.epoch;
    const id = ++this.requestId;
    const result = await new Promise<WorkletResult | null>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(null);
      }, 2000);
      this.pending.set(id, (value) => {
        clearTimeout(timer);
        resolve(value);
      });
      this.node!.port.postMessage({
        type: "snapshot",
        id,
        epoch,
        endFrame: Math.floor(clock.context * this.context.sampleRate),
        frames: Math.round((seconds / clock.rate) * this.context.sampleRate),
      });
    });
    if (
      !result ||
      result.unavailable ||
      result.epoch !== this.epoch ||
      epoch !== this.epoch
    )
      return null;
    const samples = new Float32Array(result.pcm);
    let energy = 0;
    for (const value of samples) energy += value * value;
    if (Math.sqrt(energy / samples.length) < 0.0001) return null;
    const mediaEnd =
      clock.media +
      (result.endFrame / this.context.sampleRate - clock.context) * clock.rate;
    const mediaStart =
      mediaEnd - (samples.length / this.context.sampleRate) * clock.rate;
    if (mediaStart < 0) return null;
    const { sampleRate } = this.context;
    // At another playback rate the post-speed buffer is not 15 seconds long.
    // Keep using the server's tempo-restored WAV rather than replaying that
    // buffer at the wrong duration. Alignment captures never need this copy.
    const replayAudio =
      includeReplay &&
      seconds === 15 &&
      clock.rate === 1 &&
      sampleRate > 16000 &&
      sampleRate <= 96000
        ? {
            pcm16Base64: encodePcm16(samples, sampleRate, sampleRate),
            sampleRate,
            channelCount: 1,
          }
        : undefined;
    return {
      pcmBase64: encodePcm16(samples, sampleRate),
      replayAudio,
      mediaStartSeconds: mediaStart,
      mediaEndSeconds: mediaEnd,
      epoch,
      sourceEpoch: this.sourceEpoch,
      captureStage: "post_speed",
      playbackRate: clock.rate,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.reset();
    for (const [event, handler] of this.listeners)
      this.audio.removeEventListener(event, handler);
    this.node?.disconnect();
    if (this.node) this.source.disconnect(this.node);
    // The shared playback path outlives individual capture/CC consumers.
  }
}

export function encodePcm16(
  samples: Float32Array,
  sampleRate: number,
  outputRate = 16000,
): string {
  const step = sampleRate / outputRate;
  const count = Math.floor(samples.length / step);
  const pcm = new Uint8Array(count * 2);
  const view = new DataView(pcm.buffer);
  for (let index = 0; index < count; index++) {
    const start = index * step,
      end = (index + 1) * step;
    let sum = 0;
    for (
      let frame = Math.floor(start);
      frame < Math.ceil(end) && frame < samples.length;
      frame++
    )
      sum +=
        samples[frame] * (Math.min(end, frame + 1) - Math.max(start, frame));
    view.setInt16(
      index * 2,
      Math.round(Math.max(-1, Math.min(1, sum / step)) * 32767),
      true,
    );
  }
  let text = "";
  for (let offset = 0; offset < pcm.length; offset += 8192)
    text += String.fromCharCode(...pcm.subarray(offset, offset + 8192));
  return btoa(text);
}
