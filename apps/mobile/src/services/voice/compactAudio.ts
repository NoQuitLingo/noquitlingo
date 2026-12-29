// Negotiated .ima transport. Keep capture, speaker and provider PCM clocks intact.
// Android is little-endian. Match audioop's IMA steps and high-nibble-first order.
const STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
  50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230,
  253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
  1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327,
  3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442,
  11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794,
  32767,
];
const INDEX_CHANGE = [-1, -1, -1, -1, 2, 4, 6, 8];
const RAW = 254;
const SILENCE = 255;

class ImaBlock {
  constructor(
    private sample: number,
    private index: number,
  ) {}

  decode(code: number) {
    const step = STEPS[this.index];
    let change = step >> 3;
    if (code & 4) change += step;
    if (code & 2) change += step >> 1;
    if (code & 1) change += step >> 2;
    this.index = Math.min(88, Math.max(0, this.index + INDEX_CHANGE[code & 7]));
    this.sample = Math.min(
      32767,
      Math.max(-32768, this.sample + (code & 8 ? -change : change)),
    );
    return this.sample;
  }

  encode(sample: number) {
    let code = sample < this.sample ? 8 : 0;
    let delta = Math.abs(sample - this.sample);
    let step = STEPS[this.index];
    for (let bit = 4; bit; bit >>= 1, step >>= 1) {
      if (delta >= step) {
        code |= bit;
        delta -= step;
      }
    }
    this.decode(code);
    return code;
  }
}

// Android's processed mic can produce a few PCM counts of noise in a quiet
// room. Use the existing duration-only packet only for a whole quiet block:
// peak <= -60 dBFS and RMS <= -72 dBFS. Never trim samples or gate on VAD.
function isSilence(samples: Int16Array, packQuiet: boolean) {
  if (!packQuiet || samples.length < 640) return !samples.some(Boolean);
  let energy = 0;
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    if (Math.abs(sample) > 32) return false;
    energy += sample * sample;
  }
  return energy <= samples.length * 8 * 8;
}

function encode(data: ArrayBuffer, packQuiet = false): ArrayBuffer {
  const samples = new Int16Array(data);
  if (samples.length < 4 || samples.length % 2) {
    const raw = new Uint8Array(data.byteLength + 1);
    raw[0] = RAW;
    raw.set(new Uint8Array(data), 1);
    return raw.buffer;
  }
  if (isSilence(samples, packQuiet)) {
    return Uint8Array.of(SILENCE, samples.length & 255, samples.length >> 8)
      .buffer;
  }
  // Transmit the first two samples intact. Every packet is independently decodable.
  const bits = 32 - Math.clz32(Math.abs(samples[1] - samples[0]));
  const index = Math.min(88, Math.max(0, (bits - 3) * 7));
  const block = new ImaBlock(samples[1], index);
  const bytes = new Uint8Array(5 + (samples.length - 2) / 2);
  bytes[0] = index;
  bytes.set(new Uint8Array(data, 0, 4), 1);
  for (let i = 2, j = 5; i < samples.length; i += 2) {
    bytes[j++] = (block.encode(samples[i]) << 4) | block.encode(samples[i + 1]);
  }
  return bytes.buffer;
}

function decode(data: ArrayBuffer): ArrayBuffer {
  const bytes = new Uint8Array(data);
  const tag = bytes[0];
  if (tag === RAW && bytes.length >= 3 && bytes.length % 2)
    return data.slice(1);
  if (tag === SILENCE && bytes.length === 3) {
    const frames = bytes[1] | (bytes[2] << 8);
    if (frames) return new ArrayBuffer(frames * 2);
  }
  if (tag > 88 || bytes.length < 6 || bytes.length > 32771)
    throw Error("invalid_audio_packet");
  const samples = new Int16Array(2 + (bytes.length - 5) * 2);
  new Uint8Array(samples.buffer).set(bytes.subarray(1, 5));
  const block = new ImaBlock(samples[1], tag);
  for (let i = 5, j = 2; i < bytes.length; i++) {
    samples[j++] = block.decode(bytes[i] >> 4);
    samples[j++] = block.decode(bytes[i] & 15);
  }
  return samples.buffer;
}

export const compactAudio = { encode, decode };
