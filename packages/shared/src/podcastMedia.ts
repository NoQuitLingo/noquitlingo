/** Public podcast media policy. Local/runtime-owned URLs use their own ports. */
export const INSECURE_PODCAST_AUDIO = "insecure_audio_source" as const;

export class InsecurePodcastAudioError extends Error {
  readonly code = INSECURE_PODCAST_AUDIO;
  readonly recoverable = false;

  constructor() {
    super("Unencrypted podcast audio is not supported.");
  }
}

export function assertSecurePodcastAudioUrl(value: string): void {
  const url = new URL(value);
  if (url.protocol === "http:") throw new InsecurePodcastAudioError();
  if (url.protocol !== "https:") {
    throw new Error("Unsupported podcast audio URL.");
  }
}

/** Only positive policy evidence; generic network/MediaError text proves nothing. */
export function isInsecurePodcastAudioError(error: unknown): boolean {
  const visit = (value: unknown, depth: number): boolean => {
    if (!value || typeof value !== "object" || depth > 3) return false;
    const record = value as Record<string, unknown>;
    if (
      record.error === "podcast.audio.insecure" ||
      record.code === "podcast.audio.insecure" ||
      record.code === INSECURE_PODCAST_AUDIO ||
      record.error_code === INSECURE_PODCAST_AUDIO ||
      record.errorCode === INSECURE_PODCAST_AUDIO ||
      record.errorCodeName === "ERROR_CODE_IO_CLEARTEXT_NOT_PERMITTED" ||
      record.code === "-1022" ||
      record.code === -1022
    )
      return true;
    return [record.details, record.detail, record.cause, record.error].some(
      (nested) => visit(nested, depth + 1),
    );
  };
  return visit(error, 0);
}
