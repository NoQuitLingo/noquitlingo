export const PODCAST_CLIP_UPLOAD_MIME_TYPE = "audio/mp4";
export const PODCAST_CLIP_UPLOAD_EXTENSION = "m4a";
export const PODCAST_CLIP_AUDIO_CODEC = "aac";
export const PODCAST_CLIP_AUDIO_CHANNELS = 1;
export const PODCAST_CLIP_AUDIO_SAMPLE_RATE = 32_000;
export const PODCAST_CLIP_AUDIO_BIT_RATE = 64_000;

export type PodcastClipAudioErrorCode =
  "source_unreadable" | "encoder_init_failed" | "clip_encode_failed";

export class PodcastClipAudioError extends Error {
  readonly code: PodcastClipAudioErrorCode;

  constructor(
    code: PodcastClipAudioErrorCode,
    message: string,
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "PodcastClipAudioError";
    this.code = code;
  }
}

export interface CutPodcastClipInput {
  audioUrl: string;
  startSeconds: number;
  endSeconds: number;
}

interface CanEncodePodcastAudio {
  (
    codec: "aac",
    options: {
      numberOfChannels: number;
      sampleRate: number;
      bitrate: number;
    },
  ): Promise<boolean>;
}

const AAC_ENCODING_CAPABILITY = {
  numberOfChannels: PODCAST_CLIP_AUDIO_CHANNELS,
  sampleRate: PODCAST_CLIP_AUDIO_SAMPLE_RATE,
  bitrate: PODCAST_CLIP_AUDIO_BIT_RATE,
} as const;

let bundledAacEncoderReady: Promise<void> | null = null;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "");
}

function isEncoderInitializationError(error: unknown): boolean {
  return /aac encoder|webassembly|\bwasm\b|worker/i.test(errorText(error));
}

function isSourceReadError(error: unknown): boolean {
  return /fetch|network|source|decode|demux|range request|failed to read/i.test(
    errorText(error),
  );
}

async function ensurePodcastClipAacEncoder(
  canEncodeAudio: CanEncodePodcastAudio,
): Promise<void> {
  try {
    if (
      await canEncodeAudio(PODCAST_CLIP_AUDIO_CODEC, AAC_ENCODING_CAPABILITY)
    ) {
      return;
    }
  } catch {
    // A missing/incomplete WebCodecs implementation is exactly what the
    // bundled encoder is meant to replace.
  }

  if (!bundledAacEncoderReady) {
    bundledAacEncoderReady = (async () => {
      const { registerAacEncoder } = await import("@mediabunny/aac-encoder");
      registerAacEncoder();
      if (
        !(await canEncodeAudio(
          PODCAST_CLIP_AUDIO_CODEC,
          AAC_ENCODING_CAPABILITY,
        ))
      ) {
        throw new Error("Bundled AAC encoder did not accept the Clip profile.");
      }
    })();
  }

  try {
    await bundledAacEncoderReady;
  } catch (error) {
    bundledAacEncoderReady = null;
    throw new PodcastClipAudioError(
      "encoder_init_failed",
      "The bundled Podcast Clip audio encoder could not start. Retry or restart the app.",
      error,
    );
  }
}

export function validatePodcastClipBounds({
  startSeconds,
  endSeconds,
}: Omit<CutPodcastClipInput, "audioUrl">): void {
  if (
    !Number.isFinite(startSeconds) ||
    !Number.isFinite(endSeconds) ||
    startSeconds < 0 ||
    endSeconds <= startSeconds ||
    endSeconds - startSeconds > 30.001
  ) {
    throw new Error("Clip must be a valid audio range of at most 30 seconds.");
  }
}

export interface PodcastClipCutter {
  cut(bounds: Omit<CutPodcastClipInput, "audioUrl">): Promise<Blob>;
  dispose(): void;
}

