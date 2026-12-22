import type { ContentNote, ContentNoteCreate } from "@noquitlingo/api";
import {
  fromCodePointRange,
  resolveSelection,
  ruleVersion,
  toCodePointRange,
  type SourceRange,
} from "@noquitlingo/language-core";

interface ReadingSentenceSource {
  sentenceIndex: number;
  text: string;
  revision: string;
}

interface FragmentBoundary {
  fragment: number;
  offset: number;
}

/** Fragments are ordered source slices, including original line separators.
 * Never locate a selection by searching for its (possibly repeated) quote. */
export function resolveReadingSelection(
  source: ReadingSentenceSource,
  fragments: readonly string[],
  start: FragmentBoundary,
  end: FragmentBoundary,
): SourceRange {
  if (fragments.join("") !== source.text)
    throw new RangeError("Stale sentence fragments");
  const position = ({ fragment, offset }: FragmentBoundary) => {
    if (
      !Number.isInteger(fragment) ||
      fragment < 0 ||
      fragment >= fragments.length ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > fragments[fragment].length
    )
      throw new RangeError("Invalid text fragment boundary");
    return fragments.slice(0, fragment).join("").length + offset;
  };
  const first = position(start);
  const last = position(end);
  if (first === last) throw new RangeError("Empty note selection");
  return resolveSelection(source.text, first, last, {
    revision: source.revision,
  })!;
}

type NoteAnchor = Extract<ContentNoteCreate["anchor"], { kind: "text_range" }>;
type NoteLocator = Extract<ContentNote["locator"], { kind: "text_range" }>;

export function toContentNoteTextRange(
  source: ReadingSentenceSource,
  selection: SourceRange,
): NoteAnchor {
  if (
    !source.revision ||
    !Number.isSafeInteger(source.sentenceIndex) ||
    source.sentenceIndex < 0
  )
    throw new RangeError("Missing sentence position");
  const range = toCodePointRange(source.text, selection, source.revision);
  return {
    kind: "text_range",
    sentence_index: source.sentenceIndex,
    sentence_text: source.text,
    start_offset: range.start,
    end_offset: range.end,
    offset_unit: range.unit,
  };
}

/** The note wire format does not carry the document revision. The caller
 * must supply the revision captured with the locator, not the note version. */
export function fromContentNoteTextRange(
  source: ReadingSentenceSource,
  locator: NoteLocator,
  capturedRevision: string,
): SourceRange {
  if (
    !source.revision ||
    locator.sentence_index !== source.sentenceIndex ||
    locator.sentence_text !== source.text ||
    locator.kind !== "text_range" ||
    locator.version !== 1
  )
    throw new RangeError("Stale note sentence");
  const range = fromCodePointRange(
    source.text,
    {
      origin: "sentence",
      revision: capturedRevision,
      processorVersion: ruleVersion,
      unit: locator.offset_unit,
      start: locator.start_offset,
      end: locator.end_offset,
      text: locator.exact,
    },
    source.revision,
  );
  if (
    (locator.prefix != null &&
      !source.text.slice(0, range.start).endsWith(locator.prefix)) ||
    (locator.suffix != null &&
      !source.text.slice(range.end).startsWith(locator.suffix))
  )
    throw new RangeError("Stale note context");
  return range;
}
