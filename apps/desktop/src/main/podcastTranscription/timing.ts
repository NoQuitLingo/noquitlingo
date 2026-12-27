interface NativeTranscript {
  text: string;
  words: readonly { text: string; t0Ms: number; t1Ms: number }[];
  truncated: boolean;
  aborted: boolean;
  timestampKind: string;
}

interface TimedSpan {
  text_start: number;
  text_end: number;
  start_ms: number;
  end_ms: number;
}

interface TimedSegment {
  text: string;
  start_time: number;
  end_time: number;
  timed_spans: TimedSpan[];
}

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
const abbreviation = /\b(?:mr|mrs|ms|dr|prof|st|vs|e\.g|i\.e|u\.s|u\.k)\.$/iu;

// Compare only letters, marks and numbers, as in transcript_timing.py. Fold
// each code point separately (including expansions like ß → SS), retaining
// the distinction between dotless i and i in Unicode default case folding.
function lexicalKey(char: string): string {
  if (!/[\p{L}\p{M}\p{N}]/u.test(char)) return "";
  return char === "ı" ? char : char.toLowerCase().toUpperCase();
}

function speechWords(words: NativeTranscript["words"], durationMs: number) {
  const speech = [];
  let previousEnd = 0;
  for (const word of words) {
    if (typeof word?.text !== "string" || !word.text.isWellFormed()) {
      throw new Error("Invalid transcription word");
    }
    const { t0Ms, t1Ms } = word;
    if (
      !Number.isSafeInteger(t0Ms) ||
      !Number.isSafeInteger(t1Ms) ||
      t0Ms < 0 ||
      t1Ms < t0Ms ||
      t1Ms > durationMs
    ) {
      throw new Error("Invalid word timing");
    }
    const key = Array.from(word.text, lexicalKey).join("");
    if (!key) continue;
    if (t0Ms === t1Ms || t0Ms < previousEnd) {
      throw new Error("Missing or overlapping speech timing");
    }
    speech.push({ key, t0Ms, t1Ms });
    previousEnd = t1Ms;
  }
  if (!speech.length) throw new Error("Missing speech timing");
  return speech;
}

/** Project native word times onto the verbatim transcript, never model chunks. */
export function toTimedTranscript(
  result: NativeTranscript,
  durationMs: number,
) {
  if (
    result?.aborted !== false ||
    result.truncated !== false ||
    result.timestampKind !== "word" ||
    typeof result.text !== "string" ||
    !result.text.isWellFormed() ||
    !Array.isArray(result.words) ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0
  ) {
    throw new Error("Invalid or incomplete transcription result");
  }

  const words = speechWords(result.words, durationMs);
  const segments: TimedSegment[] = [];
  let wordIndex = 0;
  let matched = 0;
  let wordStart = 0;
  let text = "";
  let codePoints = 0;
  let spans: TimedSpan[] = [];

  for (const { segment, index } of sentences.segment(result.text)) {
    const piece = text ? segment : segment.trimStart();
    text += piece;
    for (const char of piece) {
      const offset = codePoints++;
      const key = lexicalKey(char);
      if (!key) continue;
      const word = words[wordIndex];
      if (!word?.key.startsWith(key, matched)) {
        throw new Error("Word timing does not match transcript text");
      }
      if (matched === 0) wordStart = offset;
      matched += key.length;
      if (matched === word.key.length) {
        spans.push({
          text_start: wordStart,
          text_end: offset + 1,
          start_ms: word.t0Ms,
          end_ms: word.t1Ms,
        });
        wordIndex++;
        matched = 0;
      }
    }

    // A native token may straddle a sentence break. Keep its single interval
    // intact, and attach punctuation-only ranges to a spoken segment.
    const last = index + segment.length === result.text.length;
    if (
      !spans.length ||
      matched !== 0 ||
      (!last &&
        (wordIndex === words.length || abbreviation.test(segment.trimEnd())))
    ) {
      continue;
    }
    segments.push({
      text: text.trimEnd(),
      start_time: spans[0].start_ms / 1000,
      end_time: spans[spans.length - 1].end_ms / 1000,
      timed_spans: spans,
    });
    text = "";
    codePoints = 0;
    spans = [];
  }
  if (wordIndex !== words.length) {
    throw new Error("Word timing does not match transcript text");
  }
  return { text: result.text, segments };
}
