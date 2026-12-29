import type { LiveAssistantModelId } from "@noquitlingo/api";
import type { CameraDiagnostic } from "@noquitlingo/shared/assistant";
import type { AudioPlaylistStatus } from "expo-audio";
import type { ContinuousPlaybackStatus } from "../../../modules/assistant-audio";
import {
  beginPreviewDiagnostics,
  type PreviewDiagnosticsHandle,
} from "../diagnostics/previewDiagnostics";

// One bounded snapshot per call. Only counts and durations cross the media boundary.
const WINDOW_MS = 4000;
const TICK_MS = 250;
const gap = (now: number, last?: number) =>
  last === undefined ? 0 : Math.max(0, Math.round(now - last));

function counters() {
  return {
    mic_reads: 0,
    native_gap_ms: 0,
    callback_gap_ms: 0,
    callback_lag_ms: 0,
    stale_drops: 0,
    burst_drops: 0,
    offered_ms: 0,
    tx_ms: 0,
    tx_gap_ms: 0,
    tx_buffer_bytes: undefined as number | undefined,
    tx_wire_bytes: 0,
    rx_packets: 0,
    rx_ms: 0,
    rx_gap_ms: 0,
    player_ms: 0,
    nonzero_packets: 0,
    max_tracks: 0,
    queue_resets: 0,
    gap_flushes: 0,
    wav_write_ms: 0,
    ends: 0,
    buffer_starts: 0,
    buffering_ms: 0,
    progress_ticks: 0,
    progress_gap_ms: 0,
    start_delay_ms: 0,
    loop_lag_ms: 0,
    errors: 0,
  };
}

function pcmCounters() {
  return {
    max_queue_ms: 0,
    lead_ms: 0,
    played_ms: 0,
    dropped_voice_ms: 0,
    underruns: 0,
  };
}

export class LiveAssistantDiagnostics {
  stats = counters();
  private pcm?: ReturnType<typeof pcmCounters>;
  private speaker?: boolean;
  private lastRoute?: string;
  private routeCount = 0;
  private cameraEvents = 0;
  private handle?: PreviewDiagnosticsHandle;
  private timer?: ReturnType<typeof setInterval>;
  private network = "unknown";
  private subscription?: { remove(): void };
  private since = 0;
  private lastNative?: number;
  private lastCallback?: number;
  private lastSent?: number;
  private lastReceived?: number;
  private playAt?: number;
  private progressAt?: number;
  private bufferingAt?: number;
  private lastIndex = -1;
  private lastPosition = 0;
  private windows = 0;

  constructor(private readonly preparationHeld = false) {}

  ready(model: LiveAssistantModelId, resumed: boolean) {
    if (this.handle) {
      this.lastReceived = undefined;
      this.handle.record("socket.ready", { measurements: { resumed } });
      return;
    }
    try {
      const handle = beginPreviewDiagnostics({
        module: "live_assistant",
        subjectType: "voice_model",
        subjectId: model,
        deferUploadUntilEnd: true,
      });
      if (!handle) return;
      this.handle = handle;
      handle.record("socket.ready", {
        dimensions: { source_type: model },
        measurements: { preparation_held: this.preparationHeld },
      });
      this.since = performance.now();
      let tick = this.since;
      this.timer = setInterval(() => {
        const now = performance.now();
        this.stats.loop_lag_ms = Math.max(
          this.stats.loop_lag_ms,
          gap(now, tick) - TICK_MS,
        );
        tick = now;
        if (now - this.since >= WINDOW_MS) this.snapshot(now);
      }, TICK_MS);
      void import("expo-network")
        .then(async (network) => {
          if (this.handle !== handle) return;
          this.subscription = network.addNetworkStateListener((state) => {
            this.network = state.type ?? "unknown";
          });
          const state = await network.getNetworkStateAsync();
          if (this.handle === handle && this.network === "unknown")
            this.network = state.type ?? "unknown";
        })
        .catch(() => undefined);
    } catch {
      // Optional diagnostics must not interfere with connecting or microphone startup.
    }
  }

  camera(phase: CameraDiagnostic) {
    if (!this.handle || this.cameraEvents >= 16) return;
    this.cameraEvents++;
    this.handle.record("camera.state", { dimensions: { phase } });
  }

  disconnected(code: number) {
    this.handle?.record("socket.closed", { measurements: { code } });
  }

  capture(now: number, nativeMs: number, lag: number) {
    const s = this.stats;
    s.mic_reads++;
    s.native_gap_ms = Math.max(s.native_gap_ms, gap(nativeMs, this.lastNative));
    s.callback_gap_ms = Math.max(
      s.callback_gap_ms,
      gap(now, this.lastCallback),
    );
    s.callback_lag_ms = Math.max(s.callback_lag_ms, Math.round(lag));
    this.lastCallback = now;
    this.lastNative = nativeMs;
  }

  route(speaker: boolean | null, status: object) {
    this.speaker = speaker ?? undefined;
    if (!this.handle || this.routeCount >= 12) return;
    const route = status as {
      bluetoothAvailable?: boolean;
      bluetoothOutput?: boolean;
      bluetoothInput?: boolean;
      builtinInput?: boolean;
    };
    const measurements = {
      speaker: this.speaker,
      bluetooth_available: route.bluetoothAvailable,
      bluetooth_output: route.bluetoothOutput,
      bluetooth_input: route.bluetoothInput,
      builtin_input: route.builtinInput,
    };
    const key = JSON.stringify(measurements);
    if (key === this.lastRoute) return;
    this.lastRoute = key;
    this.routeCount++;
    this.handle.record("audio.route", { measurements });
  }

