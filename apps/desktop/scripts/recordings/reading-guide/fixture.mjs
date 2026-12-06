import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  currentActivityFixture,
  installCurrentActivityJourneyFixtures,
  resolveCurrentActivityFixtureResponse,
} from "../../activity-journeys/current-activity-fixtures.mjs";

export const { pdf } = currentActivityFixture;
export const seenKey = "lumoralingo:reading-guide:v1:dismissed";
export const bookTitle = "The Tideglass Journal";
const { itemId, sourceId } = currentActivityFixture.reading;
export const opening = { id: sourceId, title: "A Map at Low Tide" };
export const second = { id: `epub:${itemId}:1`, title: "The Observatory" };
export const sparse = {
  id: "epub:guide-postcard:0",
  title: "A Postcard from the Coast",
};
export const retry = { id: "epub:guide-ferry:0", title: "The Return Ferry" };
const atlasBookId = "guide-atlas";
export const atlas = { id: `epub:${atlasBookId}:0`, title: "The Harbor Atlas" };
export const subtleDefinition =
  "Hard to notice without paying close attention.";

const bookItems = [
  {
    item_db_id: 1,
    item_id: itemId,
    title: bookTitle,
    summary: "A coastal notebook of maps, tides, and observations.",
    item_type: "book",
    source_format: "epub",
    index_status: "indexed",
    mode_capabilities: { reading: "native", sentence_study: "native" },
  },
  {
    item_db_id: 2,
    item_id: atlasBookId,
    title: atlas.title,
    item_type: "book",
    source_format: "epub",
    index_status: "indexed",
    mode_capabilities: { reading: "native", sentence_study: "unsupported" },
  },
];

const chapterMap = new Map(
  [opening, second, sparse, retry, atlas].map((chapter) => [
    chapter.id,
    chapter,
  ]),
);
const toc = [opening, second].map((chapter, index) => ({
  id: `tideglass-${index}`,
  source_id: chapter.id,
  title: chapter.title,
}));
const lines = [
  "A subtle change in the wind carried the scent of the harbor into the room.",
  "Mara unfolded the map and traced a blue line toward the headland.",
  "The tide was turning, but the remaining pools still caught the morning light.",
  "Along the seawall the old brass markers showed where the boats once moored.",
  "At the end of the path there was a bench with a clear view across the bay.",
  "She stopped to note the time and sketch the curve of the shoreline.",
];

function json(body, status = 200) {
  return { kind: "json", status, body };
}

const standardBundle = resolveCurrentActivityFixtureResponse({
  url: `http://127.0.0.1/api/content/bundle?source_id=${encodeURIComponent(sourceId)}`,
}).body;
const revision = standardBundle.metadata.document_revision;
const isLongBook = (chapter) => chapter === opening || chapter === second;
const chapterSentences = (chapter) =>
  chapter === atlas
    ? []
    : [
        `${chapter.title} began beside the quiet water.`,
        ...Array.from(
          { length: isLongBook(chapter) ? 26 : 6 },
          (_, index) => lines[index % lines.length],
        ),
      ];

