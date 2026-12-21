import { rules, type LearningLanguage } from "./generated";
export type { LearningLanguage };
export type ItemType = "word" | "phrase";
export interface LexicalIdentity {
  learningLanguage: LearningLanguage;
  itemType: ItemType;
  canonicalText: string;
}
export const DEFAULT_LEARNING_LANGUAGE = rules.default as LearningLanguage;
export const enabledLanguages: readonly LearningLanguage[] = Object.freeze(
  rules.enabled as LearningLanguage[],
);
export const ruleVersion = rules.version;
export const ruleDigest = rules.sourceDigest;
export const unicodeVersion = rules.unicodeVersion;
const tagPattern = new RegExp(rules.tagPattern, "u");
const space = new RegExp(rules.whitespace, "gu");
const quote = new RegExp(`[${rules.apostrophes}]`, "gu");
const tokenPattern = new RegExp(rules.token, "gu");
const latinPattern = new RegExp(rules.latinToken, "gu");
const endPattern = new RegExp(rules.sentenceEnd, "gu");
const fold: Record<string, string> = rules.fold;
const processors: Record<string, string> = rules.processors;
const groups: Record<string, string> = rules.groups;
const aliases: Record<string, string> = rules.aliases;
export function isLearningLanguage(value: unknown): value is LearningLanguage {
  return typeof value === "string" && rules.enabled.includes(value);
}
export function normalizeTag(value?: string | null): string {
  const tag = value?.trim().replace(/_/g, "-") || "";
  if (!tagPattern.test(tag)) return "und";
  const [base, ...parts] = tag.toLowerCase().split("-");
  if (base === "und") return "und";
  const result = [aliases[base] || base];
  let extension = false;
  for (let part of parts) {
    extension ||= part.length === 1;
    if (!extension && part.length === 2) part = part.toUpperCase();
    else if (!extension && /^[a-z]{4}$/.test(part))
      part = part[0].toUpperCase() + part.slice(1);
    result.push(part);
  }
  return result.join("-");
}
export function canonicalizeText(
  text: string,
  _learningLanguage: string = DEFAULT_LEARNING_LANGUAGE,
): string {
  for (const operation of rules.normalization) {
    switch (operation) {
      case "NFKC":
        text = text.normalize(operation);
        break;
      case "apostrophe":
        text = text.replace(quote, "'");
        break;
      case "whitespace":
        text = text.replace(space, " ").replace(/^ +| +$/g, "");
        break;
      case "casefold":
        text = Array.from(text, (ch) => fold[ch] ?? ch).join("");
        break;
      default:
        throw new Error(`Unknown normalization: ${operation}`);
    }
  }
  return text;
}
function leader(weights: Map<string, number>): string {
  let best = 0,
    tag = "und";
  for (const [code, share] of weights) {
    if (share > best) {
      best = share;
      tag = code;
    } else if (share === best) tag = "und";
  }
  return tag;
}
const detector = rules.detector;
const profiles = Object.entries(detector.profiles).map(
  ([tag, profile]) => [tag, new Set(profile.split(" "))] as const,
);
const scripts = Object.entries(detector.scripts).map(
  ([tag, pattern]) => [tag, new RegExp(pattern, "gu")] as const,
);
export function detectSample(text: string): string {
  const sample = Array.from(text.slice(0, detector.budget * 2))
    .slice(0, detector.budget)
    .join("");
  const threshold = Math.max(
    detector.minimumScript,
    Array.from(sample.trim()).length * detector.minimumScriptShare,
  );
  for (const [code, pattern] of scripts)
    if ((sample.match(pattern)?.length ?? 0) >= threshold) return code;
  const words = new Set(canonicalizeText(sample).match(tokenPattern));
  const scores = new Map<string, number>();
  for (const [code, profile] of profiles) {
    let count = 0;
    for (const word of profile) if (words.has(word)) count++;
    if (count >= detector.minimumWords) scores.set(code, count);
  }
  return leader(scores);
}
export function sampleWeights(text: string): Record<string, number> {
  const scores: Record<string, number> = {};
  const width = detector.budget / 8,
    count = Math.min(8, Math.ceil(text.length / width));
  for (let i = 0; i < count; i++) {
    const start = Math.floor(
      (i * (text.length - width)) / Math.max(1, count - 1),
    );
    const sample = text.slice(start, start + width),
      code = detectSample(sample);
    if (code !== "und")
      scores[code] = (scores[code] || 0) + Array.from(sample.trim()).length;
  }
  return scores;
}
export interface ContentLanguageEvidence {
  rawTag?: string | null;
  reliable?: boolean;
  weights?: Readonly<Record<string, number>>;
  parent?: string | null;
  text?: string;
}
export interface LanguageDecision {
  contentLanguage: string;
  rawLanguageTag: string | null;
  source: "metadata" | "sample" | "parent" | "unknown";
  ruleVersion: number;
}
export function resolveContentLanguage(
  input: ContentLanguageEvidence,
): LanguageDecision {
  const rawLanguageTag = input.rawTag ?? null;
  for (const source of rules.priority) {
    let tag: string;
    if (source === "metadata")
      tag = input.reliable === false ? "und" : normalizeTag(rawLanguageTag);
    else if (source === "sample") {
      const scores = new Map<string, number>();
      for (const [code, share] of Object.entries(
        input.weights ?? sampleWeights(input.text || ""),
      )) {
        const normalized = normalizeTag(code);
        if (normalized !== "und" && Number.isFinite(share) && share > 0)
          scores.set(normalized, (scores.get(normalized) || 0) + share);
      }
      tag = leader(scores);
    } else if (source === "parent") tag = normalizeTag(input.parent);
    else throw new Error(`Unknown evidence source: ${source}`);
    if (tag !== "und")
      return { contentLanguage: tag, rawLanguageTag, source, ruleVersion };
  }
  return {
    contentLanguage: "und",
    rawLanguageTag,
    source: "unknown",
    ruleVersion,
  };
}
export type LanguageContext =
  | {
      contentLanguage: string;
      learningLanguage: LearningLanguage;
      reason?: never;
    }
  | {
      contentLanguage: string;
      learningLanguage: null;
      reason: "unsupported_language";
    };