  micOff() {
    this.lastRoute = undefined;
    this.lastCallback = this.lastNative = this.lastSent = undefined;
    this.speaker = undefined;
  }

  sent(bytes: number, buffered?: number, wireBytes = bytes) {
    const now = performance.now();
    const s = this.stats;
    s.tx_wire_bytes += wireBytes;
    s.tx_ms += bytes / 32; // 16 kHz mono s16le
    s.tx_gap_ms = Math.max(s.tx_gap_ms, gap(now, this.lastSent));
    this.lastSent = now;
    // React Native may not expose a socket queue size. Missing is not zero.
    if (typeof buffered === "number")
      s.tx_buffer_bytes = Math.max(s.tx_buffer_bytes ?? 0, buffered);
  }

  received(bytes: number) {
    const now = performance.now();
    const s = this.stats;
    s.rx_packets++;
    s.rx_ms += bytes / 48; // 24 kHz mono s16le
    s.rx_gap_ms = Math.max(s.rx_gap_ms, gap(now, this.lastReceived));
    this.lastReceived = now;
  }

  play() {
    this.playAt ??= performance.now();
  }

  private accountBuffering(now: number) {
    if (this.bufferingAt === undefined) return;
    this.stats.buffering_ms += gap(now, this.bufferingAt);
    this.bufferingAt = now;
  }

  private buffering(active: boolean, now: number) {
    if (active) {
      if (this.bufferingAt === undefined) this.stats.buffer_starts++;
      this.bufferingAt ??= now;
    } else {
      this.accountBuffering(now);
      this.bufferingAt = undefined;
    }
  }

  continuous(status: ContinuousPlaybackStatus) {
    const pcm = (this.pcm ??= pcmCounters());
    pcm.max_queue_ms = Math.max(
      pcm.max_queue_ms,
      Math.round(status.queuedFrames / 24),
    );
    pcm.lead_ms = Math.max(pcm.lead_ms, status.leadMs);
    pcm.played_ms += status.playedFrames / 24;
    pcm.dropped_voice_ms += status.droppedVoiceFrames / 24;
    pcm.underruns += status.underruns;
    this.stats.gap_flushes += status.gapFlushes;
    const now = performance.now();
    this.buffering(status.buffering, now);
    if (!status.buffering && !status.ended) this.playAt ??= now;
    if (status.playedFrames > 0) this.progress(now);
    if (status.ended) {
      this.stats.ends++;
      this.stopPlayback();
    }
  }

  status(status: AudioPlaylistStatus) {
    if (this.playAt === undefined) return;
    const now = performance.now();
    this.buffering(status.isBuffering, now);
    if (status.isBuffering) return;
    // Android can report play intent during buffering. Require advancing position.
    if (
      !status.playing ||
      status.currentTime <= 0 ||
      (status.currentIndex === this.lastIndex &&
        status.currentTime <= this.lastPosition)
    )
      return;
    this.lastIndex = status.currentIndex;
    this.lastPosition = status.currentTime;
    this.progress(now);
  }

  private progress(now: number) {
    this.stats.progress_ticks++;
    if (this.progressAt === undefined)
      this.stats.start_delay_ms = Math.max(
        this.stats.start_delay_ms,
        gap(now, this.playAt),
      );
    else
      this.stats.progress_gap_ms = Math.max(
        this.stats.progress_gap_ms,
        gap(now, this.progressAt),
      );
    this.progressAt = now;
  }

  stopPlayback() {
    this.accountBuffering(performance.now());
    this.bufferingAt = this.playAt = this.progressAt = undefined;
    this.lastIndex = -1;
    this.lastPosition = 0;
  }

  private snapshot(now: number) {
    // Leave space for lifecycle events under both Preview envelope limits.
    if (!this.handle || this.windows >= 150) return;
    this.accountBuffering(now);
    this.handle.record("audio.window", {
      elapsedMs: gap(now, this.since),
      dimensions: { network_state: this.network },
      measurements: {
        ...this.stats,
        mic_active: this.lastCallback !== undefined,
        speaker: this.speaker,
        // Swap rather than append fields: Preview allows 32 measurements.
        tx_wire_bytes:
          this.stats.tx_buffer_bytes === undefined
            ? this.stats.tx_wire_bytes
            : undefined,
        ...(this.pcm
          ? { ...this.pcm, max_tracks: undefined, wav_write_ms: undefined }
          : {
              awaiting_progress_ms: gap(now, this.progressAt ?? this.playAt),
              rx_age_ms: gap(now, this.lastReceived),
            }),
      },
    });
    this.windows++;
    this.since = now;
    this.stats = counters();
    if (this.pcm) this.pcm = pcmCounters();
  }

  end() {
    clearInterval(this.timer);
    this.subscription?.remove();
    this.snapshot(performance.now());
    void this.handle?.end("closed").catch(() => undefined);
    this.handle = undefined;
  }
}