function chapterResponse(input, chapter, failLoad) {
  const { method, url, body } = input;
  const id = chapter.id;
  const source_type = "epub";
  const known = resolveCurrentActivityFixtureResponse(input);
  const sentences = chapterSentences(chapter);
  const metadata = {
    ...standardBundle.metadata,
    source_item_id: id.split(":")[1],
    filename: `${id.split(":")[1]}.epub`,
    capabilities: {
      supports_sentence_study: chapter !== sparse && chapter !== atlas,
    },
    toc: isLongBook(chapter) ? toc : [],
    ...(chapter === atlas && {
      content_profile: "image_pages",
      progress_unit: "page",
      page_count: 1,
    }),
  };
  const bundle = {
    ...standardBundle,
    id,
    source_type,
    title: chapter.title,
    full_text: sentences.join(" "),
    sentence_count: sentences.length,
    sentences: sentences.map((text, index) => ({ index, text })),
    blocks:
      chapter === atlas
        ? [
            {
              type: "image",
              page_index: 0,
              image_path: "Images/harbor-atlas.svg",
              image_width: 1000,
              image_height: 1400,
              alt: "Harbor atlas page",
            },
          ]
        : sentences.map((text) => ({
            type: "paragraph",
            text,
            sentences: [text],
          })),
    metadata,
    unclear_sentences: [],
  };
  const progress = {
    source_id: id,
    source_type,
    anchor: { kind: chapter === atlas ? "page" : "sentence", index: 0 },
    document_revision: revision,
    progress_version: "b".repeat(64),
    is_completed: false,
    updated_at: null,
  };
  const includeSentences = url.searchParams.get("include_sentences") === "true";
  const identity = {
    requested_source_id: id,
    id,
    source_type,
    core_revision: revision,
  };
  switch (url.pathname) {
    case "/api/content/reading/core":
      if (chapter === retry && failLoad)
        return json({ detail: "QA fixture: chapter unavailable" }, 503);
      return {
        ...json({
          ...identity,
          title: bundle.title,
          full_text: bundle.full_text,
          sentence_count: bundle.sentence_count,
          blocks: bundle.blocks,
          metadata,
          ...(includeSentences ? { sentences: bundle.sentences } : {}),
        }),
        headers: {
          "Cache-Control": "private, max-age=0",
          "X-Lumora-Local-Retention": "v1",
          "X-Lumora-Content-Key": `chapter-core/${encodeURIComponent(id)}/${includeSentences ? "core-sentences" : "core"}`,
          "X-Lumora-Content-Revision": revision,
          ETag: `"reading-core-v1-${revision}"`,
        },
      };
    case "/api/content/reading/state":
      return {
        ...json({
          ...identity,
          study_highlights: [],
          unclear_sentences: [],
          metadata: { resume_anchor: progress.anchor },
          reader_bootstrap: {
            schema_version: 1,
            navigation: { previous: null, next: null },
            lookup: { count: 0, capped: false },
            revisions: { core: revision, study: "reading-guide:1" },
          },
        }),
        headers: { "Cache-Control": "no-store" },
      };
    case "/api/content/bundle":
      return json(bundle);
    case "/api/content/progress":
      return method === "GET"
        ? json(progress)
        : (known ??
            json({ ...progress, anchor: body?.anchor ?? progress.anchor }));
    case "/api/content/progress/resolve":
      return json({
        ...progress,
        requested_source_id: id,
        content_version: revision,
        anchor: {
          kind: progress.anchor.kind,
          index: Number(url.searchParams.get("anchor_index")),
        },
        total: chapter === atlas ? 1 : sentences.length,
        progress,
      });
    case "/api/content/progress/replay":
      return (
        known ?? json({ ...progress, anchor: body?.anchor ?? progress.anchor })
      );
    default:
      return known;
  }
}

const pdfBundlePath = `/api/content/bundle?source_id=${encodeURIComponent(pdf.sourceId)}`;
const fixtureOrigin = "http://127.0.0.1";
const pdfBundle = resolveCurrentActivityFixtureResponse({
  url: new URL(pdfBundlePath, fixtureOrigin),
}).body;
const pdfDocument = resolveCurrentActivityFixtureResponse({
  url: new URL("/api/content/asset?path=document.pdf", fixtureOrigin),
});
const pdfRevision = `sha256:${createHash("sha256").update(pdfDocument.body).digest("hex")}`;

function pdfFixture({ method, url, body }) {
  if ((url.searchParams.get("source_id") ?? body?.source_id) !== pdf.sourceId)
    return null;
  switch (url.pathname) {
    case "/api/content/local-manifest":
    case "/api/content/bundle":
      return method === "GET"
        ? json({
            ...pdfBundle,
            metadata: {
              ...pdfBundle.metadata,
              document_asset_path: "document",
              document_revision: pdfRevision,
            },
          })
        : null;
    case "/api/content/asset":
      return url.searchParams.get("path") === "document" ? pdfDocument : null;
    case "/api/content/annotations/local":
      return method === "GET" ? json({ items: [], next_id: null }) : null;
    case "/api/content/progress":
    case "/api/content/progress/sync":
      return json({
        source_id: pdf.sourceId,
        source_type: "pdf",
        document_revision: pdfRevision,
        progress_version: "b".repeat(64),
        anchor: body?.anchor ?? { kind: "page", index: 0 },
        is_completed: false,
        updated_at: null,
      });
    default:
      return null;
  }
}

