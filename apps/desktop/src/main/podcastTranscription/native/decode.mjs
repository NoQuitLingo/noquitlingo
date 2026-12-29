// Import only after transcribe-cpp has configured Koffi's worker stack.
import { join } from "node:path";
import koffi from "koffi";
import { isPodcastAudioPath, transcriberTarget } from "./platform.mjs";

export const SAMPLE_RATE = 16_000;
const MAX_SAMPLES = 2 * 3600 * SAMPLE_RATE;
const target = transcriberTarget(process.platform, process.arch);
const driveType =
  process.platform === "win32"
    ? koffi
        .load(join(process.env.SystemRoot, "System32", "kernel32.dll"))
        .func("uint32_t GetDriveTypeW(const char16_t *)")
    : undefined;

koffi.proto("bool PodcastPcm(const float *samples, size_t count)");
const decode = koffi
  .load(join(import.meta.dirname, target.decoder))
  .func(
    "bool podcast_decode(const char16_t *path, size_t length, PodcastPcm *emit)",
  );

export function decodePodcast(path) {
  if (
    !isPodcastAudioPath(path) ||
    (driveType && ![2, 3, 5, 6].includes(driveType(path.slice(0, 2) + "\\")))
  )
    throw new Error("Local podcast file required");

  // Rust owns the current chunk only for this synchronous callback. Electron
  // forbids external ArrayBuffers; retain one bounded copy in the worker.
  const data = new ArrayBuffer(0, { maxByteLength: MAX_SAMPLES * 4 });
  let used = 0;
  const ok = decode(path, path.length, (samples, count) => {
    if (!samples || !count || count > MAX_SAMPLES - used) return false;
    const next = (used + count) * 4;
    if (next > data.byteLength)
      data.resize(Math.min(MAX_SAMPLES * 4, next + 1024 * 1024));
    new Float32Array(data, used * 4, count).set(
      koffi.decode(samples, "float", count),
    );
    used += count;
    return true;
  });
  if (!ok || !used) throw new Error("Invalid or oversized podcast audio");
  data.resize(used * 4);
  return new Float32Array(data, 0, used);
}