export function resolveLanguageContext({
  contentLanguage,
  defaultLanguage = DEFAULT_LEARNING_LANGUAGE,
}: {
  contentLanguage?: string | null;
  defaultLanguage?: LearningLanguage;
} = {}): LanguageContext {
  const tag = normalizeTag(contentLanguage);
  const code = tag === "und" ? defaultLanguage : groups[tag];
  return isLearningLanguage(code)
    ? { contentLanguage: tag, learningLanguage: code }
    : {
        contentLanguage: tag,
        learningLanguage: null,
        reason: "unsupported_language",
      };
}
/** Content metadata, never the UI locale or the explanation language. */
export function materialLanguage(
  metadata?: unknown,
  accountDefault?: string | null,
) {
  const value =
    metadata && typeof metadata === "object" && "content_language" in metadata
      ? metadata.content_language
      : null;
  return resolveLanguageContext({
    contentLanguage: typeof value === "string" ? value : "und",
    defaultLanguage: isLearningLanguage(accountDefault)
      ? accountDefault
      : DEFAULT_LEARNING_LANGUAGE,
  });
}

export interface TextOrigin {
  origin?: string;
  revision?: string;
  learningLanguage?: LearningLanguage;
}
export interface SourceRange {
  text: string;
  start: number;
  end: number;
  origin: string;
  revision: string;
  unit: "utf16";
  processorVersion: number;
}
export interface Token extends SourceRange {
  canonicalText: string;
}
function range(
  text: string,
  start: number,
  end: number,
  options: TextOrigin,
): SourceRange {
  return {
    text: text.slice(start, end),
    start,
    end,
    origin: options.origin ?? "sentence",
    revision: options.revision ?? "",
    unit: "utf16",
    processorVersion: ruleVersion,
  };
}
export function tokenize(text: string, options: TextOrigin = {}): Token[] {
  const tokens: Token[] = [];
  const language = options.learningLanguage ?? DEFAULT_LEARNING_LANGUAGE;
  if (!isLearningLanguage(language))
    throw new RangeError("unsupported_language");
  const add = (start: number, end: number) =>
    tokens.push({
      ...range(text, start, end, options),
      canonicalText: canonicalizeText(text.slice(start, end), language),
    });
  const pattern =
    processors[language] === "latin" ? latinPattern : tokenPattern;
  for (const match of text.matchAll(pattern)) {
    const start = match.index,
      end = start + match[0].length;
    if (processors[language] !== "japanese-test") {
      add(start, end);
      continue;
    }
    let pos = start;
    while (pos < end) {
      const word =
        (rules.testSegments as string[]).find((part) =>
          text.startsWith(part, pos),
        ) ?? String.fromCodePoint(text.codePointAt(pos)!);
      add(pos, pos + word.length);
      pos += word.length;
    }
  }
  return tokens;
}
export function identifyLexicalItem(
  text: string,
  learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
): LexicalIdentity {
  if (!isLearningLanguage(learningLanguage))
    throw new RangeError("unsupported_language");
  const canonicalText = canonicalizeText(text, learningLanguage);
  if (!canonicalText) throw new RangeError("Empty lexical item");
  const phrase =
    processors[learningLanguage] === "japanese-test"
      ? tokenize(canonicalText, { learningLanguage }).length > 1
      : canonicalText.includes(" ");
  return {
    learningLanguage,
    canonicalText,
    itemType: phrase ? "phrase" : "word",
  };
}
/** Wire fields for a captured lexical action. Never substitute the account
 * default when a caller explicitly supplies an unsupported language. */
