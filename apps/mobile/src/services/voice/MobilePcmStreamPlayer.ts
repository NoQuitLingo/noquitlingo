import { createPcmS16leWavHeader } from "@lumoralingo/api";
import {
  createAudioPlaylist,
  setAudioModeAsync,
  type AudioPlaylist,
} from "expo-audio";
import { File, FileMode, Paths } from "expo-file-system";
import { Platform } from "react-native";

import {
  PCM16_BYTES_PER_SAMPLE,
  PcmChunkAccumulator,
  VOICE_OUTPUT_SAMPLE_RATE_HZ,
} from "./pcmAudio";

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
}

function playedMs(item: PlaybackItem): number {
  return Math.floor(
    (item.playedSamples * 1_000) / VOICE_OUTPUT_SAMPLE_RATE_HZ + 1e-7,
  );
}

let nextPlayerInstanceId = 1;

interface MobilePcmStreamPlayerOptions {
  duplex?: boolean;
  preferEarpiece?: boolean;
  segmentDurationMs?: number;
  /** Initial audio lead before starting a playlist. finish() releases short turns. */
  startupBufferMs?: number;
  onError?: (error: Error) => void;
  onPlaybackChange?: (playing: boolean) => void;
}

export class MobilePcmStreamPlayer {
  private readonly accumulator: PcmChunkAccumulator;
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
    this.ensurePlaylist();
    this.prepared = true;
  }

  beginPlaybackItem(id: string, onDrained: PlaybackItem["onDrained"]): void {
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

  enqueue(chunk: ArrayBuffer): void {
    if (
      this.inputItem === null ||
      !chunk.byteLength ||
      chunk.byteLength % PCM16_BYTES_PER_SAMPLE !== 0
    ) {
      return;
    }
    try {
      const segment = this.accumulator.append(chunk);
      if (segment) this.enqueueSegment(segment);
    } catch (error) {
      this.handleError(error);
    }
  }

  finish(): void {
    if (this.inputItem === null) return;
    try {
      const segment = this.accumulator.flush();
      if (segment) this.enqueueSegment(segment);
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
    const tracked = this.inputItem !== undefined;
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
    if (tracked) this.releasePlaylist();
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
        this.onPlaybackChange?.(status.playing);
        if (
          this.bytesBeforeStart !== null ||
          !this.tracks.has(status.currentIndex)
        )
          return;
        if (status.didJustFinish) {
          // A new segment may have been added while the terminal event was queued.
          this.playbackEnded = status.currentIndex === playlist.trackCount - 1;
          this.completeThrough(status.currentIndex);
          if (
            Platform.OS !== "android" ||
            !this.items.size ||
            this.playbackEnded
          )
            return;
          // A late append can leave ExoPlayer parked on the ended track.
          try {
            if (
              this.tracks.has(status.currentIndex + 1) &&
              playlist.currentIndex === status.currentIndex
            ) {
              playlist.skipTo(status.currentIndex + 1);
              this.play(playlist);
            }
          } catch (error) {
            this.handleError(error);
          }
        } else if (this.items.size) {
          this.observePosition(status.currentIndex, status.currentTime);
        }
      }),
    );
    this.playlist = playlist;
    return playlist;
  }

  private enqueueSegment(pcm: Uint8Array): void {
    if (this.playbackEnded) {
      this.bytesBeforeStart = 0;
      this.playlist?.clear();
      if (this.inputItem) this.releasePlaylist();
      this.deleteAllFiles();
      this.playbackEnded = false;
    }
    const playlist = this.ensurePlaylist();
    const file = new File(
      Paths.cache,
      `lumora_voice_pcm_${this.instanceId}_${Date.now()}_${this.sequence++}.wav`,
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

    const trackIndex = playlist.trackCount;
    const item = this.inputItem ?? undefined;
    const samples = pcm.byteLength / PCM16_BYTES_PER_SAMPLE;
    this.tracks.set(trackIndex, { file, item, samples, positionSamples: 0 });
    if (item) item.samples += samples;
    try {
      playlist.add({ uri: file.uri });
      this.playbackEnded = false;
      if (this.bytesBeforeStart !== null) {
        this.bytesBeforeStart += pcm.byteLength;
        if (this.bytesBeforeStart < this.startupBufferBytes) return;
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
