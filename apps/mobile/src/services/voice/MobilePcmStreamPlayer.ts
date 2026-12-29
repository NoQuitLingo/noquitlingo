import { createPcmS16leWavHeader } from "@noquitlingo/api";
import {
  createAudioPlaylist,
  setAudioModeAsync,
  type AudioPlaylist,
} from "expo-audio";
import { File, FileMode, Paths } from "expo-file-system";
import { Platform } from "react-native";
import type { ContinuousPlayback } from "../../../modules/assistant-audio";
import type { LiveAssistantDiagnostics } from "../../features/voice/liveAssistantDiagnostics";

import {
  PCM16_BYTES_PER_SAMPLE,
  PcmChunkAccumulator,
  VOICE_OUTPUT_SAMPLE_RATE_HZ,
} from "./pcmAudio";

const LIVE_SEGMENT_BYTES =
  (VOICE_OUTPUT_SAMPLE_RATE_HZ * PCM16_BYTES_PER_SAMPLE * 160) / 1_000;
const LIVE_GAP_MS = 120;
const MAX_LIVE_TRACKS = 6; // At most 960 ms in the WAV queue.
const MAX_LIVE_BYTES = MAX_LIVE_TRACKS * LIVE_SEGMENT_BYTES;
const LIVE_PLAYLIST_LIMIT = 256;

interface LiveInput {
  buffer: Uint8Array;
  length: number;
  nextTrack: number;
  timer?: ReturnType<typeof setTimeout>;
}

interface RemovableSubscription {
  remove(): void;
}

interface PlaybackItem {
  id: string;
  onDrained: (id: string, playedMs: number) => void;
  samples: number;
  playedSamples: number;
}

interface Track {
  file: File;
  item?: PlaybackItem;
  samples: number;
  positionSamples: number;
  silent: boolean;
}

function playedMs(item: PlaybackItem): number {
  return Math.floor(
    (item.playedSamples * 1_000) / VOICE_OUTPUT_SAMPLE_RATE_HZ + 1e-7,
  );
}

let nextPlayerInstanceId = 1;

interface MobilePcmStreamPlayerOptions {
  diagnostics?: LiveAssistantDiagnostics;
  continuousPlayer?: typeof ContinuousPlayback;
  duplex?: boolean;
  preferEarpiece?: boolean;
  segmentDurationMs?: number;
  /** Initial lead for untracked turns. finish() releases short turns. */
  startupBufferMs?: number;
  onError?: (error: Error) => void;
  onPlaybackChange?: (playing: boolean) => void;
}

export class MobilePcmStreamPlayer {
  private readonly diagnostics?: LiveAssistantDiagnostics;
  private readonly continuousPlayer?: typeof ContinuousPlayback;
  private nativeLive?: ContinuousPlayback;
  private readonly accumulator: PcmChunkAccumulator;
  private live?: LiveInput;
  private readonly startupBufferBytes: number;
  private bytesBeforeStart: number | null = 0; // null once playback is released
  private readonly duplex: boolean;
  private readonly preferEarpiece: boolean;
  private readonly onError?: (error: Error) => void;
  private readonly onPlaybackChange?: (playing: boolean) => void;
  private playlist: AudioPlaylist | null = null;
  private subscriptions: RemovableSubscription[] = [];
  private readonly tracks = new Map<number, Track>();
  private readonly items = new Set<PlaybackItem>();
  // undefined: ordinary PCM; null: sealed input waiting for the next item.
  private inputItem?: PlaybackItem | null;
  private readonly instanceId = nextPlayerInstanceId++;
  private sequence = 0;
  private prepared = false;
  private playbackEnded = false;

  constructor(options: MobilePcmStreamPlayerOptions = {}) {
    this.diagnostics = options.diagnostics;
    this.continuousPlayer = options.continuousPlayer;
    const segmentDurationMs = options.segmentDurationMs ?? 180;
    const targetBytes = Math.max(
      PCM16_BYTES_PER_SAMPLE,
      Math.round(
        (VOICE_OUTPUT_SAMPLE_RATE_HZ *
          PCM16_BYTES_PER_SAMPLE *
          segmentDurationMs) /
          1_000,
      ),
    );
    this.accumulator = new PcmChunkAccumulator(targetBytes);
    this.startupBufferBytes = Math.round(
      (VOICE_OUTPUT_SAMPLE_RATE_HZ *
        PCM16_BYTES_PER_SAMPLE *
        (options.startupBufferMs ?? 0)) /
        1_000,
    );
    this.duplex = options.duplex ?? false;
    this.preferEarpiece = options.preferEarpiece ?? false;
    this.onError = options.onError;
    this.onPlaybackChange = options.onPlaybackChange;
  }

