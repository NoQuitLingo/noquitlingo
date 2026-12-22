import { PODCAST_CLIP_MAX_BYTES } from "@noquitlingo/shared/local-data";

export const PODCAST_CLIP_WAVEFORM_PEAKS = 64;

/** Only sample the verified local audio lease already used by Clip Review. */
export async function sampleLocalPodcastClipWaveform(
  uri: string,
  signal: AbortSignal,
): Promise<number[] | undefined> {
  if (!uri.startsWith("blob:") && !uri.startsWith("lumoralingo-media:")) return;
  const response = await fetch(uri, { signal });
  const size = Number(response.headers.get("content-length"));
  if (!response.ok || size <= 0 || size > PODCAST_CLIP_MAX_BYTES) {
    await response.body?.cancel();
    return;
  }
  const bytes = await response.arrayBuffer();
  if (signal.aborted || bytes.byteLength !== size) return;
  const audio = await new OfflineAudioContext(1, 1, 8_000).decodeAudioData(
    bytes,
  );
  if (signal.aborted || audio.duration > 31) return;
  const samples = audio.getChannelData(0);
  const binCount = PODCAST_CLIP_WAVEFORM_PEAKS;
  return Array.from({ length: binCount }, (_, index) => {
    const start = Math.floor((index * samples.length) / binCount);
    const end = Math.floor(((index + 1) * samples.length) / binCount);
    let peak = 0;
    for (let sample = start; sample < end; sample++)
      peak = Math.max(peak, Math.abs(samples[sample]));
    return Math.max(2, Math.min(31, Math.round(peak * 31)));
  });
}