export async function createPodcastClipCutter(
  audioUrl: string,
): Promise<PodcastClipCutter> {
  const normalizedAudioUrl = audioUrl.trim();
  if (!normalizedAudioUrl) {
    throw new PodcastClipAudioError(
      "source_unreadable",
      "Downloaded Podcast audio is unavailable.",
    );
  }

  const {
    ALL_FORMATS,
    BufferTarget,
    Conversion,
    Input,
    Mp4OutputFormat,
    Output,
    UrlSource,
    canEncodeAudio,
  } = await import("mediabunny");
  await ensurePodcastClipAacEncoder(canEncodeAudio);

  const input = new Input({
    formats: ALL_FORMATS,
    source: new UrlSource(normalizedAudioUrl, {
      requestInit: { credentials: "include" },
      maxCacheSize: 16 * 1024 * 1024,
    }),
  });
  try {
    if (!(await input.canRead()) || !(await input.getPrimaryAudioTrack())) {
      throw new PodcastClipAudioError(
        "source_unreadable",
        "Downloaded Podcast audio cannot be decoded on this device.",
      );
    }
  } catch (error) {
    input.dispose();
    if (error instanceof PodcastClipAudioError) throw error;
    throw new PodcastClipAudioError(
      "source_unreadable",
      "Downloaded Podcast audio cannot be read. Restore the download and retry.",
      error,
    );
  }

  let disposed = false;
  return {
    async cut({ startSeconds, endSeconds }) {
      validatePodcastClipBounds({ startSeconds, endSeconds });
      if (disposed) {
        throw new PodcastClipAudioError(
          "source_unreadable",
          "Downloaded Podcast audio is no longer open.",
        );
      }

      const target = new BufferTarget();
      const output = new Output({
        format: new Mp4OutputFormat({ fastStart: "in-memory" }),
        target,
      });
      let conversion;
      try {
        conversion = await Conversion.init({
          input,
          output,
          tracks: "primary",
          trim: { start: startSeconds, end: endSeconds },
          video: { discard: true },
          audio: {
            codec: PODCAST_CLIP_AUDIO_CODEC,
            numberOfChannels: PODCAST_CLIP_AUDIO_CHANNELS,
            sampleRate: PODCAST_CLIP_AUDIO_SAMPLE_RATE,
            bitrate: PODCAST_CLIP_AUDIO_BIT_RATE,
            forceTranscode: true,
          },
          tags: {},
          showWarnings: false,
        });
      } catch (error) {
        const code = isEncoderInitializationError(error)
          ? "encoder_init_failed"
          : isSourceReadError(error)
            ? "source_unreadable"
            : "clip_encode_failed";
        throw new PodcastClipAudioError(
          code,
          code === "encoder_init_failed"
            ? "The Podcast Clip audio encoder could not start."
            : code === "source_unreadable"
              ? "Downloaded Podcast audio cannot be read. Restore the download and retry."
              : "This downloaded audio cannot be prepared as a Clip.",
          error,
        );
      }

      if (!conversion.isValid) {
        const reasons = conversion.discardedTracks.map(({ reason }) => reason);
        const sourceUnsupported = reasons.some((reason) =>
          ["unknown_source_codec", "undecodable_source_codec"].includes(reason),
        );
        const encoderUnavailable = reasons.includes(
          "no_encodable_target_codec",
        );
        throw new PodcastClipAudioError(
          encoderUnavailable
            ? "encoder_init_failed"
            : sourceUnsupported
              ? "source_unreadable"
              : "clip_encode_failed",
          reasons.length
            ? `This downloaded audio cannot be clipped (${reasons.join(", ")}).`
            : "This downloaded audio cannot be clipped on this device.",
        );
      }

      try {
        await conversion.execute();
      } catch (error) {
        const code = isEncoderInitializationError(error)
          ? "encoder_init_failed"
          : isSourceReadError(error)
            ? "source_unreadable"
            : "clip_encode_failed";
        throw new PodcastClipAudioError(
          code,
          code === "encoder_init_failed"
            ? "The Podcast Clip audio encoder could not start."
            : code === "source_unreadable"
              ? "Downloaded Podcast audio became unreadable while creating the Clip."
              : "The Podcast Clip could not be encoded.",
          error,
        );
      }
      if (!target.buffer || target.buffer.byteLength === 0) {
        throw new PodcastClipAudioError(
          "clip_encode_failed",
          "The generated Clip contains no audio.",
        );
      }
      return new Blob([target.buffer], {
        type: PODCAST_CLIP_UPLOAD_MIME_TYPE,
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      input.dispose();
    },
  };
}

export async function cutPodcastClip({
  audioUrl,
  startSeconds,
  endSeconds,
}: CutPodcastClipInput): Promise<Blob> {
  validatePodcastClipBounds({ startSeconds, endSeconds });
  const cutter = await createPodcastClipCutter(audioUrl);
  try {
    return await cutter.cut({ startSeconds, endSeconds });
  } finally {
    cutter.dispose();
  }
}

export async function sha256PodcastClip(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await blob.arrayBuffer(),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