function studyFixture(input, basisByChapter) {
  const { method, url, body } = input;
  const prefix = "/api/learning/local/prepare/study/";
  const preparation = method === "GET" && url.pathname.startsWith(prefix);
  const write =
    method === "POST" &&
    url.pathname === "/api/learning/local/evidence" &&
    body?.domain === "study";
  if (!preparation && !write) return null;
  const target = preparation
    ? decodeURIComponent(url.pathname.slice(prefix.length))
    : body.target;
  const chapter = chapterMap.get(target);
  if (!chapter) return null;
  const sentences = chapterSentences(chapter);
  const basis = basisByChapter.get(target) ?? `sha256:${"b".repeat(64)}`;
  const common = {
    protocol_version: 1,
    domain: "study",
    target,
    content_revision: revision,
  };
  if (preparation) {
    return json({
      ...common,
      basis,
      data: {
        source_type: chapter.id.split(":")[0],
        progress: {
          source_id: target,
          studied_count: 0,
          clear_count: 0,
          unclear_count: 0,
          current_index: 0,
        },
        studied_indexes: [],
        studied_responses: {},
        sentence_total: sentences.length,
        highlights: {
          source_id: target,
          studied_count: 0,
          clear_count: 0,
          unclear_sentences: [],
          word_clicks: [],
          phrase_clicks: [],
        },
      },
    });
  }
  const observation = body.command?.value;
  const command = body.command?.type;
  const sentence = sentences[observation?.sentence_index];
  const allowLookup =
    command === "reading.lookup" &&
    observation?.context_sentence === sentence &&
    observation?.word === "subtle";
  const allowEnroll =
    command === "study.enroll" &&
    observation?.sentence_text === sentence &&
    observation?.reason === "lookup";
  if (
    body.protocol_version !== 1 ||
    body.content_revision !== revision ||
    typeof body.operation_id !== "string" ||
    observation?.source_id !== target ||
    !sentence ||
    (!allowLookup && !allowEnroll)
  )
    return null;
  const nextBasis = `sha256:${createHash("sha256").update(body.operation_id).digest("hex")}`;
  basisByChapter.set(target, nextBasis);
  return json({
    ...common,
    operation_id: body.operation_id,
    command_type: command,
    basis: nextBasis,
    result: allowEnroll ? { id: "87c5cae6-54f4-4231-9165-6bcde1e47d92" } : {},
  });
}

