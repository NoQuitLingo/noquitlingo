// PCM stays in the render thread, bounded to 35 media seconds. It is copied to
// the UI only after an explicit alignment request, never on every audio block.
class RecentPodcastAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    this.epoch = 0;
    this.active = false;
    this.first = 0;
    this.end = 0;
    this.pcm = new Float32Array(0);
    this.port.onmessage = ({ data }) => {
      if (data.type === "reset") {
        this.epoch = data.epoch;
        this.active = data.active;
        const size = Math.ceil((sampleRate * 35) / Math.max(0.5, data.rate));
        if (size !== this.pcm.length) this.pcm = new Float32Array(size);
        this.first = this.end = 0;
      } else if (data.type === "pause") {
        this.active = false;
      } else if (data.type === "snapshot") {
        const end = Math.min(this.end, data.endFrame);
        const start = end - data.frames;
        if (
          data.epoch !== this.epoch ||
          start < this.first ||
          end <= start ||
          data.endFrame - end > sampleRate * 0.25
        ) {
          this.port.postMessage({
            id: data.id,
            epoch: this.epoch,
            unavailable: true,
          });
          return;
        }
        const pcm = new Float32Array(data.frames);
        const offset = start % this.pcm.length;
        const initial = Math.min(pcm.length, this.pcm.length - offset);
        pcm.set(this.pcm.subarray(offset, offset + initial));
        if (initial < pcm.length)
          pcm.set(this.pcm.subarray(0, pcm.length - initial), initial);
        this.port.postMessage(
          { id: data.id, epoch: this.epoch, endFrame: end, pcm: pcm.buffer },
          [pcm.buffer],
        );
      }
    };
  }

  process(inputs) {
    const channels = inputs[0];
    if (!this.active || !this.pcm.length || !channels?.length) return true;
    if (this.end && this.end !== currentFrame) {
      this.first = this.end = 0;
      this.active = false;
      this.port.postMessage({ type: "gap", epoch: this.epoch });
      return true;
    }
    if (!this.end) this.first = currentFrame;
    const frames = channels[0].length;
    for (let index = 0; index < frames; index++) {
      let sum = 0;
      for (const channel of channels) sum += channel[index];
      this.pcm[(currentFrame + index) % this.pcm.length] =
        sum / channels.length;
    }
    this.end = currentFrame + frames;
    this.first = Math.max(this.first, this.end - this.pcm.length);
    return true;
  }
}
registerProcessor("recent-podcast-audio", RecentPodcastAudio);
