import type { ReadingMasteryTarget } from "@lumoralingo/api";
import { canonicalizeLexicalText } from "../utils/lexicalIdentity";
import {
  getCurrentActivityContext,
  isActivitySceneKind,
  normalizeActivityText,
  type ActivitySnapshotV1,
  type ActivityState,
  type CurrentActivityContextV1,
  type MediaActivityState,
  type ReadingActivityState,
} from "../currentActivity";
import type {
  ContextualLookupContext,
  ContextualLookupSceneKind,
  ContextualLookupSession,
  ContextualLookupSnippet,
  ContextualLookupSnippetInput,
  OpenLookupInput,
} from "./contracts";

const TEXT_FIELD_CHARS = 600;
const SELECTION_SENTENCE_CHARS = 1200;
const TARGET_CHARS = 200;
const SCENE_TEXT_BUDGET = 4000;

const MAX_SNIPPETS: Record<ContextualLookupSceneKind, number> = {
  reading: 10,
  sentence_study: 3,
  podcast: 7,
  audiobook: 7,
  review: 1,
  pdf: 1,
  comic: 1,
};

function truncate(value: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 1))}…`;
}

function cleanText(value: unknown, maxChars = TEXT_FIELD_CHARS): string {
  return truncate(normalizeActivityText(value), maxChars);
}

/** The bounded prompt copy is not the full canonical sentence identity. */
export function normalizeContextualLookupSentence(value: unknown): string {
  return cleanText(value, SELECTION_SENTENCE_CHARS);
}

/** Bind an explicit Add to Review to the ordinary reader's real sentence. */
export function readingMasteryTarget(
  context: ContextualLookupContext | undefined,
  sourceId: string,
  revision: string,
  sentences: readonly string[],
  term: string,
): ReadingMasteryTarget | undefined {
  const index = context?.selection.sentence_index;
  if (
    context?.scene.kind !== "reading" ||
    !sourceId ||
    context.source?.id !== sourceId ||
    !revision ||
    typeof index !== "number" ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    canonicalizeLexicalText(context.target.text) !==
      canonicalizeLexicalText(term)
  )
    return;
  const sentence = sentences[index];
  if (
    !sentence ||
    normalizeContextualLookupSentence(sentence) !== context.selection.sentence
  )
    return;
  return {
    source_id: sourceId,
    content_revision: revision,
    sentence_index: index,
    sentence_text: sentence,
  };
}

function cleanId(value: unknown): string | undefined {
  const normalized = cleanText(value);
  return normalized || undefined;
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined;
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function normalizeEnd(
  start: number | undefined,
  end: number | undefined,
): number | undefined {
  if (end === undefined) return undefined;
  return start === undefined ? end : Math.max(start, end);
}

function inferSceneKind(
  input: OpenLookupInput,
  primaryActivity?: ActivitySnapshotV1,
): ContextualLookupSceneKind | null {
  if (isActivitySceneKind(input.sceneKind)) return input.sceneKind;

  const sourceType = cleanText(input.source?.sourceType).toLowerCase();
  if (isActivitySceneKind(sourceType)) {
    return sourceType;
  }
  if (sourceType === "epub" || sourceType === "article") return "reading";

  if (input.sentence && primaryActivity) {
    const state = primaryActivity.state;
    if (state?.type === "reading") return "reading";
    if (state?.type === "sentence_study") return "sentence_study";
    if (state?.type === "review") return "review";
    if (state?.type === "pdf") return "pdf";
    if (state?.type === "comic") return "comic";
    if (state?.type === "media") {
      const mediaKind = state.sourceType;
      if (mediaKind === "podcast" || mediaKind === "audiobook") {
        return mediaKind;
      }
    }
  }

  return input.sentence ? "sentence_study" : null;
}

function primaryMatchesScene(
  primaryActivity: ActivitySnapshotV1 | undefined,
  sceneKind: ContextualLookupSceneKind,
): boolean {
  const state = primaryActivity?.state;
  if (!state) return false;
  if (sceneKind === "podcast" || sceneKind === "audiobook") {
    return state.type === "media" && state.sourceType === sceneKind;
  }
  if (sceneKind === "review") {
    return (
      state.type === "review" ||
      (state.type === "reading" && state.mode === "review")
    );
  }
  return state.type === sceneKind;
}

function primaryMatchesResource(
  primaryActivity: ActivitySnapshotV1,
  input: OpenLookupInput,
): boolean {
  const expectedResourceId = cleanId(input.source?.resourceId);
  const locatorId = cleanId(input.source?.sourceId);
  const activeResourceId = cleanId(primaryActivity.resource?.id);
  const activeSourceId = cleanId(primaryActivity.resource?.sourceId);

  if (expectedResourceId) {
    return Boolean(activeResourceId && activeResourceId === expectedResourceId);
  }
  if (locatorId && (activeResourceId || activeSourceId)) {
    return locatorId === activeResourceId || locatorId === activeSourceId;
  }
  return true;
}

function normalizeSnippet(
  input: ContextualLookupSnippetInput,
): ContextualLookupSnippet | null {
  const text = cleanText(input.text);
  if (!text) return null;
  const startSeconds = nonNegativeNumber(input.startSeconds);
  const endSeconds = normalizeEnd(
    startSeconds,
    nonNegativeNumber(input.endSeconds),
  );
  return {
    text,
    ...(nonNegativeInteger(input.index) !== undefined
      ? { index: nonNegativeInteger(input.index) }
      : {}),
    ...(startSeconds !== undefined ? { start_seconds: startSeconds } : {}),
    ...(endSeconds !== undefined ? { end_seconds: endSeconds } : {}),
  };
}

function activityStateSnippets(
  state: ActivityState | undefined,
): ContextualLookupSnippet[] {
  if (!state) return [];
  if (state.type === "reading") {
    return state.sentences
      .map((entry) =>
        normalizeSnippet({ text: entry.text, index: entry.index }),
      )
      .filter((entry): entry is ContextualLookupSnippet => Boolean(entry));
  }
  if (state.type === "media") {
    return state.surroundingSegments
      .map((entry) =>
        normalizeSnippet({
          text: entry.text,
          index: entry.index,
          startSeconds: entry.startSec,
          endSeconds: entry.endSec,
        }),
      )
      .filter((entry): entry is ContextualLookupSnippet => Boolean(entry));
  }
  if (state.type === "sentence_study" || state.type === "review") {
    return state.sentences
      .map((entry) =>
        normalizeSnippet({ text: entry.text, index: entry.index }),
      )
      .filter((entry): entry is ContextualLookupSnippet => Boolean(entry));
  }
  if (state.type === "pdf" || state.type === "comic") {
    const snippet = state.region?.text
      ? normalizeSnippet({ text: state.region.text })
      : null;
    return snippet ? [snippet] : [];
  }
  return [];
}

function activitySelectionSentence(state: ActivityState | undefined): string {
  if (!state) return "";
  if (state.type === "reading") {
    return cleanText(
      state.selectedLookup?.sentenceText || state.currentSentence?.text,
      SELECTION_SENTENCE_CHARS,
    );
  }
  if (state.type === "media") {
    return cleanText(
      state.selectedLookup?.sentenceText || state.activeSegment?.text,
      SELECTION_SENTENCE_CHARS,
    );
  }
  if (state.type === "sentence_study" || state.type === "review") {
    return cleanText(
      state.selectedLookup?.sentenceText || state.currentSentence?.text,
      SELECTION_SENTENCE_CHARS,
    );
  }
  if (state.type === "pdf" || state.type === "comic") {
    return cleanText(
      state.selectedLookup?.sentenceText || state.region?.text,
      SELECTION_SENTENCE_CHARS,
    );
  }
  return "";
}

function snippetKey(snippet: ContextualLookupSnippet): string {
  return JSON.stringify([
    snippet.index ?? null,
    snippet.start_seconds ?? null,
    snippet.end_seconds ?? null,
    snippet.text.toLowerCase(),
  ]);
}

function mergeSnippets(
  direct: ContextualLookupSnippet[],
  active: ContextualLookupSnippet[],
  current: ContextualLookupSnippet,
): ContextualLookupSnippet[] {
  const merged: ContextualLookupSnippet[] = [];
  const seen = new Set<string>();
  for (const snippet of [current, ...direct, ...active]) {
    const key = snippetKey(snippet);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(snippet);
  }
  return merged;
}

function distanceFromAnchor(
  snippet: ContextualLookupSnippet,
  anchorIndex: number | undefined,
  anchorTime: number | undefined,
): number {
  if (anchorIndex !== undefined && snippet.index !== undefined) {
    return Math.abs(snippet.index - anchorIndex);
  }
  if (anchorTime !== undefined && snippet.start_seconds !== undefined) {
    return Math.abs(snippet.start_seconds - anchorTime);
  }
  return Number.MAX_SAFE_INTEGER;
}

function boundSceneSnippets(
  snippets: ContextualLookupSnippet[],
  current: ContextualLookupSnippet,
  sceneKind: ContextualLookupSceneKind,
  anchorIndex: number | undefined,
  anchorTime: number | undefined,
): ContextualLookupSnippet[] {
  const maxItems = MAX_SNIPPETS[sceneKind];
  const currentKey = snippetKey(current);
  const chosen = snippets
    .map((snippet, position) => ({
      snippet,
      position,
      isCurrent: snippetKey(snippet) === currentKey,
      distance: distanceFromAnchor(snippet, anchorIndex, anchorTime),
    }))
    .sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      if (a.distance !== b.distance) return a.distance - b.distance;
      return a.position - b.position;
    })
    .slice(0, maxItems)
    .map((entry) => entry.snippet);

  chosen.sort((a, b) => {
    if (a.index !== undefined && b.index !== undefined)
      return a.index - b.index;
    if (a.start_seconds !== undefined && b.start_seconds !== undefined) {
      return a.start_seconds - b.start_seconds;
    }
    if (snippetKey(a) === currentKey) return -1;
    if (snippetKey(b) === currentKey) return 1;
    return 0;
  });

  let remaining = SCENE_TEXT_BUDGET;
  return chosen
    .map((snippet) => {
      const text = truncate(
        snippet.text,
        Math.min(TEXT_FIELD_CHARS, remaining),
      );
      remaining = Math.max(0, remaining - text.length);
      return { ...snippet, text };
    })
    .filter((snippet) => Boolean(snippet.text));
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

function sessionKey(context: ContextualLookupContext): string {
  return JSON.stringify([
    context.version,
    context.scene.kind,
    context.target.text,
    context.target.key_word || "",
    context.target.lookup_origin?.source_term || "",
    context.target.lookup_origin?.relation || "",
    context.source?.type || "",
    context.source?.id || "",
    context.source?.locator_id || "",
    context.selection.sentence,
    context.selection.sentence_index ?? null,
    context.selection.segment_index ?? null,
    context.selection.page_index ?? null,
    context.selection.start_seconds ?? null,
    context.selection.end_seconds ?? null,
    context.selection.position_seconds ?? null,
  ]);
}

export function freezeContextualLookupSession(
  input: OpenLookupInput,
  activityContext: CurrentActivityContextV1 = getCurrentActivityContext(),
): ContextualLookupSession | null {
  const text = cleanText(input.text, TARGET_CHARS).toLowerCase();
  if (text.length < 2) return null;

  const primaryActivity = activityContext.ongoing.primary;
  const sceneKind = inferSceneKind(input, primaryActivity);
  if (!sceneKind) return null;

  const primaryState =
    primaryActivity &&
    primaryMatchesScene(primaryActivity, sceneKind) &&
    primaryMatchesResource(primaryActivity, input)
      ? primaryActivity.state
      : undefined;

  const directSnippets = (input.contextWindow || [])
    .map(normalizeSnippet)
    .filter((entry): entry is ContextualLookupSnippet => Boolean(entry));
  const activitySnippets = activityStateSnippets(primaryState);
  const sentence =
    normalizeContextualLookupSentence(input.sentence) ||
    activitySelectionSentence(primaryState) ||
    directSnippets[0]?.text ||
    activitySnippets[0]?.text ||
    "";
  if (!sentence) return null;

  const sentenceIndex = nonNegativeInteger(input.location?.sentenceIndex);
  const segmentIndex = nonNegativeInteger(input.location?.segmentIndex);
  const pageIndex = nonNegativeInteger(input.location?.pageIndex);
  const startSeconds = nonNegativeNumber(input.location?.startSeconds);
  const endSeconds = normalizeEnd(
    startSeconds,
    nonNegativeNumber(input.location?.endSeconds),
  );
  const positionSeconds = nonNegativeNumber(input.location?.positionSeconds);
  const current = normalizeSnippet({
    text: sentence,
    index: sentenceIndex ?? segmentIndex,
    startSeconds,
    endSeconds,
  });
  if (!current) return null;

  const snippets = boundSceneSnippets(
    mergeSnippets(directSnippets, activitySnippets, current),
    current,
    sceneKind,
    sentenceIndex ?? segmentIndex,
    startSeconds ?? positionSeconds,
  );
  const sourceType =
    cleanText(input.source?.sourceType) ||
    (sceneKind === "reading" ? "article" : sceneKind);
  const resourceId = cleanId(input.source?.resourceId);
  const locatorId = cleanId(input.source?.sourceId);
  const sourceTitle = cleanId(input.source?.sourceTitle);
  const chapterTitle = cleanId(input.source?.chapterTitle);
  const keyWord = cleanText(input.keyWord, TARGET_CHARS).toLowerCase();
  const originTerm = cleanText(input.lookupOrigin?.sourceTerm, TARGET_CHARS);
  const originRelation = cleanText(input.lookupOrigin?.relation, TARGET_CHARS);

  const context: ContextualLookupContext = {
    version: 1,
    target: {
      text,
      ...(keyWord && keyWord !== text ? { key_word: keyWord } : {}),
      ...(originTerm
        ? {
            lookup_origin: {
              source_term: originTerm,
              ...(originRelation ? { relation: originRelation } : {}),
            },
          }
        : {}),
    },
    ...(sourceType
      ? {
          source: {
            type: sourceType,
            ...(resourceId || locatorId ? { id: resourceId || locatorId } : {}),
            ...(locatorId ? { locator_id: locatorId } : {}),
            ...(sourceTitle ? { title: sourceTitle } : {}),
            ...(chapterTitle ? { chapter_title: chapterTitle } : {}),
          },
        }
      : {}),
    selection: {
      sentence,
      ...(sentenceIndex !== undefined ? { sentence_index: sentenceIndex } : {}),
      ...(segmentIndex !== undefined ? { segment_index: segmentIndex } : {}),
      ...(pageIndex !== undefined ? { page_index: pageIndex } : {}),
      ...(startSeconds !== undefined ? { start_seconds: startSeconds } : {}),
      ...(endSeconds !== undefined ? { end_seconds: endSeconds } : {}),
      ...(positionSeconds !== undefined
        ? { position_seconds: positionSeconds }
        : {}),
    },
    scene: {
      kind: sceneKind,
      snippets,
    },
  };

  return deepFreeze({ key: sessionKey(context), context });
}

export const CONTEXTUAL_LOOKUP_SCENE_LIMITS = Object.freeze({
  ...MAX_SNIPPETS,
});
