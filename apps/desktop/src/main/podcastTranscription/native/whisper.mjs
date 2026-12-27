import { readFileSync } from "node:fs";
import { join } from "node:path";
import { alphabet } from "./alignment.mjs";

// 16 kHz mono. Cut only on native speech boundaries, concatenate speech
// for the 30 s encoder, and retain a map back to the original sample clock.
function* batches(pcm, regions) {
  let previous = 0,
    count = 0,
    clips = [];
  for (const { startSample: start, endSample: end } of regions) {
    const length = end - start;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < previous ||
      length <= 0 ||
      end > pcm.length ||
      length > 480000
    )
      throw new Error("Invalid speech region");
    if (count + length > 480000) {
      yield clips;
      clips = [];
      count = 0;
    }
    clips.push({ start, end, from: count, to: count + length });
    count += length;
    previous = end;
  }
  if (count) yield clips;
}

const bytes = new Map(alphabet.map((s, i) => [s, i]));

// A UTF-8 character can span several tokens. Never split one token's timing
// among characters, and never count a byte fragment as an independent word.
export function whisperWords(vocabulary, ids, jumps, clips) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const pieces = [];
  let first = 0;
  for (let i = 0; i < ids.length; i++) {
    const token = vocabulary[ids[i]];
    if (!token) throw new Error("Unknown Whisper token");
    const octets = Uint8Array.from(token, (char) => {
      if (!bytes.has(char)) throw new Error("Invalid Whisper byte");
      return bytes.get(char);
    });
    const text = decoder.decode(octets, { stream: true });
    if (!text) continue;
    const start = jumps[first] * 320,
      end = jumps[i + 1] * 320;
    first = i + 1;
    const previous = pieces.at(-1);
    if (
      previous &&
      !/^\s|^[^\p{L}\p{N}\p{M}]+$|^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(
        text,
      ) &&
      /[\p{L}\p{M}\p{N}]$/u.test(previous.text)
    ) {
      previous.text += text;
      previous.end = end;
    } else pieces.push({ text, start, end });
  }
  decoder.decode();
  const words = [];
  let text = "",
    lastClip;
  for (const piece of pieces) {
    if (/[\p{L}\p{N}\p{M}]/u.test(piece.text)) {
      // DTW may begin on the trailing padding before a removed pause. Use
      // the speech interval containing the word's end; never span the cut.
      const clip = clips.find((c) => piece.end > c.from && piece.end <= c.to);
      if (!clip || piece.end <= piece.start)
        throw new Error("Missing DTW alignment");
      if (lastClip && lastClip !== clip) text += "\n";
      lastClip = clip;
      const at = (pos) => Math.round((clip.start + pos - clip.from) / 16);
      words.push({
        text: piece.text,
        t0Ms: at(Math.max(clip.from, piece.start)),
        t1Ms: at(piece.end),
      });
    }
    text += piece.text;
  }
  return { text: text.trim(), words };
}

export async function whisper(
  engine,
  koffi,
  pcm,
  { modelPath, dependencies: { vad: vadPath, vocabulary: path } },
) {
  const detector = await engine.TranscribeModel.load(vadPath, {
    backend: "cpu",
  });
  let regions;
  try {
    if (detector.vadInfo.sampleRate !== 16000)
      throw new Error("Unexpected VAD rate");
    const session = detector.createVadSession();
    try {
      ({ segments: regions } = await session.run(pcm, {
        minSpeechMs: 200,
        minSilenceMs: 480,
        speechPadMs: 160,
        maxSpeechMs: 28000,
      }));
    } finally {
      session.dispose();
    }
  } finally {
    detector.dispose();
  }

  const prefix = modelPath.slice(0, -".model.bin".length);
  const vocabulary = JSON.parse(readFileSync(path, "utf8"));
  const lib = koffi.load(join(import.meta.dirname, "podcast-whisper.dll"));
  const open = lib.func("void *whisper_open(const char16_t *)");
  const run = lib.func(
    "int whisper_align(void *, const float *, int, _Out_ int *, _Out_ int *)",
  );
  const close = lib.func("void whisper_close(void *)");
  const net = open(prefix);
  if (!net) throw new Error("Cannot load Whisper");
  const parts = [],
    words = [];
  try {
    for (const clips of batches(pcm, regions)) {
      const batch = new Float32Array(clips.at(-1).to);
      for (const { start, end, from } of clips)
        batch.set(pcm.subarray(start, end), from);
      const ids = new Int32Array(448),
        jumps = new Int32Array(449);
      const n = run(net, batch, batch.length, ids, jumps);
      if (n <= 0 || n >= 448) throw new Error("Incomplete Whisper result");
      const result = whisperWords(vocabulary, ids.subarray(0, n), jumps, clips);
      if (!result.words.length) throw new Error("Missing Whisper words");
      parts.push(result.text);
      words.push(...result.words);
    }
  } finally {
    close(net);
  }
  return {
    text: parts.join("\n"),
    words,
    timestampKind: "word",
    aborted: false,
    truncated: false,
  };
}