export async function preparePage(page, appOrigin) {
  const controls = { failLoad: false, failDictionary: false };
  const basisByChapter = new Map();
  await page.route(
    (url) => url.origin !== appOrigin && /^https?:$/.test(url.protocol),
    (route) =>
      new URL(route.request().url()).hostname === "fonts.googleapis.com"
        ? route.fulfill({
            contentType: "text/css",
            body: "/* The isolated run uses system fonts. */",
          })
        : route.abort("blockedbyclient"),
  );
  await page.addInitScript(() => {
    const settings = JSON.parse(localStorage.getItem("user_settings") ?? "{}");
    localStorage.setItem(
      "user_settings",
      JSON.stringify({
        ...settings,
        uiLocalePreference: "en-US",
        theme: "system",
        autoPronounce: false,
      }),
    );
  });
  const api = await installCurrentActivityJourneyFixtures(page, {
    async respond(input) {
      const { method, url, body } = input;
      if (
        url.pathname === "/api/content/reading/core" &&
        url.searchParams.get("source_id") === retry.id
      ) {
        await controls.readGate?.promise;
      }
      switch (url.pathname) {
        case "/api/client-policy":
          return method === "GET"
            ? json({
                podcast_audio: { relay_allowed: true },
                podcast_rss: { fetch_mode: "server" },
                beta: { opt_in_available: true },
              })
            : null;
        case "/api/settings/ai-consent":
          return method === "GET" ? json({ choices: [] }) : null;
        case "/api/content/index/status":
          return method === "GET"
            ? json({
                schema_version: "1.0",
                scope: "reading",
                status: "idle",
                rerun_requested: false,
                generation: 1,
                stats: {},
              })
            : null;
        case "/api/content/local-source-library": {
          const limit = Number(url.searchParams.get("items_limit") ?? 20);
          const offset = Number(url.searchParams.get("items_offset") ?? 0);
          return json({
            schema_version: "1.0",
            sources: [
              {
                source_db_id: 1,
                source_id: "builtin:reading:local",
                source_type: "reading",
                title: "Local Books",
                item_count: bookItems.length,
                items_limit: limit,
                items_offset: offset,
                has_more_items: offset + limit < bookItems.length,
                items: bookItems.slice(offset, offset + limit),
              },
            ],
          });
        }
        case "/api/shelf/items/1/open":
        case "/api/shelf/items/2/open": {
          assert.equal(method, "POST");
          assert.equal(body?.mode, "reading");
          const book = bookItems[url.pathname.includes("/2/") ? 1 : 0];
          return json({
            path: "/reading",
            query: { book_id: book.item_id },
            canonical_source_id: book.item_id,
            document_revision: revision,
          });
        }
        case "/api/content/catalog/epub":
          return json({
            items: bookItems.map((book) => ({
              id: book.item_id,
              title: book.title,
              filename: `${book.item_id}.epub`,
              size_bytes: 2048,
            })),
          });
        case "/api/content/units/epub": {
          const atlasSelected = url.searchParams.get("item_id") === atlasBookId;
          const book = bookItems[atlasSelected ? 1 : 0];
          const bookToc = atlasSelected
            ? [{ id: "atlas-0", source_id: atlas.id, title: atlas.title }]
            : toc;
          return json({
            item_id: book.item_id,
            title: book.title,
            document_revision: revision,
            offset: 0,
            total_units: bookToc.length,
            has_more: false,
            units: bookToc.map((item, index) => ({
              ...item,
              id: item.source_id,
              index,
              status: "not_started",
              sentence_count: atlasSelected ? 0 : 27,
            })),
            toc: bookToc,
          });
        }
        case "/api/dictionary/sources":
          return json({
            items: [
              {
                source_id: "free_ecdict",
                display_name: "Fixture Dictionary",
                kind: "free",
                format: "sqlite",
                artifact_version: 1,
                status: "ready",
                capabilities: ["entry"],
              },
            ],
            runtime: {
              state: "ready",
              source_count: 1,
              queryable_source_count: 1,
            },
          });
        case "/api/dictionary/sources/lookup/subtle":
          return controls.failDictionary
            ? json(
                { detail: "QA fixture: dictionary temporarily unavailable" },
                503,
              )
            : json({
                word: "subtle",
                found: true,
                results: [
                  {
                    source_id: "free_ecdict",
                    word: "subtle",
                    found: true,
                    entry: {
                      source_id: "free_ecdict",
                      word: "subtle",
                      headword: "subtle",
                      language: "en",
                      definitions: [{ text: subtleDefinition }],
                    },
                  },
                ],
              });
        case "/api/settings/preferences":
          if (method === "GET")
            return json({
              revision: 0,
              preferences: {
                theme: "system",
                uiLocalePreference: "en-US",
                autoPronounce: false,
              },
              field_updated_at: {},
              updated_at: null,
            });
          break;
      }
      const local = pdfFixture(input) ?? studyFixture(input, basisByChapter);
      if (local) return local;
      const chapter = chapterMap.get(
        url.searchParams.get("source_id") ?? body?.source_id,
      );
      return chapter
        ? chapterResponse(input, chapter, controls.failLoad)
        : resolveCurrentActivityFixtureResponse(input);
    },
  });
  return { api, controls };
}
