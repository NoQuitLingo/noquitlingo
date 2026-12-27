import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";

// GPT-2 byte alphabet used by both the Whisper vocabulary and Qwen BPE.
let extra = 256;
export const alphabet = Array.from({ length: 256 }, (_, b) =>
  String.fromCodePoint(
    b < 33 || (b > 126 && b < 161) || b === 173 ? extra++ : b,
  ),
);

function indexWeights(path) {
  const file = openSync(path, "r");
  try {
    const size = Buffer.alloc(8);
    if (readSync(file, size) !== 8 || size.readBigUInt64LE() !== 88160n)
      throw new Error("Invalid aligner header");
    const data = Buffer.alloc(88160);
    if (readSync(file, data) !== data.length)
      throw new Error("Truncated aligner header");
    const lines = [];
    for (const [name, tensor] of Object.entries(JSON.parse(data.toString()))) {
      if (name === "__metadata__") continue;
      const [rows, ...dims] = tensor.shape;
      const cols = dims.reduce((a, b) => a * b, 1);
      const [start, end] = tensor.data_offsets;
      if (tensor.dtype !== "BF16" || end - start !== rows * cols * 2)
        throw new Error("Invalid aligner tensor");
      lines.push([name, 8 + data.length + start, rows, cols].join(" "));
    }
    return Buffer.from(lines.join("\n"));
  } finally {
    closeSync(file);
  }
}

// Same English-hint word list as the backend's HF alignment processor.
// Preserve punctuation in the transcript. Do not pass special tokens supplied
// by recognized text through the tokenizer.
export function alignmentWords(text) {
  return text
    .replace(/(\p{Script=Han})/gu, " $1 ")
    .split(/\s+/u)
    .map((word) => word.replace(/[^\p{L}\p{N}']/gu, ""))
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
}

function tokenizer(path) {
  const {
    model: { vocab, merges },
  } = JSON.parse(readFileSync(path, "utf8"));
  const ranks = new Map(
    merges.map(([left, right], i) => [left + "\0" + right, i]),
  );
  function bpe(piece) {
    const units = Array.from(Buffer.from(piece), (byte) => alphabet[byte]);
    while (true) {
      let at = -1,
        best = Infinity;
      for (let i = 0; i + 1 < units.length; i++) {
        const rank = ranks.get(units[i] + "\0" + units[i + 1]);
        if (rank < best) {
          at = i;
          best = rank;
        }
      }
      if (at < 0) break;
      units.splice(at, 2, units[at] + units[at + 1]);
    }
    return units.map((unit) => {
      if (!Object.hasOwn(vocab, unit))
        throw new Error("Unknown alignment token");
      return vocab[unit];
    });
  }
  return (words, samples) => {
    const frames = Math.floor(samples / 160);
    const count = Math.floor(frames / 100) * 13 + Math.ceil((frames % 100) / 8);
    const prompt = [151669, ...Array(count).fill(151676), 151670];
    for (const word of words) {
      if (word.length > 512) throw new Error("Alignment word too long");
      const pieces = word
        .normalize("NFC")
        .match(/'(?:s|t|re|ve|m|ll|d)|'?\p{L}+|\p{N}|'+/giu);
      for (const piece of pieces) prompt.push(...bpe(piece));
      prompt.push(151705, 151705);
    }
    return Uint32Array.from(prompt);
  };
}

const classes = 5000;
const period = 80;

// Constrained maximum-likelihood decoding on the model's 80 ms grid.
// Adjacent words can share an endpoint, not an interval. Argmax (even
// top-two decoding) can reverse boundaries in fast speech. Keep supported
// alternatives, never interpolate across a missing or out-of-bounds word.
export function decodeAlignment(logits, words, durationMs) {
  if (!words.length || logits.length !== words.length * 2 * classes)
    throw new Error("Missing alignment output");
  let paths = [{ score: 0, time: 0 }];
  for (let i = 0; i < words.length * 2; i++) {
    const row = logits.subarray(i * classes, (i + 1) * classes);
    // Drop the low-probability tail, including flat (uninformative)
    // distributions. The normalizer cancels when comparing paths.
    const peak = Math.max(...row);
    let mass = 0;
    for (const logit of row) mass += Math.exp(logit - peak);
    if (!Number.isFinite(mass)) throw new Error("Invalid alignment score");
    const threshold = peak + Math.log(mass * 0.001);
    const next = [];
    let prev,
      j = 0;
    for (let bin = 0; bin < classes && bin * period <= durationMs; bin++) {
      if (row[bin] < threshold) continue;
      const time = bin * period;
      while (
        j < paths.length &&
        (i % 2 ? paths[j].time < time : paths[j].time <= time)
      ) {
        if (!prev || paths[j].score > prev.score) prev = paths[j];
        j++;
      }
      if (prev) next.push({ score: prev.score + row[bin], time, prev });
    }
    if (!next.length) throw new Error("Unaligned speech");
    paths = next;
  }
  let path = paths.reduce((best, p) => (p.score > best.score ? p : best));
  const result = [];
  for (let i = words.length - 1; i >= 0; i--) {
    result.push({ text: words[i], t0Ms: path.prev.time, t1Ms: path.time });
    path = path.prev.prev;
  }
  return result.reverse();
}

// Shared by recognizers without native timing. The model is read layer by
// layer. All prompts, audio, logits and text stay inside the utility process.
export function createAligner(koffi, { weights, tokenizer: path }) {
  const align = koffi
    .load(join(import.meta.dirname, "qwen-aligner.dll"))
    .func(
      "bool qwen_align(const char16_t *, size_t, const uint8_t *, size_t, const float *, size_t, const uint32_t *, size_t, _Out_ float *, size_t)",
    );
  const index = indexWeights(weights);
  const makePrompt = tokenizer(path);
  return (pcm, text) => {
    const words = alignmentWords(text);
    if (!words.length || words.length > 1024)
      throw new Error("Unsupported alignment length");
    const prompt = makePrompt(words, pcm.length);
    const logits = new Float32Array(words.length * 2 * classes);
    if (
      !align(
        weights,
        weights.length,
        index,
        index.length,
        pcm,
        pcm.length,
        prompt,
        prompt.length,
        logits,
        logits.length,
      )
    )
      throw new Error("Alignment failed");
    return decodeAlignment(logits, words, pcm.length / 16);
  };
}
