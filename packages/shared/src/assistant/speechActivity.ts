// Camera and history hints only. These edges never control provider VAD,
// microphone streaming or turn boundaries. Do not retain the PCM.
const WINDOW = 320; // 20 ms of 16 kHz mono PCM16
const QUIET_MS = 360;
const INPUT_LEASE_MS = 900;

export class UserSpeechActivity {
  active = false;
  private samples = 0;
  private windowSamples = 0;
  private energy = 0;
  private noise = 0.004;
  private loudMs = 0;
  private quietMs = 0;
  private localVoice = false;
  private startedAtMs = 0;
  private closedThroughMs = -1;
  private lastRemoteMs = -1;
  private lastEndAt = -Infinity;
  private lastInputAt = -Infinity;
  private lease?: ReturnType<typeof setTimeout>;

  constructor(private changed: (active: boolean) => void) {}

  pcm(data: ArrayBuffer, assistantResponding: boolean) {
    this.lastInputAt = performance.now();
    const pcm = new Int16Array(data);
    for (let i = 0; i < pcm.length; i++) {
      this.energy += pcm[i] * pcm[i];
      this.samples++;
      if (++this.windowSamples !== WINDOW) continue;
      const rms = Math.sqrt(this.energy / WINDOW) / 32768;
      this.windowSamples = this.energy = 0;
      const onset = Math.max(
        assistantResponding ? 0.032 : 0.016,
        this.noise * 3,
      );
      const audible = rms >= Math.max(0.008, this.noise * 1.6);
      this.loudMs = rms >= onset ? this.loudMs + 20 : 0;
      this.quietMs = audible ? 0 : this.quietMs + 20;
      if (!this.localVoice && this.loudMs >= (assistantResponding ? 100 : 60)) {
        this.localVoice = true;
        this.begin(this.samples / 16 - this.loudMs);
      }
      if (this.quietMs >= QUIET_MS) {
        this.localVoice = false;
        this.end();
      }
      if (!this.active && rms < onset)
        this.noise = Math.min(0.025, 0.98 * this.noise + 0.02 * rms);
    }
  }

  remote(active: boolean, offset?: number | null) {
    if (performance.now() - this.lastInputAt > INPUT_LEASE_MS) return;
    // Audio offsets are stream-relative, not device wall time. Never reopen a
    // locally finished utterance or let a delayed END close a newer one.
    if (offset != null) {
      if (offset < this.lastRemoteMs) return;
      this.lastRemoteMs = offset;
      // Some streams continue the server clock across audioStreamEnd. Only
      // compare against this mic grant's sample clock when their origins fit.
      if (offset > this.samples / 16 + 20) offset = undefined;
    }
    if (active) {
      if (
        this.active ||
        (offset != null
          ? offset <= this.closedThroughMs
          : performance.now() - this.lastEndAt < QUIET_MS * 2)
      )
        return;
      this.quietMs = 0;
      this.begin(offset ?? this.samples / 16);
    } else if (offset == null || offset >= this.startedAtMs) {
      if (this.loudMs) this.localVoice = true; // don't rediscover the tail of this utterance
      this.end();
    }
  }

  interrupted(knownReply: boolean) {
    if (!knownReply) {
      this.remote(true);
      return;
    }
    // This reply was interrupted and has had no other barge-in edge. Don't
    // suppress a quick interruption just because the previous question ended recently.
    if (
      !this.active &&
      performance.now() - this.lastInputAt <= INPUT_LEASE_MS
    ) {
      this.quietMs = 0;
      this.begin(this.samples / 16);
    }
  }

  answerStarted() {
    // Invalidate an unsent camera sample from the preceding question. Do not
    // run this for every speaker chunk: new local speech can barge in at any time.
    this.end();
    this.closedThroughMs = Math.max(this.closedThroughMs, this.samples / 16);
  }

  private begin(at: number) {
    if (this.active) return; // local onset + provider START = one opening frame
    this.active = true;
    this.startedAtMs = at;
    this.lease = setTimeout(this.checkLease, INPUT_LEASE_MS);
    this.changed(true);
  }

  private checkLease = () => {
    const remaining = this.lastInputAt + INPUT_LEASE_MS - performance.now();
    if (remaining > 0 && this.active)
      this.lease = setTimeout(this.checkLease, Math.ceil(remaining));
    else {
      this.localVoice = false;
      this.loudMs = 0;
      this.end();
    }
  };

  private end() {
    if (!this.active) return;
    this.active = false;
    clearTimeout(this.lease);
    this.closedThroughMs = Math.max(this.closedThroughMs, this.samples / 16);
    this.lastEndAt = performance.now();
    this.changed(false);
  }

  micOff() {
    this.end();
    this.samples = 0;
    this.closedThroughMs = this.lastRemoteMs = -1;
    this.lastEndAt = this.lastInputAt = -Infinity;
    this.windowSamples = this.energy = this.loudMs = this.quietMs = 0;
    this.localVoice = false;
    this.noise = 0.004;
  }
}
