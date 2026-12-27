import { createRequire } from "node:module";
import { join } from "node:path";
import { featureMatrix } from "./fbank.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Nano's own multilingual.tiktoken and pattern, NOT the generative Qwen vocabulary.
function tokenizer(path) {
  const ranks = new Map(),
    byId = [];
  for (const row of readFileSync(path, "utf8").trim().split(/\r?\n/)) {
    const [b64, n] = row.split(" "),
      bytes = Buffer.from(b64, "base64");
    ranks.set(bytes.toString("latin1"), Number(n));
    byId[Number(n)] = bytes;
  }
  assert.equal(ranks.size, 58836);
  const encode = (text) => {
    const ids = [];
    for (const part of text.match(
      /'s|'t|'re|'ve|'m|'ll|'d| ?\p{L}+| ?\p{N}+| ?[^\s\p{L}\p{N}]+|\s+(?!\S)|\s+/gu,
    ) ?? []) {
      const bytes = Buffer.from(part, "utf8").toString("latin1");
      if (ranks.has(bytes)) {
        ids.push(ranks.get(bytes));
        continue;
      }
      if (bytes.length > 2048) throw new Error("Token too long");
      const pieces = bytes.split("");
      for (;;) {
        let i = -1,
          min = Infinity;
        for (let j = 0; j + 1 < pieces.length; j++) {
          const rank = ranks.get(pieces[j] + pieces[j + 1]);
          if (rank < min) {
            i = j;
            min = rank;
          }
        }
        if (i < 0) break;
        pieces.splice(i, 2, pieces[i] + pieces[i + 1]);
      }
      for (const p of pieces) {
        assert(ranks.has(p));
        ids.push(ranks.get(p));
      }
    }
    assert.equal(Buffer.concat(ids.map((i) => byId[i])).toString("utf8"), text);
    return ids;
  };
  return { encode, byId };
}

// Viterbi over Nano's own encoder + CTC head. The same per-frame log-softmax
// normalizer occurs in every path and can be omitted. Repeated IDs require a
// blank between them. Blank frames are not assigned to surrounding words.
export function ctcIntervals(logits, frames, target) {
  const classes = 60515,
    blank = 60514;
  const n = target.length,
    states = 2 * n + 1;
  if (!n || frames < n || logits.length !== classes * frames)
    throw new Error("Incomplete CTC output");
  const at = (s) => (s % 2 ? target[s >> 1] : blank);
  const back = new Uint8Array(frames * states);
  let prev = new Float64Array(states).fill(-Infinity),
    cur = new Float64Array(states);
  prev[0] = logits[blank];
  prev[1] = logits[target[0]];
  for (let t = 1; t < frames; t++) {
    for (let s = 0; s < states; s++) {
      let best = s;
      if (s && prev[s - 1] > prev[best]) best = s - 1;
      if (s > 1 && s % 2 && at(s) !== at(s - 2) && prev[s - 2] > prev[best])
        best = s - 2;
      cur[s] = prev[best] + logits[t * classes + at(s)];
      back[t * states + s] = s - best;
    }
    [prev, cur] = [cur, prev];
  }
  let state = prev[states - 1] > prev[states - 2] ? states - 1 : states - 2;
  if (!Number.isFinite(prev[state])) throw new Error("No CTC path");
  const intervals = Array.from(target, () => ({}));
  for (let t = frames - 1; t >= 0; t--) {
    if (state % 2) {
      const token = intervals[state >> 1];
      token.t0Ms = t * 60;
      token.t1Ms ??= (t + 1) * 60;
    }
    state -= back[t * states + state];
  }
  return intervals;
}

function tokenWords(ids, byId, times, durationMs) {
  const decoder = new TextDecoder("utf-8", { fatal: true }),
    words = [];
  let first = 0;
  for (const [i, id] of ids.entries()) {
    const text = decoder.decode(byId[id], { stream: true });
    if (!text) continue;
    const t0Ms = times[first].t0Ms;
    // A final LFR frame can extend past the last PCM sample.
    const t1Ms = Math.min(times[i].t1Ms, durationMs);
    const word = words.at(-1);
    if (
      word &&
      /^[\p{L}\p{N}\p{M}]/u.test(text) &&
      /[\p{L}\p{N}\p{M}]$/u.test(word.text) &&
      !/^\p{Script=Han}/u.test(text)
    ) {
      word.text += text;
      word.t1Ms = t1Ms;
    } else words.push({ text, t0Ms, t1Ms });
    first = i + 1;
  }
  decoder.decode();
  return words;
}

export async function createCtc(koffi, { ctc, tokenizer: path }) {
  if (process.env.ORT_DISABLE_TELEMETRY !== "1")
    throw new Error("Invalid local runtime");
  const dir = join(import.meta.dirname, "node_modules", "onnxruntime-node");
  const bin = join(dir, "bin/napi-v6/win32/x64");
  const add = koffi
    .load("kernel32.dll")
    .func("void *AddDllDirectory(const char16_t *)");
  if (!add(bin)) throw new Error("Missing CTC runtime");
  const ort = createRequire(import.meta.url)(dir);
  if (ort.env.versions.node !== "1.31.1")
    throw new Error("Unexpected CTC runtime");
  const { encode, byId } = tokenizer(path);
  const session = await ort.InferenceSession.create(ctc, {
    executionProviders: ["cpu"],
    intraOpNumThreads: 4,
    interOpNumThreads: 1,
    executionMode: "sequential",
  });
  return {
    dispose: () => session.release(),
    async align(pcm, text) {
      const ids = encode(text);
      const { data, frames } = featureMatrix(pcm);
      const { logits } = await session.run({
        x: new ort.Tensor("float32", data, [1, frames, 560]),
      });
      try {
        assert.deepEqual(logits.dims, [1, frames, 60515]);
        return tokenWords(
          ids,
          byId,
          ctcIntervals(logits.data, frames, ids),
          Math.ceil(pcm.length / 16),
        );
      } finally {
        logits.dispose();
      }
    },
  };
}
