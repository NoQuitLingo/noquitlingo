import { strFromU8, unzipSync } from "fflate";
import { NANO_VOICES, type NanoVoiceId } from "./catalog";

const ROWS = 510;
const WIDTH = 256;
const BYTE_LENGTH = ROWS * WIDTH * 4;

/** Reads only the fixed float32 NPY layout shipped in Nano's English NPZ pack. */
function readVoice(data: Uint8Array): Float32Array {
  if (data.length < 12 || strFromU8(data.subarray(0, 6), true) !== "\x93NUMPY")
    throw new Error("Invalid Nano voice data");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const major = data[6];
  if (major !== 1 && major !== 2)
    throw new Error("Unsupported Nano voice format");
  const start = major === 1 ? 10 : 12;
  const headerLength =
    major === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
  const offset = start + headerLength;
  const header = strFromU8(data.subarray(start, offset));
  if (
    !/'descr':\s*'<f4'/.test(header) ||
    !/'fortran_order':\s*False/.test(header) ||
    !/'shape':\s*\(510,\s*256\)/.test(header) ||
    data.length !== offset + BYTE_LENGTH
  )
    throw new Error("Unexpected Nano voice shape");
  // ZIP entries need not be four-byte aligned. Copy into an aligned, owned buffer.
  return new Float32Array(data.slice(offset).buffer);
}

export function readNanoVoices(
  bytes: Uint8Array,
): Record<NanoVoiceId, Float32Array> {
  const entries = unzipSync(bytes);
  return Object.fromEntries(
    NANO_VOICES.map(({ id }) => {
      const entry = entries[`${id}.npy`];
      if (!entry) throw new Error("Nano voice pack is incomplete");
      return [id, readVoice(entry)];
    }),
  ) as Record<NanoVoiceId, Float32Array>;
}

export function nanoStyle(
  voices: Record<NanoVoiceId, Float32Array>,
  voice: NanoVoiceId,
  tokenCount: number,
): Float32Array {
  const row = tokenCount - 1;
  if (row < 0 || row >= ROWS)
    throw new Error("Pronunciation text chunk is too long");
  const style = voices[voice].subarray(row * WIDTH, (row + 1) * WIDTH);
  if (style.length !== WIDTH || !style.every(Number.isFinite))
    throw new Error("Invalid Nano voice style");
  return style;
}
