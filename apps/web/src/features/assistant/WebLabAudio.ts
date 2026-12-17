import type { MediaPort } from "@lumoralingo/shared/assistant";
import { Pcm16StreamPlayer } from "../../api/interactive-tts-audio";

/** Preparing speaker output does not acquire the mic; capture can be muted independently. */
export class WebLabAudio implements MediaPort {
  private readonly player = new Pcm16StreamPlayer();
  private generation = 0;
  private stream?: MediaStream;
  private context?: AudioContext;
  private worklet?: AudioWorkletNode;
  private permission?: PermissionStatus;

  prepare() {
    return this.player.resume();
  }
  output(data: ArrayBuffer, continuous?: boolean) {
    this.player.enqueue(data, continuous);
  }
  subscribePlaying = this.player.subscribePlaying;
  playing = () => this.player.playing;
  beginPlaybackItem(
    id: string,
    onDrained: (id: string, playedMs: number) => void,
  ): void {
    this.player.beginPlaybackItem(id, onDrained);
  }
  interruptPlayback(): { id: string; playedMs: number }[] {
    return this.player.interruptPlayback();
  }
  flush() {
    this.player.finish();
  }
  silence() {
    this.player.stop();
  }

  async capture(send: (pcm: ArrayBuffer) => void, revoke: () => void) {
    this.releaseCapture();
    const generation = this.generation;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    if (generation !== this.generation) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    if (!track || track.readyState !== "live") throw Error("no_microphone");
    track.onended = () => {
      if (generation === this.generation) revoke();
    };
    void navigator.permissions
      ?.query({ name: "microphone" as PermissionName })
      .then((p) => {
        if (generation !== this.generation) return;
        this.permission = p;
        p.onchange = () => {
          if (generation === this.generation && p.state !== "granted") revoke();
        };
        if (p.state === "denied") revoke();
      })
      .catch(() => {}); // Some browsers only expose track.onended.
    // Prefer the browser's native resampler; fall back to converting worklet samples below.
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ sampleRate: 16000 });
    } catch {
      ctx = new AudioContext();
    }
    this.context = ctx;
    await ctx.resume();
    if (generation !== this.generation) return;
    await ctx.audioWorklet.addModule("/audio-worklet.js");
    if (generation !== this.generation) return;
    const node = new AudioWorkletNode(ctx, "audio-recorder-processor", {
      channelCount: 1,
      channelCountMode: "explicit",
      processorOptions: { bufferSize: Math.round(ctx.sampleRate * 0.04) },
    }); // surface mic onset without a 4096-sample wait
    this.worklet = node;
    node.port.onmessage = ({ data }) => {
      if (
        generation !== this.generation ||
        !(data instanceof Float32Array) ||
        !data.length
      )
        return;
      const ratio = ctx.sampleRate / 16000;
      const pcm = new Int16Array(Math.floor(data.length / ratio));
      for (let i = 0; i < pcm.length; i++) {
        const position = i * ratio,
          left = Math.floor(position),
          right = Math.min(data.length - 1, left + 1);
        const sample = Math.max(
          -1,
          Math.min(
            1,
            data[left] + (data[right] - data[left]) * (position - left),
          ),
        );
        pcm[i] = Math.round(sample * (sample < 0 ? 32768 : 32767));
      }
      send(pcm.buffer);
    };
    const mute = ctx.createGain();
    mute.gain.value = 0;
    ctx
      .createMediaStreamSource(stream)
      .connect(node)
      .connect(mute)
      .connect(ctx.destination);
  }

  releaseCapture() {
    this.generation++;
    if (this.permission) this.permission.onchange = null;
    this.permission = undefined;
    if (this.worklet) {
      this.worklet.port.onmessage = null;
      this.worklet.port.close();
      this.worklet.disconnect();
    }
    this.worklet = undefined;
    this.stream?.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    this.stream = undefined;
    const ctx = this.context;
    this.context = undefined;
    if (ctx && ctx.state !== "closed") void ctx.close().catch(() => {});
  }
  close() {
    this.releaseCapture();
    void this.player.close().catch(() => {});
  }
}