  async prepare(): Promise<void> {
    if (this.prepared) return;
    await setAudioModeAsync({
      allowsRecording: this.duplex,
      playsInSilentMode: true,
      shouldPlayInBackground: false,
      shouldRouteThroughEarpiece: this.preferEarpiece,
      shouldUseVoiceCommunicationAndroid:
        Platform.OS === "android" && this.duplex,
    });
    // On Android the negotiated playback mode selects the player on first audio.
    if (!this.continuousPlayer) this.ensurePlaylist();
    this.prepared = true;
  }

  beginPlaybackItem(id: string, onDrained: PlaybackItem["onDrained"]): void {
    if (this.live || this.nativeLive) this.stop();
    if (this.inputItem?.id === id) return;
    // A WAV must never straddle two items, even when the first tail is short.
    if (this.inputItem) this.finish();
    this.inputItem = { id, onDrained, samples: 0, playedSamples: 0 };
    this.items.add(this.inputItem);
  }

  private drainIfComplete(item: PlaybackItem): void {
    if (item === this.inputItem || item.playedSamples < item.samples) return;
    if (this.items.delete(item)) item.onDrained(item.id, playedMs(item));
  }

  enqueue(chunk: ArrayBuffer, continuous = false): void {
    if (
      this.inputItem === null ||
      !chunk.byteLength ||
      chunk.byteLength % PCM16_BYTES_PER_SAMPLE
    )
      return;
    try {
      if (continuous && !this.inputItem) {
        if (!this.live && (this.tracks.size || this.accumulator.pendingBytes))
          this.stop();
        return this.enqueueLive(chunk);
      }
      if (this.live || this.nativeLive) this.stop();
      const segment = this.accumulator.append(chunk);
      if (segment) this.enqueueSegment(segment);
    } catch (error) {
      this.handleError(error);
    }
  }

  private enqueueLive(chunk: ArrayBuffer): void {
    if (this.continuousPlayer) {
      if (!this.nativeLive) {
        const player = new this.continuousPlayer(!!this.diagnostics);
        this.nativeLive = player;
        player.addListener("status", (status) => {
          if (player !== this.nativeLive) return;
          this.diagnostics?.continuous(status);
          this.onPlaybackChange?.(status.playing);
        });
        player.addListener("failure", () => {
          if (player === this.nativeLive) this.handleError(undefined);
        });
      }
      return this.nativeLive.enqueue(new Uint8Array(chunk));
    }

    // Compatibility path for clients without the Android PCM module.
    const live: LiveInput = (this.live ??= {
      buffer: new Uint8Array(LIVE_SEGMENT_BYTES),
      length: 0,
      nextTrack: 0,
    });
    clearTimeout(live.timer);
    const bytes = new Uint8Array(chunk);
    // Keep the newest window of an oversized packet, on a sample boundary.
    let offset = Math.max(0, bytes.length - MAX_LIVE_BYTES);
    if (bytes.length >= MAX_LIVE_BYTES) live.length = 0;
    while (offset < bytes.length) {
      const end = Math.min(
        bytes.length,
        offset + LIVE_SEGMENT_BYTES - live.length,
      );
      live.buffer.set(bytes.subarray(offset, end), live.length);
      live.length += end - offset;
      offset = end;
      if (live.length === LIVE_SEGMENT_BYTES) {
        this.enqueueSegment(live.buffer);
        live.length = 0;
      }
    }
    // No end marker: release both a partial WAV and any held startup lead on a gap.
    if (live.length || this.bytesBeforeStart) {
      const timer = setTimeout(() => {
        if (this.live === live && live.timer === timer) {
          if (this.diagnostics) this.diagnostics.stats.gap_flushes++;
          this.finish();
        }
      }, LIVE_GAP_MS);
      live.timer = timer;
    }
  }

  finish(): void {
    if (this.inputItem === null) return;
    try {
      if (this.nativeLive) return this.nativeLive.finish();
      const live = this.live;
      if (live) {
        clearTimeout(live.timer);
        if (live.length) this.enqueueSegment(live.buffer.slice(0, live.length));
        live.length = 0;
      } else {
        const segment = this.accumulator.flush();
        if (segment) this.enqueueSegment(segment);
      }
      if (
        this.playlist &&
        this.bytesBeforeStart !== null &&
        this.bytesBeforeStart > 0
      ) {
        this.play(this.playlist);
      }
    } catch (error) {
      this.handleError(error);
      return;
    }
    const item = this.inputItem;
    if (item) {
      this.inputItem = null;
      this.drainIfComplete(item);
    }
  }

