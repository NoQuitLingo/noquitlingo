export const PODCAST_CLIP_UPLOAD_MIME_TYPE = "audio/x-matroska";
export const PODCAST_CLIP_UPLOAD_EXTENSION = "mkv";

export interface CutPodcastClipInput {
  audioUrl: string;
  startSeconds: number;
  endSeconds: number;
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

export async function cutPodcastClip({
  audioUrl,
  startSeconds,
  endSeconds,
}: CutPodcastClipInput): Promise<Blob> {
  validatePodcastClipBounds({ startSeconds, endSeconds });
  if (!audioUrl.trim()) {
    throw new Error("Downloaded Podcast audio is unavailable.");
  }

  const {
    ALL_FORMATS,
    BufferTarget,
    Conversion,
    Input,
    MkvOutputFormat,
    Output,
    UrlSource,
  } = await import("mediabunny");
  const input = new Input({
    formats: ALL_FORMATS,
    source: new UrlSource(audioUrl, {
      requestInit: { credentials: "include" },
      maxCacheSize: 16 * 1024 * 1024,
    }),
  });
  try {
    if (!(await input.canRead()) || !(await input.getPrimaryAudioTrack())) {
      throw new Error(
        "Downloaded Podcast audio cannot be decoded on this device.",
      );
    }
    const target = new BufferTarget();
    const output = new Output({
      // Matroska accepts the common Podcast codecs (MP3, AAC, Opus, Vorbis)
      // and lets us trim by remuxing packets. The backend owns the single
      // canonical AAC/M4A transcode, so the client does not need WebCodecs.
      format: new MkvOutputFormat(),
      target,
    });
    const conversion = await Conversion.init({
      input,
      output,
      tracks: "primary",
      trim: { start: startSeconds, end: endSeconds },
      video: { discard: true },
    });
    if (!conversion.isValid) {
      const reasons = conversion.discardedTracks
        .map(({ reason }) => reason)
        .join(", ");
      throw new Error(
        reasons
          ? `This downloaded audio cannot be clipped (${reasons}).`
          : "This downloaded audio cannot be clipped on this device.",
      );
    }
    await conversion.execute();
    if (!target.buffer || target.buffer.byteLength === 0) {
      throw new Error("The generated Clip contains no audio.");
    }
    return new Blob([target.buffer], { type: PODCAST_CLIP_UPLOAD_MIME_TYPE });
  } finally {
    input.dispose();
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
