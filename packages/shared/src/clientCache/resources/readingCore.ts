import type { components } from "@lumoralingo/api";
import { resolveContentLanguage } from "@lumoralingo/language-core";
import { getMathImageCompanion } from "../../utils/mathImageCompanion";
import { SOURCE_TEXT_ALIGNS } from "../../utils/sourceTextLayout";
import { fetchConditionalCacheJson } from "../conditionalJson";
import { chapterContentKey } from "../localRetention";
import {
  fetchChapterDelivery,
  type ChapterDeliveryTransport,
} from "../chapterDelivery";
import { CacheReadError } from "../errors";
import { projectOriginalImageDeliveryUrls } from "../media/originalImageDelivery";
import type { CacheResource } from "../types";
import type { ReadingNavigationIntent } from "../readingNavigationIntent";
import { cacheSafeResourceUrl, type NavigationRequest } from "./navigation";

export type ReadingCore = components["schemas"]["ReadingCoreResponse"];
export interface ReadingCoreOptions {
  sourceId: string;
  includeSentences: boolean;
  locale: string;
  navigationIntent?: ReadingNavigationIntent;
  delivery?: ChapterDeliveryTransport;
}

const invalid = (): never => {
  throw new CacheReadError("invalid-response");
};
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
const string = (value: unknown): string =>
  typeof value === "string" ? value : invalid();
const integer = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : invalid();
const boolean = (value: unknown): boolean =>
  typeof value === "boolean" ? value : invalid();
const array = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : invalid();
const member = <T extends string>(value: unknown, choices: readonly T[]): T =>
  typeof value === "string" && choices.includes(value as T)
    ? (value as T)
    : invalid();

function copy(
  source: Record<string, unknown>,
  target: Record<string, unknown>,
  keys: readonly string[],
  convert: (value: unknown) => unknown,
) {
  for (const key of keys)
    if (source[key] != null) target[key] = convert(source[key]);
}

/** Package-relative resources survive backend/sidecar port changes. Never save
 * temporary access credentials or absolute machine paths in a content record. */
function relativeResource(value: unknown): string | undefined {
  const raw = string(value);
  if (/^(?:[a-z][a-z\d+.-]*:|[/\\])|[\u0000-\u001f]/i.test(raw))
    return undefined;
  return cacheSafeResourceUrl(raw) ?? undefined;
}

function span(value: unknown, length: number) {
  const raw = object(value);
  const start = integer(raw.start);
  const end = integer(raw.end);
  if (end < start || end > length) invalid();
  return { start, end };
}

function block(value: unknown): ReadingCore["blocks"][number] {
  const raw = object(value);
  const result: Record<string, unknown> = {
    type: member(raw.type, [
      "paragraph",
      "heading",
      "image",
      "subtitle",
      "horizontal_rule",
    ]),
  };
  copy(
    raw,
    result,
    [
      "block_id",
      "anchor_id",
      "source_fragment",
      "text",
      "semantic_role",
      "alt",
      "caption",
    ],
    string,
  );
  copy(
    raw,
    result,
    ["page_index", "image_width", "image_height", "level", "list_level"],
    integer,
  );
  if (raw.list_index != null) {
    if (
      typeof raw.list_index !== "number" ||
      !Number.isSafeInteger(raw.list_index)
    )
      invalid();
    result.list_index = raw.list_index;
  }
  if (raw.first_line_indent_em != null) {
    const value = raw.first_line_indent_em;
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < 0 ||
      value > 4
    )
      invalid();
    result.first_line_indent_em = value;
  }
  if (raw.text_align != null)
    result.text_align = member(raw.text_align, SOURCE_TEXT_ALIGNS);
  if (raw.white_space != null)
    result.white_space = member(raw.white_space, ["normal", "pre"]);
  if (raw.list_kind != null)
    result.list_kind = member(raw.list_kind, ["ordered", "unordered"]);
  if (raw.image_path != null) {
    const path = relativeResource(raw.image_path);
    if (path !== undefined) result.image_path = path;
  }
  if (raw.sentences != null)
    result.sentences = array(raw.sentences).map(string);
  const length = typeof raw.text === "string" ? raw.text.length : 0;
  if (raw.sentence_spans != null)
    result.sentence_spans = array(raw.sentence_spans).map((value) =>
      span(value, length),
    );
  if (raw.inline_spans != null)
    result.inline_spans = array(raw.inline_spans).map((value) => {
      const item = object(value);
      const attributes: Record<string, string> = {};
      const original = item.attributes == null ? {} : object(item.attributes);
      copy(
        original,
        attributes,
        ["title", "lang", "dir", "role", "epub:type"],
        string,
      );
      if (original.href != null) {
        const href = cacheSafeResourceUrl(original.href);
        if (href) attributes.href = href;
      }
      return { kind: string(item.kind), ...span(item, length), attributes };
    });
  return result as ReadingCore["blocks"][number];
}

