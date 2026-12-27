import { createAligner } from "./alignment.mjs";
import { createCtc } from "./funasr.mjs";

// Bound the attention and CTC matrices for long episodes. Cut near a quiet
// point, without deleting any PCM. This boundary is never a word timestamp.
export function* speechClips(pcm) {
  let start = 0;
  while (start < pcm.length) {
    let end = pcm.length;
    if (end - start > 60 * 16000) {
      let min = Infinity;
      for (
        let pos = start + 40 * 16000;
        pos < start + 50 * 16000;
        pos += 1600
      ) {
        let power = 0;
        for (let i = pos; i < pos + 1600; i++) power += pcm[i] * pcm[i];
        if (power < min) {
          min = power;
          end = pos + 800;
        }
      }
    }
    yield { offsetMs: start / 16, pcm: pcm.subarray(start, end) };
    start = end;
  }
}

async function recognizeAligned(model, pcm, options, align) {
  const session = model.createSession({ nThreads: 4 });
  const words = [],
    parts = [];
  try {
    for (const { offsetMs, pcm: clip } of speechClips(pcm)) {
      const result = await session.run(clip, {
        ...options,
        timestamps: "none",
      });
      if (result.aborted !== false || result.truncated !== false)
        throw new Error("Incomplete recognition");
      const text = result.text.trim().normalize("NFC");
      if (!text) continue;
      const timed = await align(clip, text);
      if (!timed.length) throw new Error("Missing alignment");
      for (const { text, t0Ms, t1Ms } of timed) {
        if (t0Ms < 0 || t1Ms <= t0Ms || t1Ms > Math.ceil(clip.length / 16))
          throw new Error("Invalid clip timing");
        words.push({ text, t0Ms: offsetMs + t0Ms, t1Ms: offsetMs + t1Ms });
      }
      parts.push(text);
    }
  } finally {
    session.dispose();
  }
  return {
    text: parts.join("\n"),
    words,
    timestampKind: "word",
    aborted: false,
    truncated: false,
  };
}

export async function recognizePodcast(
  koffi,
  model,
  pcm,
  { id, dependencies },
) {
  if (
    id === "qwen3-asr-1.7b" &&
    model.arch === "qwen3_asr" &&
    model.variant === "qwen3-asr-1.7b"
  ) {
    return recognizeAligned(
      model,
      pcm,
      { task: "transcribe", language: "en" },
      createAligner(koffi, dependencies),
    );
  }
  if (
    id === "fun-asr-nano-2512" &&
    model.arch === "funasr_nano" &&
    model.variant === "fun-asr-nano-2512"
  ) {
    const ctc = await createCtc(koffi, dependencies);
    try {
      return await recognizeAligned(model, pcm, { itn: "on" }, ctc.align);
    } finally {
      await ctc.dispose();
    }
  }
  if ((id !== "nano" && id !== "full") || model.arch !== "cohere_v2")
    throw new Error("Unexpected ASR model");
  const result = await model.transcribe(pcm, {
    timestamps: "word",
    transcriptStyle: "verbatim",
  });
  return {
    text: result.text,
    words: result.words.map(({ text, t0Ms, t1Ms }) => ({ text, t0Ms, t1Ms })),
    timestampKind: result.timestampKind,
    aborted: result.aborted,
    truncated: result.truncated,
  };
}