export function lexicalFields(
  text: string,
  learningLanguage: LearningLanguage | null,
) {
  if (!isLearningLanguage(learningLanguage))
    throw new RangeError("unsupported_language");
  const { itemType } = identifyLexicalItem(text, learningLanguage);
  return { learning_language: learningLanguage, item_type: itemType };
}

export function segmentSentences(
  text: string,
  options: TextOrigin = {},
): SourceRange[] {
  let pos = 0;
  const sentences: SourceRange[] = [];
  const append = (end: number) => {
    const raw = text.slice(pos, end),
      value = raw.trim();
    if (value) {
      const start = pos + raw.indexOf(value);
      sentences.push(
        range(text, start, start + value.length, {
          origin: "block",
          ...options,
        }),
      );
    }
    pos = end;
  };
  for (const match of text.matchAll(endPattern)) {
    const end = match.index + match[0].length;
    if (
      rules.abbreviations.includes(
        text.slice(pos, end).toLowerCase().split(/\s+/).pop()!,
      )
    )
      continue;
    append(end);
  }
  append(text.length);
  return sentences;
}
function checkOffset(text: string, offset: number) {
  if (
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > text.length ||
    (/[\ud800-\udbff]/.test(text.charAt(offset - 1)) &&
      /[\udc00-\udfff]/.test(text.charAt(offset)))
  )
    throw new RangeError("Invalid UTF-16 boundary");
}
export function toCodePointRange(
  text: string,
  selection: SourceRange,
  revision: string,
) {
  const { start, end } = selection;
  checkOffset(text, start);
  checkOffset(text, end);
  if (
    selection.unit !== "utf16" ||
    selection.processorVersion !== ruleVersion ||
    start >= end ||
    selection.origin !== "sentence" ||
    revision !== selection.revision ||
    text.slice(start, end) !== selection.text
  )
    throw new RangeError("Stale or non-sentence range");
  const offset = Array.from(text.slice(0, start)).length;
  return {
    ...selection,
    start: offset,
    end: offset + Array.from(selection.text).length,
    unit: "unicode_code_point" as const,
  };
}
export function fromCodePointRange(
  text: string,
  selection: ReturnType<typeof toCodePointRange>,
  revision: string,
): SourceRange {
  const points = Array.from(text);
  if (
    selection.unit !== "unicode_code_point" ||
    selection.processorVersion !== ruleVersion ||
    selection.origin !== "sentence" ||
    revision !== selection.revision ||
    !Number.isInteger(selection.start) ||
    !Number.isInteger(selection.end) ||
    selection.start < 0 ||
    selection.start >= selection.end ||
    selection.end > points.length ||
    points.slice(selection.start, selection.end).join("") !== selection.text
  )
    throw new RangeError("Invalid note range");
  const start = points.slice(0, selection.start).join("").length;
  return {
    ...selection,
    start,
    end: start + selection.text.length,
    unit: "utf16",
  };
}
export function resolveSelection(
  text: string,
  start: number,
  end = start,
  options: TextOrigin = {},
): SourceRange | null {
  checkOffset(text, start);
  checkOffset(text, end);
  if (end < start) throw new RangeError("Reversed selection");
  if (start === end)
    return (
      tokenize(text, options).find((t) => t.start <= start && start < t.end) ??
      null
    );
  return range(text, start, end, options);
}
export interface Match extends Token {
  itemType: ItemType;
}
interface Node {
  children: Map<string, Node>;
  entries: Map<string, ItemType>;
}
const node = (): Node => ({ children: new Map(), entries: new Map() });
/** Compile once per snapshot. Return all whole-token matches, including overlaps. */
export function createMatcher(
  entries: { words: Iterable<string>; phrases: Iterable<string> },
  learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
) {
  if (!isLearningLanguage(learningLanguage))
    throw new RangeError("unsupported_language");
  const root = node();
  for (const [kind, values] of [
    ["word", entries.words],
    ["phrase", entries.phrases],
  ] as const) {
    for (const entry of values) {
      const tokens = tokenize(entry, { learningLanguage });
      if (!tokens.length) continue;
      let cursor = root;
      for (const token of tokens) {
        let child = cursor.children.get(token.canonicalText);
        if (!child) {
          child = node();
          cursor.children.set(token.canonicalText, child);
        }
        cursor = child;
      }
      cursor.entries.set(canonicalizeText(entry, learningLanguage), kind);
    }
  }
  return (text: string, options: TextOrigin = {}): Match[] => {
    const matches: Match[] = [],
      tokens = tokenize(text, { ...options, learningLanguage });
    for (let i = 0; i < tokens.length; i++) {
      let cursor: Node | undefined = root;
      for (let j = i; j < tokens.length; j++) {
        cursor = cursor.children.get(tokens[j].canonicalText);
        if (!cursor) break;
        for (const [canonicalText, itemType] of cursor.entries) {
          const hit = range(text, tokens[i].start, tokens[j].end, options);
          if (canonicalizeText(hit.text, learningLanguage) === canonicalText)
            matches.push({ ...hit, canonicalText, itemType });
        }
      }
    }
    return matches.sort((a, b) => a.start - b.start || b.end - a.end);
  };
}
export function matchEntries(
  text: string,
  entries: { words: Iterable<string>; phrases: Iterable<string> },
  options: TextOrigin = {},
) {
  return createMatcher(entries, options.learningLanguage)(text, options);
}
export function visibleMatches(matches: readonly Match[]): Match[] {
  const result: Match[] = [];
  for (const item of matches)
    if (!result.length || result[result.length - 1].end <= item.start)
      result.push(item);
  return result;
}
export type Feature = keyof typeof rules.features;
export type CapabilityReason =
  "unsupported_language" | "missing_resource" | "temporarily_unavailable";
export function resolveCapability(
  feature: Feature,
  {
    learningLanguage,
    resources,
    online = true,
    networkRequired = false,
  }: {
    learningLanguage: string | null;
    resources: Iterable<string>;
    online?: boolean;
    networkRequired?: boolean;
  },
): { available: boolean; reason?: CapabilityReason } {
  if (!isLearningLanguage(learningLanguage) || !rules.features[feature])
    return { available: false, reason: "unsupported_language" };
  const available = new Set(resources);
  if (!rules.features[feature].every((item) => available.has(item)))
    return { available: false, reason: "missing_resource" };
  if (networkRequired && !online)
    return { available: false, reason: "temporarily_unavailable" };
  return { available: true };
}