function toc(value: unknown, depth = 0): Record<string, unknown> {
  if (depth > 32) invalid();
  const raw = object(value);
  const result: Record<string, unknown> = {};
  copy(raw, result, ["id", "title", "source_id", "fragment"], string);
  copy(raw, result, ["chapter_index"], integer);
  if (raw.href != null) {
    const href = relativeResource(raw.href);
    if (href !== undefined) result.href = href;
  }
  if (raw.children != null)
    result.children = array(raw.children).map((value) => toc(value, depth + 1));
  return result;
}

function metadata(value: unknown): Record<string, unknown> {
  const raw = object(value);
  const result: Record<string, unknown> = {};
  copy(
    raw,
    result,
    [
      "source_item_id",
      "source_format",
      "content_language",
      "raw_language_tag",
      "language_source",
      "language_revision",
      "artifact_key",
      "document_revision",
      "start_fragment",
      "end_fragment",
      "split_strategy",
    ],
    string,
  );
  copy(
    raw,
    result,
    [
      "language_rule_version",
      "processor_version",
      "chapter_index",
      "total_chapters",
      "anchor_version",
      "artifact_schema_version",
      "parser_schema_version",
      "document_schema_version",
      "index_schema_version",
      "unit_model_version",
      "spine_index",
      "physical_article_index",
      "physical_sentence_start",
      "physical_sentence_end",
      "physical_sentence_count",
      "logical_sentence_start",
      "logical_sentence_end",
    ],
    integer,
  );
  copy(raw, result, ["has_stable_anchors"], boolean);
  for (const key of ["filename", "href", "document_path", "toc_href"]) {
    if (raw[key] == null) continue;
    const path = relativeResource(raw[key]);
    if (path !== undefined) result[key] = path;
  }
  if (raw.content_profile != null)
    result.content_profile = member(raw.content_profile, [
      "prose",
      "mixed",
      "image_pages",
      "fixed_layout",
    ]);
  if (raw.progress_unit != null)
    result.progress_unit = member(raw.progress_unit, [
      "sentence",
      "page",
      "region",
    ]);
  if (raw.toc != null) result.toc = array(raw.toc).map((value) => toc(value));
  if (raw.capabilities != null) {
    const capabilities: Record<string, unknown> = {};
    copy(
      object(raw.capabilities),
      capabilities,
      [
        "has_catalog",
        "has_units",
        "has_text",
        "has_segments",
        "has_audio",
        "has_images",
        "has_timeline",
        "has_region_alignment",
        "supports_tts_fallback",
        "supports_highlight",
        "supports_sentence_study",
      ],
      boolean,
    );
    result.capabilities = capabilities;
  }
  if (raw.document_spans != null)
    result.document_spans = array(raw.document_spans).map((value) => {
      const item = object(value);
      const projected: Record<string, unknown> = {};
      if (item.document_path != null) {
        const path = relativeResource(item.document_path);
        if (path !== undefined) projected.document_path = path;
      }
      copy(
        item,
        projected,
        ["physical_start", "physical_end", "logical_start", "logical_end"],
        integer,
      );
      // Parser migration evidence belongs to the server, not the reader cache.
      return projected;
    });
  return result;
}

