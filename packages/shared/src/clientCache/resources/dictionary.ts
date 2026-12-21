import type {
  DictionaryLookupResponse,
  DictionaryEntry,
  DictionaryMultiLookupResponse,
  DictionarySourceListResponse,
} from "@lumoralingo/api";
import { dictionaryLanguagePath } from "@lumoralingo/api";
import {
  DEFAULT_LEARNING_LANGUAGE,
  type LearningLanguage,
} from "@lumoralingo/language-core";
import { CacheReadError } from "../errors";
import { localInputDigest } from "../../localData/identity";
import { fetchConditionalCacheJson } from "../conditionalJson";
import type { CacheResource } from "../types";
import { cacheSafeResourceUrl, type NavigationRequest } from "./navigation";

type Row = Record<string, unknown>;
const invalid = (): never => {
  throw new CacheReadError("invalid-response");
};
const row = (value: unknown): Row =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : invalid();
const text = (value: unknown): string =>
  typeof value === "string" ? value : invalid();
const flag = (value: unknown): boolean =>
  typeof value === "boolean" ? value : invalid();
const integer = (value: unknown): number =>
  Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : invalid();
const sourceId = (value: unknown): string =>
  /^[a-z][a-z0-9_]{1,79}$/.test(text(value)) ? text(value) : invalid();
const list = <T>(value: unknown, project: (value: unknown) => T): T[] =>
  Array.isArray(value) ? value.map(project) : invalid();
const member = <T extends string>(value: unknown, choices: readonly T[]): T =>
  choices.includes(value as T) ? (value as T) : invalid();

/** Only canonical entry fields consumed by the renderer. Never persist raw HTML,
 * compiler audit metadata, local filesystem paths or signed asset URLs. */
function fields(value: unknown, names: readonly string[]): Row {
  const input = row(value);
  const result: Row = {};
  for (const name of names)
    if (input[name] != null) result[name] = text(input[name]);
  return result;
}
function strings(input: Row, result: Row, names: readonly string[]) {
  for (const name of names)
    result[name] = input[name] == null ? [] : list(input[name], text);
}
function children(
  input: Row,
  result: Row,
  name: string,
  project: (value: unknown) => Row,
) {
  result[name] = input[name] == null ? [] : list(input[name], project);
}
function audio(value: unknown): Row {
  const input = row(value);
  const result = fields(input, ["media_type"]);
  const url = cacheSafeResourceUrl(input.api_url);
  if (url) result.api_url = url;
  return result;
}
function translation(value: unknown): Row {
  const input = row(value);
  const language = text(input.language);
  if (!/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(language)) invalid();
  const content = text(input.text).trim();
  if (!content) invalid();
  return { text: content, language };
}
function translations(input: Row, result: Row, names = ["translations"]) {
  for (const name of names) children(input, result, name, translation);
}
function definition(value: unknown): Row {
  const input = row(value);
  const result = fields(input, ["text", "language"]);
  translations(input, result);
  strings(input, result, ["labels"]);
  return result;
}
function example(value: unknown): Row {
  const input = row(value);
  const result = fields(input, ["text", "language"]);
  translations(input, result);
  strings(input, result, ["labels"]);
  if (input.audio != null) result.audio = audio(input.audio);
  if (input.metadata != null)
    result.metadata = fields(input.metadata, ["source", "grammar_pattern"]);
  return result;
}
function related(value: unknown): Row {
  const result = fields(value, [
    "term",
    "relation",
    "definition",
    "language",
    "relation_level",
  ]);
  translations(row(value), result, [
    "term_translations",
    "definition_translations",
  ]);
  strings(row(value), result, ["labels"]);
  return result;
}
function phrase(value: unknown): Row {
  const input = row(value);
  const result = fields(input, ["phrase", "type", "language"]);
  translations(input, result);
  strings(input, result, ["labels"]);
  children(input, result, "definitions", definition);
  children(input, result, "examples", example);
  return result;
}
function sense(value: unknown): Row {
  const input = row(value);
  const result = fields(input, ["part_of_speech", "grammar", "language"]);
  translations(input, result, ["translations", "grammar_translations"]);
  if (input.index != null) result.index = integer(input.index);
  strings(input, result, ["labels", "tags"]);
  children(input, result, "definitions", definition);
  children(input, result, "examples", example);
  children(input, result, "collocations", phrase);
  children(input, result, "related_terms", related);
  if (input.note != null) {
    const note = fields(input.note, ["text", "language"]);
    translations(row(input.note), note);
    children(row(input.note), note, "examples", example);
    result.note = note;
  }
  if (input.metadata != null)
    result.metadata = fields(input.metadata, [
      "domain",
      "topic",
      "note",
      "usage_note",
      "note_translation",
    ]);
  return result;
}

