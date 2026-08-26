import {
  getLearningContextSnapshot,
  isContextualLookupSceneKind,
  normalizeLearningContextText,
  serializeLearningContextForAI,
  type LearningContextFocus,
  type LearningContextSnapshot,
  type LearningContextSurface,
  type MediaLearningContextFocus,
  type ReadingLearningContextFocus,
} from "../learningContext";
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
  return truncate(normalizeLearningContextText(value), maxChars);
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
  activeSurface?: LearningContextSurface,
): ContextualLookupSceneKind | null {
  if (isContextualLookupSceneKind(input.sceneKind)) return input.sceneKind;

  const sourceType = cleanText(input.source?.sourceType).toLowerCase();
  if (isContextualLookupSceneKind(sourceType)) {
    return sourceType;
  }
  if (sourceType === "epub" || sourceType === "article") return "reading";

  if (input.sentence && activeSurface) {
    if (activeSurface.kind === "reading") return "reading";
    if (activeSurface.kind === "sentence_study") return "sentence_study";
    if (activeSurface.kind === "review") return "review";
    if (activeSurface.kind === "pdf") return "pdf";
    if (activeSurface.kind === "comic") return "comic";
    if (
      activeSurface.kind === "media" &&
      activeSurface.focus?.type === "media"
    ) {
      const mediaKind = (activeSurface.focus as MediaLearningContextFocus)
        .sourceType;
      if (mediaKind === "podcast" || mediaKind === "audiobook") {
        return mediaKind;
      }
    }
  }

  return input.sentence ? "sentence_study" : null;
}

function activeMatchesScene(
  activeSurface: LearningContextSurface | undefined,
  sceneKind: ContextualLookupSceneKind,
): boolean {
  if (!activeSurface) return false;
  if (sceneKind === "podcast" || sceneKind === "audiobook") {
    return (
      activeSurface.kind === "media" &&
      activeSurface.focus?.type === "media" &&
      (activeSurface.focus as MediaLearningContextFocus).sourceType ===
        sceneKind
    );
  }
  if (sceneKind === "review") {
    return (
      activeSurface.kind === "review" ||
      (activeSurface.kind === "reading" &&
        activeSurface.focus?.type === "reading" &&
        (activeSurface.focus as ReadingLearningContextFocus).mode === "review")
    );
  }
  return activeSurface.kind === sceneKind;
}

function activeMatchesResource(
  activeSurface: LearningContextSurface,
  input: OpenLookupInput,
): boolean {
  const expectedResourceId = cleanId(input.source?.resourceId);
  const locatorId = cleanId(input.source?.sourceId);
  const activeResourceId = cleanId(activeSurface.resource?.id);
  const activeSourceId = cleanId(activeSurface.resource?.sourceId);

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

function activeFocusSnippets(
  focus: LearningContextFocus | undefined,
): ContextualLookupSnippet[] {
  if (!focus) return [];
  if (focus.type === "reading") {
    const reading = focus as ReadingLearningContextFocus;
    return reading.sentences
      .map((entry) =>
        normalizeSnippet({ text: entry.text, index: entry.index }),
      )
      .filter((entry): entry is ContextualLookupSnippet => Boolean(entry));
  }
  if (focus.type === "media") {
    const media = focus as MediaLearningContextFocus;
    return media.surroundingSegments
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
  if (focus.type === "sentence_study" || focus.type === "review") {
    const focused = focus as Extract<
      LearningContextFocus,
      { type: "sentence_study" | "review" }
    >;
    return ("sentences" in focused ? focused.sentences : [])
      .map((entry) =>
        normalizeSnippet({ text: entry.text, index: entry.index }),
      )
      .filter((entry): entry is ContextualLookupSnippet => Boolean(entry));
  }
  if (focus.type === "pdf" || focus.type === "comic") {
    const visual = focus as Extract<
      LearningContextFocus,
      { type: "pdf" | "comic" }
    >;
    const region = "region" in visual ? visual.region : undefined;
    const snippet = region?.text
      ? normalizeSnippet({ text: region.text })
      : null;
    return snippet ? [snippet] : [];
  }
  return [];
}

function activeSelectionSentence(
  focus: LearningContextFocus | undefined,
): string {
  if (!focus) return "";
  if (focus.type === "reading") {
    const reading = focus as ReadingLearningContextFocus;
    return cleanText(
      reading.selectedLookup?.sentenceText || reading.currentSentence?.text,
      SELECTION_SENTENCE_CHARS,
    );
  }
  if (focus.type === "media") {
    const media = focus as MediaLearningContextFocus;
    return cleanText(
      media.selectedLookup?.sentenceText || media.activeSegment?.text,
      SELECTION_SENTENCE_CHARS,
    );
  }
  if (focus.type === "sentence_study" || focus.type === "review") {
    const focused = focus as Extract<
      LearningContextFocus,
      { type: "sentence_study" | "review" }
    >;
    return cleanText(
      ("selectedLookup" in focused
        ? focused.selectedLookup?.sentenceText
        : undefined) ||
        ("currentSentence" in focused
          ? focused.currentSentence?.text
          : undefined),
      SELECTION_SENTENCE_CHARS,
    );
  }
  if (focus.type === "pdf" || focus.type === "comic") {
    const visual = focus as Extract<
      LearningContextFocus,
      { type: "pdf" | "comic" }
    >;
    return cleanText(
      ("selectedLookup" in visual
        ? visual.selectedLookup?.sentenceText
        : undefined) || ("region" in visual ? visual.region?.text : undefined),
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
  snapshot: LearningContextSnapshot = getLearningContextSnapshot(),
): ContextualLookupSession | null {
  const text = cleanText(input.text, TARGET_CHARS).toLowerCase();
  if (text.length < 2) return null;

  const activeSurface = snapshot.activeSurface;
  const sceneKind = inferSceneKind(input, activeSurface);
  if (!sceneKind) return null;

  let activeFocus: LearningContextFocus | undefined;
  if (
    activeMatchesScene(activeSurface, sceneKind) &&
    activeSurface &&
    activeMatchesResource(activeSurface, input)
  ) {
    try {
      activeFocus = serializeLearningContextForAI(snapshot, {
        readingSentences: MAX_SNIPPETS.reading,
        mediaSegments: MAX_SNIPPETS.podcast,
        textFieldChars: TEXT_FIELD_CHARS,
        aiPayloadTextChars: SCENE_TEXT_BUDGET,
        recentEvents: 0,
      }).active?.focus;
    } catch {
      activeFocus = undefined;
    }
  }

  const directSnippets = (input.contextWindow || [])
    .map(normalizeSnippet)
    .filter((entry): entry is ContextualLookupSnippet => Boolean(entry));
  const activeSnippets = activeFocusSnippets(activeFocus);
  const sentence =
    cleanText(input.sentence, SELECTION_SENTENCE_CHARS) ||
    activeSelectionSentence(activeFocus) ||
    directSnippets[0]?.text ||
    activeSnippets[0]?.text ||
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
    mergeSnippets(directSnippets, activeSnippets, current),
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
