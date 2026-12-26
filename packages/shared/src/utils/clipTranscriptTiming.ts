import type { PodcastReviewClipResponse } from "@noquitlingo/api";

export type ClipTimedSpans = PodcastReviewClipResponse["timed_spans"];

type TranscriptPart = { text: string; offset: number; spanIndex: number };

/** Keep only valid text ranges on the supplied audio clock, never provider fields. */
export function projectTimedSpans(
  spans: unknown,
  text: string,
  startMs = 0,
  endMs = Number.MAX_SAFE_INTEGER,
) {
  if (!Array.isArray(spans) || !spans.length || spans.length > text.length)
    return undefined;
  const characters = Array.from(text);
  const projected: NonNullable<ClipTimedSpans> = [];
  let textEnd = 0;
  let timeEnd = startMs;
  for (const span of spans) {
    if (!span) return undefined;
    const { text_start, text_end, start_ms, end_ms } = span;
    if (
      ![text_start, text_end, start_ms, end_ms].every(Number.isSafeInteger) ||
      text_start < textEnd ||
      text_end <= text_start ||
      text_end > characters.length ||
      !characters.slice(text_start, text_end).join("").trim() ||
      start_ms < timeEnd ||
      end_ms <= start_ms ||
      end_ms > endMs
    )
      return undefined;
    projected.push({ text_start, text_end, start_ms, end_ms });
    textEnd = text_end;
    timeEnd = end_ms;
  }
  return projected;
}

/** Keep the original text; convert API code-point offsets to JS string offsets. */
export function splitClipTranscript(
  text: string,
  spans: ClipTimedSpans,
): TranscriptPart[] {
  const fallback = [{ text, offset: 0, spanIndex: -1 }];
  if (!spans?.length) return fallback;
  const offsets = [0];
  for (const char of text)
    offsets.push(offsets[offsets.length - 1] + char.length);

  const parts: TranscriptPart[] = [];
  let cursor = 0;
  for (let spanIndex = 0; spanIndex < spans.length; spanIndex++) {
    const span = spans[spanIndex];
    const start = offsets[span.text_start];
    const end = offsets[span.text_end];
    if (
      start === undefined ||
      end === undefined ||
      start < cursor ||
      end <= start
    )
      return fallback;
    if (start > cursor)
      parts.push({
        text: text.slice(cursor, start),
        offset: cursor,
        spanIndex: -1,
      });
    parts.push({ text: text.slice(start, end), offset: start, spanIndex });
    cursor = end;
  }
  if (cursor < text.length)
    parts.push({ text: text.slice(cursor), offset: cursor, spanIndex: -1 });
  return parts;
}

/** Silence clears the active span without losing the spoken/upcoming boundary. */
export function clipTranscriptPosition(spans: ClipTimedSpans, seconds: number) {
  if (!spans?.length || !Number.isFinite(seconds))
    return { active: -1, next: -1 };
  // E.g. (11.11 - 10) * 1000 can fall just below an exact 1110 ms cue.
  const ms = Math.round(seconds * 1_000_000) / 1000;
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const index = (low + high) >>> 1;
    if (spans[index].start_ms <= ms) low = index + 1;
    else high = index;
  }
  return {
    active: low > 0 && ms < spans[low - 1].end_ms ? low - 1 : -1,
    next: low,
  };
}