export function projectDictionaryEntry(value: unknown): DictionaryEntry {
  const input = row(value);
  const result: Row = {
    source_id: sourceId(input.source_id),
    word: text(input.word),
    headword: text(input.headword),
    language: text(input.language),
  };
  translations(input, result);
  strings(input, result, ["tags", "labels"]);
  children(input, result, "pronunciations", (value) => {
    const item = row(value);
    const output = fields(item, ["value", "region", "system"]);
    if (item.audio != null) output.audio = audio(item.audio);
    return output;
  });
  children(input, result, "audio", audio);
  children(input, result, "forms", (value) => {
    const item = row(value);
    const output = fields(item, ["form", "label"]);
    strings(item, output, ["tags"]);
    if (item.audio != null) output.audio = audio(item.audio);
    return output;
  });
  children(input, result, "senses", sense);
  children(input, result, "definitions", definition);
  children(input, result, "examples", example);
  children(input, result, "assets", (value) => {
    const item = row(value);
    const output = {
      ...fields(item, ["type", "role", "caption", "language"]),
      ...audio(item),
    };
    translations(item, output, ["caption_translations"]);
    strings(item, output, ["labels"]);
    return output;
  });
  children(input, result, "links", (value) => {
    const output = fields(value, [
      "type",
      "label",
      "target",
      "relation",
      "source_text",
      "language",
    ]);
    translations(row(value), output, ["label_translations"]);
    const href = cacheSafeResourceUrl(row(value).href);
    if (href) output.href = href;
    return output;
  });
  for (const name of ["phrases", "idioms", "collocations"])
    children(input, result, name, phrase);
  children(input, result, "related_terms", related);
  if (input.metadata != null)
    result.metadata = fields(input.metadata, ["source"]);
  return result as unknown as DictionaryEntry;
}

export function projectDictionarySources(
  value: unknown,
): DictionarySourceListResponse {
  const input = row(value);
  const items = list(input.items, (value) => {
    const item = row(value);
    const source = {
      source_id: sourceId(item.source_id),
      display_name: text(item.display_name),
      kind: member(item.kind, ["free", "local", "custom", "internal"] as const),
      format: text(item.format),
      capabilities: list(item.capabilities, text),
      status: member(item.status, ["ready", "missing", "error"] as const),
      artifact_version: integer(item.artifact_version),
      ...fields(item, ["headword_language"]),
      ...(item.entry_languages != null
        ? { entry_languages: list(item.entry_languages, text) }
        : {}),
      ...(item.pronunciation_languages != null
        ? { pronunciation_languages: list(item.pronunciation_languages, text) }
        : {}),
      translation_languages:
        item.translation_languages == null
          ? []
          : list(item.translation_languages, text),
      is_synthetic: item.is_synthetic == null ? false : flag(item.is_synthetic),
      ...(item.entry_count != null
        ? { entry_count: integer(item.entry_count) }
        : {}),
      ...(item.license != null
        ? {
            license: {
              ...fields(item.license, ["name"]),
              url: cacheSafeResourceUrl(row(item.license).url),
              redistributable: flag(row(item.license).redistributable),
            },
          }
        : {}),
    };
    return source;
  });
  if (new Set(items.map((item) => item.source_id)).size !== items.length)
    invalid();
  const runtime = row(input.runtime);
  return {
    items,
    runtime: {
      state: member(runtime.state, [
        "ready",
        "unconfigured",
        "invalid",
        "unavailable",
      ] as const),
      source_count: integer(runtime.source_count),
      queryable_source_count: integer(runtime.queryable_source_count),
      // Diagnostic payloads are not part of the persisted product read model.
      issues: [],
    },
  };
}

