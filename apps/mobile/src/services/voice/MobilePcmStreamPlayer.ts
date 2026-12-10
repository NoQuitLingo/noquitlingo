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
  private filesByTrackIndex = new Map<number, File>();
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
      (VOICE_OUTPUT_SAMPLE_RATE_HZ * PCM16_BYTES_PER_SAMPLE * (options.startupBufferMs ?? 0)) / 1_000,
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

  enqueue(chunk: ArrayBuffer): void {
    if (!chunk.byteLength || chunk.byteLength % PCM16_BYTES_PER_SAMPLE !== 0) {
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
    try {
      const segment = this.accumulator.flush();
      if (segment) this.enqueueSegment(segment);
      if (this.playlist && this.bytesBeforeStart !== null && this.bytesBeforeStart > 0) {
        this.play(this.playlist);
      }
    } catch (error) {
      this.handleError(error);
    }
  }

  stop(): void {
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
    this.deleteAllFiles();
    this.playbackEnded = false;
    this.onPlaybackChange?.(false);
  }

  async close(): Promise<void> {
    this.stop();
    for (const subscription of this.subscriptions) subscription.remove();
    this.subscriptions = [];
    try {
      this.playlist?.destroy();
    } catch {
      // The native object may already have been released during app teardown.
    }
    this.playlist = null;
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
    this.subscriptions.push(
      playlist.addListener("trackChanged", ({ previousIndex }) => {
        this.deleteTrackFile(previousIndex);
      }),
      playlist.addListener("playlistStatusUpdate", (status) => {
        this.onPlaybackChange?.(status.playing);
        if (status.didJustFinish) {
          this.playbackEnded = true;
          this.deleteTrackFile(status.currentIndex);
        }
      }),
    );
    this.playlist = playlist;
    return playlist;
  }

  private enqueueSegment(pcm: Uint8Array): void {
    const playlist = this.ensurePlaylist();
    if (this.playbackEnded) {
      this.bytesBeforeStart = 0;
      playlist.clear();
      this.deleteAllFiles();
      this.playbackEnded = false;
    }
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
    this.filesByTrackIndex.set(trackIndex, file);
    try {
      playlist.add({ uri: file.uri });
      this.playbackEnded = false;
      if (this.bytesBeforeStart !== null) {
        this.bytesBeforeStart += pcm.byteLength;
        if (this.bytesBeforeStart < this.startupBufferBytes) return;
      }
      this.play(playlist);
    } catch (error) {
      this.filesByTrackIndex.delete(trackIndex);
      deleteFile(file);
      throw error;
    }
  }

  private play(playlist: AudioPlaylist): void {
    playlist.play();
    this.bytesBeforeStart = null;
    this.onPlaybackChange?.(true);
  }

  private deleteTrackFile(index: number): void {
    const file = this.filesByTrackIndex.get(index);
    if (!file) return;
    this.filesByTrackIndex.delete(index);
    deleteFile(file);
  }

  private deleteAllFiles(): void {
    for (const file of this.filesByTrackIndex.values()) deleteFile(file);
    this.filesByTrackIndex.clear();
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