export function projectReadingCore(
  input: unknown,
  options: ReadingCoreOptions,
): ReadingCore {
  const raw = object(input);
  if (raw.requested_source_id !== options.sourceId) invalid();
  const type = member(raw.source_type, ["epub", "plain_text"]);
  const id = string(raw.id);
  if (!id.startsWith(`${type}:`) || !options.sourceId.startsWith(`${type}:`))
    invalid();
  const revision = string(raw.core_revision);
  if (!/^[a-f0-9]{64}$/.test(revision)) invalid();
  const result: ReadingCore = {
    requested_source_id: options.sourceId,
    id,
    source_type: type,
    core_revision: revision,
    title: string(raw.title),
    full_text: string(raw.full_text),
    sentence_count: integer(raw.sentence_count),
    blocks: array(raw.blocks).map(block),
    metadata: metadata(raw.metadata),
  };
  if (type === "epub" && result.metadata.artifact_key !== revision) invalid();
  if (type === "epub") {
    const hints = projectOriginalImageDeliveryUrls(
      object(raw.metadata).image_delivery_urls,
      {
        kind: "epub",
        revision,
        referencedPaths: result.blocks.flatMap((entry) =>
          (entry.type === "image" || getMathImageCompanion(entry)) &&
          entry.image_path
            ? [entry.image_path]
            : [],
        ),
      },
    );
    if (hints) result.metadata.image_delivery_urls = hints;
  }
  if (options.includeSentences) {
    result.sentences = array(raw.sentences).map((value, index) => {
      const item = object(value);
      if (integer(item.index) !== index) invalid();
      const sentence = {
        index,
        text: string(item.text),
      } as NonNullable<ReadingCore["sentences"]>[number];
      copy(item, sentence, ["anchor_id", "block_id"], string);
      copy(item, sentence, ["block_sentence_index"], integer);
      return sentence;
    });
    if (result.sentences.length !== result.sentence_count) invalid();
  }
  return result;
}

export function readingCoreResource(
  request: NavigationRequest,
  options: ReadingCoreOptions,
): CacheResource<ReadingCore> {
  if (!/^(?:epub|plain_text):.+:\d+$/.test(options.sourceId)) invalid();
  const params = new URLSearchParams({
    source_id: options.sourceId,
    include_sentences: String(options.includeSentences),
  });
  return {
    domain: "reading-core",
    representation: "reading-core-v1",
    id: options.sourceId,
    // The retained chapter is independent of the UI locale.
    parameters: { includeSentences: options.includeSentences },
    restore(core) {
      // Older retained chapters predate the server's language decision. Sample
      // only those: an explicit und may represent conflicting book-wide evidence.
      if (core.metadata.content_language) return core;
      const decision = resolveContentLanguage({ text: core.full_text });
      // A 304 revalidates the canonical projection, including referenced image
      // delivery URLs that are projected separately from scalar metadata.
      return projectReadingCore(
        {
          ...core,
          metadata: {
            ...core.metadata,
            content_language: decision.contentLanguage,
            language_source: decision.source,
            language_rule_version: decision.ruleVersion,
            language_revision: core.core_revision,
          },
        },
        options,
      );
    },
    validate: (value): value is ReadingCore => {
      try {
        return (
          JSON.stringify(projectReadingCore(value, options)) ===
          JSON.stringify(value)
        );
      } catch {
        return false;
      }
    },
    fetch: ({ signal, validators }) => {
      let attempted = false;
      const conditional =
        validators.etag !== undefined || validators.lastModified !== undefined;
      const initialRequest = (init: Parameters<NavigationRequest>[1]) => {
        // Only the actual initial unconditional foreground request consumes
        // intent. Repair, renewal and fallback cannot replay it.
        const requestParams = new URLSearchParams(params);
        if (attempted || conditional) options.navigationIntent?.retire();
        else {
          const navigation = options.navigationIntent?.take(
            options.sourceId,
            init.signal,
          );
          if (navigation) {
            requestParams.set(
              "navigation_from_source_id",
              navigation.previousSourceId,
            );
            requestParams.set(
              "navigation_from_revision",
              navigation.previousRevision,
            );
          }
        }
        attempted = true;
        return request(`/api/content/reading/core?${requestParams}`, init);
      };
      const project = (value: unknown) => projectReadingCore(value, options);
      if (
        options.delivery &&
        (typeof options.delivery.sha256 === "function" ||
          typeof globalThis.crypto?.subtle?.digest === "function") &&
        options.sourceId.startsWith("epub:") &&
        !conditional
      )
        return fetchChapterDelivery({
          request,
          initialRequest,
          delivery: options.delivery,
          sourceId: options.sourceId,
          includeSentences: options.includeSentences,
          signal,
          project,
        });
      return fetchConditionalCacheJson<ReadingCore>({
        signal,
        validators,
        request: initialRequest,
        project,
        content: {
          key: chapterContentKey(options.sourceId, options.includeSentences),
          revisionOf: (core) => core.core_revision,
        },
      });
    },
  };
}