  interruptPlayback(): { id: string; playedMs: number }[] {
    try {
      const playlist = this.playlist;
      if (playlist && this.bytesBeforeStart === null && this.items.size) {
        // Read index and track-relative seconds together, before pause/clear.
        // During the Android startup lead no track has been released to play.
        let position:
          Pick<AudioPlaylist, "currentIndex" | "currentTime"> | undefined;
        try {
          const { currentIndex, currentTime } =
            playlist.currentStatus ?? playlist;
          position = { currentIndex, currentTime };
        } catch {
          // A released native player leaves only the last confirmed status.
        }
        if (position)
          this.observePosition(position.currentIndex, position.currentTime);
        const current = this.tracks.values().next().value;
        if (current?.item)
          current.item.playedSamples += current.positionSamples;
      }
      for (const item of this.items) this.drainIfComplete(item);
      return Array.from(this.items, (item) => ({
        id: item.id,
        playedMs: playedMs(item),
      }));
    } finally {
      this.stop();
      this.inputItem = null; // Ignore trailing PCM until the next item marker.
    }
  }

  stop(): void {
    this.diagnostics?.stopPlayback();
    const native = this.nativeLive;
    this.nativeLive = undefined;
    if (native) {
      try {
        native.close();
        native.release();
      } catch {
        // The runtime may already have released the shared object.
      }
    }
    const release = this.inputItem !== undefined || !!this.live;
    clearTimeout(this.live?.timer);
    this.live = undefined;
    this.inputItem = undefined;
    this.items.clear();
    this.accumulator.reset();
    this.bytesBeforeStart = 0;
    const playlist = this.playlist;
    if (playlist) {
      try {
        playlist.pause();
        playlist.clear();
      } catch {
        // Native ownership may already have ended while tearing down.
      }
    }
    // Native events can already be in flight for the old track indices.
    if (release) this.releasePlaylist();
    this.deleteAllFiles();
    this.playbackEnded = false;
    this.onPlaybackChange?.(false);
  }

  private releasePlaylist(): void {
    const playlist = this.playlist;
    this.playlist = null;
    const subscriptions = this.subscriptions;
    this.subscriptions = [];
    try {
      for (const subscription of subscriptions) subscription.remove();
      playlist?.destroy();
      playlist?.release();
    } catch {
      // The native object may already have been released during app teardown.
    }
  }