export function projectDictionaryLookup(
  value: unknown,
): DictionaryMultiLookupResponse {
  const input = row(value);
  const results = list(input.results, (value): DictionaryLookupResponse => {
    const item = row(value);
    const found = flag(item.found);
    const id = sourceId(item.source_id);
    const entry = found ? projectDictionaryEntry(item.entry) : null;
    if (entry && entry.source_id !== id) invalid();
    return {
      source_id: id,
      word: text(item.word),
      found,
      entry,
      ...(item.artifact_version != null
        ? { artifact_version: integer(item.artifact_version) }
        : {}),
      ...(item.source_record_hash != null
        ? { source_record_hash: text(item.source_record_hash) }
        : {}),
    };
  });
  if (new Set(results.map((item) => item.source_id)).size !== results.length)
    invalid();
  if (flag(input.found) !== results.some((result) => result.found)) invalid();
  return { word: text(input.word), found: input.found as boolean, results };
}

function resource<T>(
  request: NavigationRequest,
  options: {
    representation: string;
    id: string;
    parameters?: CacheResource<T>["parameters"];
    path: string;
    project: (value: unknown) => T;
    usable?: (data: T) => boolean;
    content?: { key: string; revisionOf(data: T): string };
  },
): CacheResource<T> {
  return {
    domain: "dictionary",
    representation: options.representation,
    id: options.id,
    parameters: options.parameters,
    validate: (value): value is T => {
      try {
        const projected = options.project(value);
        return (
          options.usable?.(projected) !== false &&
          JSON.stringify(projected) === JSON.stringify(value)
        );
      } catch {
        return false;
      }
    },
    fetch: ({ signal, validators }) =>
      fetchConditionalCacheJson<T>({
        signal,
        validators,
        content: options.content,
        maxResponseBytes: 4 * 1024 * 1024,
        request: (init) => request(options.path, init),
        project: (value) => {
          const data = options.project(value);
          if (options.usable?.(data) === false)
            throw new CacheReadError("unavailable");
          return data;
        },
      }),
  };
}

// Preserve installed English snapshots. New languages are separate partitions,
// including source discovery, before network access or conditional validation.
export const dictionarySourcesResource = (
  request: NavigationRequest,
  learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
) =>
  resource(request, {
    representation: "dictionary-sources-v2",
    id: "sources",
    parameters: learningLanguage === "en" ? undefined : { learningLanguage },
    path: dictionaryLanguagePath("/api/dictionary/sources", learningLanguage),
    project: projectDictionarySources,
    usable: (data) => data.runtime?.state !== "unavailable",
  });

/** artifact_version describes the artifact format, NOT an immutable content
 * revision (current compilers use 1). These are bounded mutable representations;
 * retain source_record_hash and conditional validators without claiming otherwise. */
export function dictionaryLookupResource(
  request: NavigationRequest,
  word: string,
  sourceIds?: readonly string[],
  learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
) {
  if (!word.trim()) invalid();
  const ids = [...new Set((sourceIds ?? []).map(sourceId))].sort();
  const query = ids.length
    ? `?${ids.map((id) => `source_id=${encodeURIComponent(id)}`).join("&")}`
    : "";
  return resource<DictionaryMultiLookupResponse>(request, {
    representation: "dictionary-lookup-v2",
    id: word,
    parameters:
      learningLanguage === "en"
        ? { sourceIds: ids }
        : { sourceIds: ids, learningLanguage },
    path: dictionaryLanguagePath(
      `/api/dictionary/sources/lookup/${encodeURIComponent(word)}${query}${query ? "&" : "?"}retained_result=true`,
      learningLanguage,
    ),
    content: {
      key: `dictionary-lookup/${learningLanguage === "en" ? "" : learningLanguage + "/"}${encodeURIComponent(word)}/${ids.join(",") || "all"}/v1`,
      revisionOf: (data) =>
        localInputDigest(
          [...data.results]
            .sort((a, b) =>
              a.source_id < b.source_id
                ? -1
                : a.source_id > b.source_id
                  ? 1
                  : 0,
            )
            .map((row) => [row.source_id, row.source_record_hash || null]),
        ),
    },
    project: (value) => {
      const data = projectDictionaryLookup(value);
      if (
        data.word !== word ||
        (ids.length &&
          (data.results.length !== ids.length ||
            data.results.some((item) => !ids.includes(item.source_id))))
      )
        invalid();
      return data;
    },
  });
}
