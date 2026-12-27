// Deterministic inference frontend. 16 kHz mono, HTK-style log-power fbank, LFR 7/6.
// Fun-ASR-Nano-2512 CTC export (K2), FunASR WavFrontend; no noise injection.
import assert from "node:assert/strict";
const N = 512,
  frame = 400,
  hop = 160,
  bins = 80;
const rev = Int32Array.from({ length: N }, (_, x) => {
  let y = 0;
  for (let i = 0; i < 9; i++) {
    y = (y << 1) | (x & 1);
    x >>= 1;
  }
  return y;
});
const cos = Float64Array.from({ length: N >> 1 }, (_, i) =>
  Math.cos((-2 * Math.PI * i) / N),
);
const sin = Float64Array.from({ length: N >> 1 }, (_, i) =>
  Math.sin((-2 * Math.PI * i) / N),
);
const window = Float64Array.from(
  { length: frame },
  (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (frame - 1)),
);
const mel = (hz) => 1127 * Math.log1p(hz / 700),
  low = mel(20),
  step = (mel(8000) - low) / (bins + 1);
const weights = Array.from({ length: bins }, (_, i) => {
  const a = [];
  for (let k = 0; k < N / 2; k++) {
    const w = 1 - Math.abs((mel((16000 * k) / N) - low) / step - (i + 1));
    if (w > 0) a.push([k, w]);
  }
  return a;
});
function transform(r, i) {
  for (let width = 2; width <= N; width *= 2) {
    const half = width >> 1,
      delta = N / width;
    for (let a = 0; a < N; a += width)
      for (let pos = 0; pos < half; pos++) {
        const b = a + pos,
          c = b + half,
          t = delta * pos,
          u = r[c] * cos[t] - i[c] * sin[t],
          v = r[c] * sin[t] + i[c] * cos[t];
        r[c] = r[b] - u;
        i[c] = i[b] - v;
        r[b] += u;
        i[b] += v;
      }
  }
}
export function featureMatrix(pcm) {
  const T = 1 + Math.floor((pcm.length - frame) / hop);
  assert(T > 0);
  const base = new Float32Array(T * bins),
    r = new Float64Array(N),
    im = new Float64Array(N);
  for (let t = 0; t < T; t++) {
    const start = t * hop;
    let dc = 0;
    for (let n = 0; n < frame; n++) dc += pcm[start + n];
    dc /= frame;
    let prev = (pcm[start] - dc) * 32768;
    r.fill(0);
    im.fill(0);
    for (let n = 0; n < frame; n++) {
      const x = (pcm[start + n] - dc) * 32768;
      r[rev[n]] = (x - 0.97 * prev) * window[n];
      prev = x;
    }
    transform(r, im);
    for (let k = 0; k < N / 2; k++) r[k] = r[k] * r[k] + im[k] * im[k];
    for (let j = 0; j < bins; j++) {
      let sum = 0;
      for (const [k, w] of weights[j]) sum += r[k] * w;
      base[t * bins + j] = Math.log(Math.max(sum, 2 ** -23));
    }
  }
  const frames = Math.ceil(T / 6),
    data = new Float32Array(frames * 560);
  for (let t = 0; t < frames; t++)
    for (let w = 0; w < 7; w++) {
      const j = Math.max(0, Math.min(T - 1, 6 * t + w - 3)) * 80;
      data.set(base.subarray(j, j + bins), (t * 7 + w) * 80);
    }
  return { frames, data };
}
