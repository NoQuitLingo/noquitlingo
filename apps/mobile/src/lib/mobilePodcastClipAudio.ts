import { File, FileMode } from "expo-file-system";
import ClipWaveform from "../../modules/clip-waveform";
import * as FileSystem from "expo-file-system/legacy";
import { CryptoDigestAlgorithm, digest, randomUUID } from "expo-crypto";
import {
  type PodcastClipAudioStorage,
  PODCAST_CLIP_MAX_BYTES,
} from "@lumoralingo/shared/local-data";

const validKey = (key: string) =>
  /^[a-f0-9]{64}-[1-9][0-9]{0,15}-[a-f0-9]{64}\.m4a$/.test(key);
function root() {
  if (!FileSystem.documentDirectory)
    throw new Error("Clip storage unavailable");
  return `${FileSystem.documentDirectory}client-content/podcast-clips/`;
}
function pathFor(key: string) {
  if (!validKey(key)) throw new Error("Invalid Clip identity");
  return `${root()}${key}`;
}
// A derivative of immutable, verified bytes, never an audio source or an admission
// credential. The path already includes the account/backend, asset ID and SHA.
const peakSuffix = ".peaks-v1";
const peakCount = 192;
const preparing = new Map<string, Promise<Uint8Array | null>>();
async function loadMobilePodcastClipWaveform(
  uri: string,
): Promise<Uint8Array | null> {
  const key = uri.slice(uri.lastIndexOf("/") + 1);
  if (!validKey(key) || uri !== pathFor(key)) return null;
  const pending = preparing.get(uri);
  if (pending) return pending;
  const load = async () => {
    const cache = new File(uri + peakSuffix);
    try {
      if (cache.size === peakCount) {
        const bytes = await cache.bytes();
        if (bytes.length === peakCount) return bytes;
      }
    } catch {
      /* A missing or incomplete cache is rebuildable. */
    }
    if (!ClipWaveform) return null;
    const values = await ClipWaveform.peaks(uri, peakCount);
    if (
      values.length !== peakCount ||
      !values.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    )
      return null;
    const peaks = Uint8Array.from(values);
    try {
      cache.write(peaks);
    } catch {
      /* Playback and this envelope still work if storage is full. */
    }
    return peaks;
  };
  const result = load()
    .catch(() => null)
    .finally(() => preparing.delete(uri));
  preparing.set(uri, result);
  return result;
}
export function createMobilePodcastClipAudioStorage(): PodcastClipAudioStorage {
  return {
    async sha256(bytes) {
      const hash = await digest(
        CryptoDigestAlgorithm.SHA256,
        new Uint8Array(bytes),
      );
      return Array.from(new Uint8Array(hash), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
    },
    files: {
      async read(key) {
        const path = pathFor(key),
          info = await FileSystem.getInfoAsync(path);
        if (
          !info.exists ||
          info.isDirectory ||
          info.size < 12 ||
          info.size > PODCAST_CLIP_MAX_BYTES
        )
          return null;
        const handle = new File(path).open(FileMode.ReadOnly);
        try {
          if (handle.size !== info.size) return null;
          const bytes = new Uint8Array(info.size);
          for (let offset = 0; offset < bytes.length; offset += 256 * 1024) {
            const length = Math.min(256 * 1024, bytes.length - offset),
              chunk = handle.readBytes(length);
            if (chunk.length !== length) return null;
            bytes.set(chunk, offset);
            if (offset + length < bytes.length)
              await new Promise<void>((resolve) => setTimeout(resolve, 0));
          }
          return bytes;
        } finally {
          handle.close();
        }
      },
      async write(key, bytes) {
        const destination = pathFor(key);
        if (bytes.length < 12 || bytes.length > PODCAST_CLIP_MAX_BYTES)
          throw new Error("Invalid Clip bytes");
        await FileSystem.makeDirectoryAsync(root(), { intermediates: true });
        const temporary = `${root()}${key}.${randomUUID()}.tmp`;
        try {
          const file = new File(temporary);
          file.create({ overwrite: false });
          const handle = file.open(FileMode.WriteOnly);
          try {
            for (let offset = 0; offset < bytes.length; offset += 256 * 1024) {
              handle.writeBytes(bytes.subarray(offset, offset + 256 * 1024));
              if (offset + 256 * 1024 < bytes.length)
                await new Promise<void>((resolve) => setTimeout(resolve, 0));
            }
          } finally {
            handle.close();
          }
          await FileSystem.deleteAsync(destination, { idempotent: true });
          await FileSystem.moveAsync({ from: temporary, to: destination });
        } finally {
          await FileSystem.deleteAsync(temporary, { idempotent: true }).catch(
            () => undefined,
          );
        }
      },
      async open(key) {
        const uri = pathFor(key),
          info = await FileSystem.getInfoAsync(uri);
        return info.exists && !info.isDirectory
          ? {
              uri,
              waveform: () => loadMobilePodcastClipWaveform(uri),
              release() {},
            }
          : null;
      },
      async remove(key) {
        const uri = pathFor(key);
        await FileSystem.deleteAsync(uri + peakSuffix, { idempotent: true });
        await FileSystem.deleteAsync(uri, { idempotent: true });
      },
      async list(prefix) {
        if (!/^[a-f0-9]{64}-$/.test(prefix))
          throw new Error("Invalid Clip scope");
        await FileSystem.makeDirectoryAsync(root(), { intermediates: true });
        const names = await FileSystem.readDirectoryAsync(root());
        for (const name of names) {
          if (
            name.startsWith(prefix) &&
            /^[a-f0-9]{64}-[1-9][0-9]{0,15}-[a-f0-9]{64}\.m4a\.[a-f0-9-]{36}\.tmp$/.test(
              name,
            )
          )
            await FileSystem.deleteAsync(`${root()}${name}`, {
              idempotent: true,
            });
        }
        return names.filter(
          (name) => name.startsWith(prefix) && validKey(name),
        );
      },
    },
  };
}