  async close(): Promise<void> {
    this.stop();
    this.releasePlaylist();
    this.prepared = false;
    if (this.duplex) {
      await setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
        shouldPlayInBackground: false,
        shouldRouteThroughEarpiece: false,
        shouldUseVoiceCommunicationAndroid: false,
      });
    }
  }

  private ensurePlaylist(): AudioPlaylist {
    if (this.playlist) return this.playlist;
    const playlist = createAudioPlaylist({
      sources: [],
      updateInterval: 50,
      loop: "none",
    });
    const subscriptions = this.subscriptions;
    subscriptions.push(
      playlist.addListener(
        "trackChanged",
        ({ previousIndex, currentIndex }) => {
          if (
            subscriptions !== this.subscriptions ||
            this.bytesBeforeStart !== null
          )
            return;
          if (currentIndex > previousIndex) this.completeThrough(previousIndex);
        },
      ),
      playlist.addListener("playlistStatusUpdate", (status) => {
        if (subscriptions !== this.subscriptions || status.trackCount === 0)
          return;
        const current = this.tracks.get(status.currentIndex);
        // A status queued before stop() can arrive after its WAV was cleared.
        if (!current) return;
        this.onPlaybackChange?.(status.playing && !current.silent);
        if (this.bytesBeforeStart !== null) return;
        this.diagnostics?.status(status);
        if (status.didJustFinish) {
          // A new segment may have been added while the terminal event was queued.
          this.playbackEnded = status.currentIndex === playlist.trackCount - 1;
          this.completeThrough(status.currentIndex);
          try {
            if (this.playbackEnded) {
              if (this.diagnostics) {
                this.diagnostics.stats.ends++;
                this.diagnostics.stopPlayback();
              }
              if (this.live && this.tracks.size) this.rollPlaylist(this.live);
              return;
            }
            // A late append can leave ExoPlayer parked on the ended track.
            if (
              Platform.OS === "android" &&
              (this.items.size || this.live) &&
              this.tracks.has(status.currentIndex + 1) &&
              playlist.currentIndex === status.currentIndex
            ) {
              playlist.skipTo(status.currentIndex + 1);
              this.play(playlist);
            }
          } catch (error) {
            this.handleError(error);
          }
        } else if (this.items.size || this.live) {
          this.observePosition(status.currentIndex, status.currentTime);
        }
      }),
    );
    this.playlist = playlist;
    return playlist;
  }

  private rollPlaylist(live: LiveInput): void {
    // Expo retains finished native items. Removing an earlier item on iOS
    // restarts the current WAV, so switch only after the old playlist drains.
    this.releasePlaylist();
    const playlist = this.ensurePlaylist();
    const queued = Array.from(this.tracks.values());
    this.tracks.clear();
    queued.forEach((track, index) => this.tracks.set(index, track));
    live.nextTrack = queued.length;
    for (const track of queued) playlist.add({ uri: track.file.uri });
    this.playbackEnded = false;
    this.play(playlist);
  }

  private enqueueSegment(pcm: Uint8Array): void {
    const live = this.live;
    const silent = !!live && !pcm.some(Boolean);
    const behind = !!live && this.tracks.size >= MAX_LIVE_TRACKS;
    // Keep pauses behind speech, but don't spin up WAVs for an idle silent stream.
    if (silent) {
      const queued = Array.from(this.tracks.values());
      if (behind || queued.every((track) => track.silent)) return;
    }
    // Rejoin the live edge instead of replaying a backlog after a native stall.
    if (this.playbackEnded || behind) {
      if (this.diagnostics && behind) {
        this.diagnostics.stats.queue_resets++;
        this.diagnostics.stopPlayback();
      }
      this.bytesBeforeStart = 0;
      this.playlist?.clear();
      if (this.inputItem || live) this.releasePlaylist();
      if (live) live.nextTrack = 0;
      this.deleteAllFiles();
      this.playbackEnded = false;
    }
    const playlist = this.ensurePlaylist();
    const writeStart = this.diagnostics ? performance.now() : 0;
    const file = new File(
      Paths.cache,
      `noquitlingo_voice_pcm_${this.instanceId}_${Date.now()}_${this.sequence++}.wav`,
    );
    try {
      file.create({ overwrite: true, intermediates: true });
      const handle = file.open(FileMode.WriteOnly);
      try {
        handle.writeBytes(
          createPcmS16leWavHeader(
            pcm.byteLength,
            VOICE_OUTPUT_SAMPLE_RATE_HZ,
            1,
          ),
        );
        handle.writeBytes(pcm);
      } finally {
        handle.close();
      }
    } catch (error) {
      deleteFile(file);
      throw error;
    }

    const trackIndex = live ? live.nextTrack++ : playlist.trackCount;
    const item = this.inputItem ?? undefined;
    const samples = pcm.byteLength / PCM16_BYTES_PER_SAMPLE;
    this.tracks.set(trackIndex, {
      file,
      item,
      samples,
      positionSamples: 0,
      silent,
    });
    if (this.diagnostics) {
      const stats = this.diagnostics.stats;
      stats.max_tracks = Math.max(stats.max_tracks, this.tracks.size);
      stats.wav_write_ms = Math.max(
        stats.wav_write_ms,
        Math.round(performance.now() - writeStart),
      );
    }
    if (item) item.samples += samples;
    if (live && trackIndex >= LIVE_PLAYLIST_LIMIT) return; // Queued for rollover.
    try {
      playlist.add({ uri: file.uri });
      this.playbackEnded = false;
      if (item) {
        // Start tracked playback on the first WAV, not on every append.
        // The status listener handles recovery after an ended track.
        if (this.bytesBeforeStart !== null) this.play(playlist);
        return;
      }
      if (this.bytesBeforeStart !== null) {
        this.bytesBeforeStart += pcm.byteLength;
        const lead = live ? LIVE_SEGMENT_BYTES * 2 : this.startupBufferBytes;
        if (this.bytesBeforeStart < lead) return;
      }
      this.play(playlist);
    } catch (error) {
      this.tracks.delete(trackIndex);
      deleteFile(file);
      throw error;
    }
  }

  private play(playlist: AudioPlaylist): void {
    playlist.play();
    this.diagnostics?.play();
    this.bytesBeforeStart = null;
    this.onPlaybackChange?.(true);
  }

  private observePosition(index: number, seconds: number): void {
    const track = this.tracks.get(index);
    if (!track) return;
    // A native snapshot can advance before the trackChanged event reaches JS.
    this.completeThrough(index - 1);
    if (Number.isFinite(seconds) && seconds >= 0) {
      track.positionSamples = Math.min(
        track.samples,
        seconds * VOICE_OUTPUT_SAMPLE_RATE_HZ,
      );
    }
  }

  private completeThrough(index: number): void {
    for (const [key, track] of this.tracks) {
      if (key > index) break;
      this.tracks.delete(key);
      deleteFile(track.file);
      if (track.item) {
        track.item.playedSamples += track.samples;
        this.drainIfComplete(track.item);
      }
    }
  }

  private deleteAllFiles(): void {
    for (const track of this.tracks.values()) deleteFile(track.file);
    this.tracks.clear();
  }

  private handleError(error: unknown): void {
    if (this.diagnostics) this.diagnostics.stats.errors++;
    this.stop();
    this.onError?.(
      error instanceof Error
        ? error
        : new Error("Voice audio playback failed."),
    );
  }
}

function deleteFile(file: File): void {
  try {
    if (file.exists) file.delete();
  } catch {
    // Temporary audio cleanup is best effort.
  }
}
