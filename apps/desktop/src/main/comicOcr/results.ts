import { createHash, randomUUID } from "node:crypto";
import type { ContentOcrResponse } from "@noquitlingo/api";
import type { ComicOcrPage } from "../../shared/comicOcr";
import {
  localScope,
  LOCAL_DATA_LIMITS,
} from "@noquitlingo/shared/local-data/sqlite";
import type { DesktopLocalDataStore } from "../localDataStore";
import { engineSignature } from "./models";

const collection = "generated-results";
const parent = "comic:device:v1";

export function parsePage(input: unknown): ComicOcrPage {
  const { scope, sourceId, documentRevision, pageIndex, languageHint } =
    input as ComicOcrPage;
  if (
    typeof sourceId !== "string" ||
    !/^comic:[^:/\\\s]{1,256}:0$/.test(sourceId) ||
    typeof documentRevision !== "string" ||
    !/^sha256:[0-9a-f]{64}$/.test(documentRevision) ||
    !Number.isSafeInteger(pageIndex) ||
    pageIndex < 0 ||
    (languageHint !== undefined &&
      (typeof languageHint !== "string" ||
        !/^[a-zA-Z0-9-]{1,48}$/.test(languageHint)))
  )
    throw new Error("Invalid comic page");
  return {
    scope: localScope(scope),
    sourceId,
    documentRevision,
    pageIndex,
    languageHint,
  };
}

function key(page: ComicOcrPage) {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        page.sourceId,
        page.documentRevision,
        page.pageIndex,
        page.languageHint ?? null,
        engineSignature,
      ]),
    )
    .digest("hex");
  return parent + ":" + digest;
}

// Keep only the compact worker payload in SQLite. Validate both IPC results
// and persisted rows before reconstructing the reader's existing OCR contract.
function response(
  page: ComicOcrPage,
  raw: unknown,
  generatedAt: string,
): ContentOcrResponse {
  const { width, height, regions } = raw as {
    width: number;
    height: number;
    regions: { text: string; bbox: number[] }[];
  };
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width * height > 40_000_000 ||
    !Array.isArray(regions) ||
    regions.length > 4096 ||
    !Number.isFinite(Date.parse(generatedAt))
  )
    throw new Error("Invalid comic image");
  const target = {
    kind: "page" as const,
    id: String(page.pageIndex),
    index: page.pageIndex,
  };
  const status = regions.length ? "ready" : "no_text";
  let length = 0;
  return {
    status,
    source_id: page.sourceId,
    target,
    result: {
      schema_version: "content-ocr-v1",
      source_type: "comic",
      source_id: page.sourceId,
      document_revision: page.documentRevision,
      target,
      status,
      image_width: width,
      image_height: height,
      coordinate_space: "original_image_pixels",
      coordinate_origin: "top_left",
      coordinate_unit: "pixel",
      geometry_backprojected: true,
      engine_signature: engineSignature,
      normalization_signature:
        "content-ocr-normalizer:v1" +
        (page.languageHint ? `:lang=${page.languageHint}` : ""),
      generated_at: generatedAt,
      regions: regions.map(({ text, bbox }, index) => {
        if (
          typeof text !== "string" ||
          !text.trim() ||
          text.length > 64 * 1024 ||
          (length += text.length) > 256 * 1024 ||
          !Array.isArray(bbox) ||
          bbox.length !== 4 ||
          !bbox.every(Number.isFinite)
        )
          throw new Error("Invalid text region");
        const [x, y, right, bottom] = bbox;
        if (
          x < 0 ||
          y < 0 ||
          right <= x ||
          bottom <= y ||
          right > width ||
          bottom > height
        )
          throw new Error("Invalid bounding box");
        return {
          id: `r${index}`,
          text,
          reading_order: index,
          bbox: { x, y, width: right - x, height: bottom - y },
          geometry_quality: "provider",
          geometry_source: "layout_block",
          provider_granularity: "region",
          interaction_granularity: "region_token_chooser",
          words: [],
        };
      }),
    },
  };
}

export async function readPage(
  store: DesktopLocalDataStore,
  page: ComicOcrPage,
) {
  const id = key(page);
  const { records } = await store.query(page.scope, {
    collection,
    ids: [id],
    limit: 1,
  });
  if (!records.length) return null;
  try {
    const { payload, generatedAt } = JSON.parse(String(records[0].value));
    return response(page, payload, generatedAt);
  } catch {
    return null;
  }
}

export async function savePage(
  store: DesktopLocalDataStore,
  page: ComicOcrPage,
  generation: number,
  payload: unknown,
) {
  const generatedAt = new Date().toISOString();
  const result = response(page, payload, generatedAt);
  const outcome = await store.apply(page.scope, generation, {
    origin: "local",
    upserts: [
      {
        collection,
        parent,
        id: key(page),
        revision: "device:" + randomUUID(),
        order: "",
        search: "",
        value: JSON.stringify({ payload, generatedAt }),
      },
    ],
  });
  if (outcome.status !== "committed") throw new Error("Comic owner changed");
  return result;
}

export async function clearPages(
  store: DesktopLocalDataStore,
  scope: string,
  signal: AbortSignal,
) {
  const generation = await store.generation(scope);
  while (true) {
    signal.throwIfAborted();
    const { records } = await store.query(scope, {
      collection,
      parent,
      limit: LOCAL_DATA_LIMITS.page,
    });
    if (!records.length) return;
    signal.throwIfAborted();
    const outcome = await store.apply(scope, generation, {
      origin: "local",
      removals: records.map(({ id }) => ({ collection, id })),
    });
    if (outcome.status !== "committed") throw new Error("Comic owner changed");
  }
}

export async function hasPages(store: DesktopLocalDataStore, scope: string) {
  const { records } = await store.query(scope, {
    collection,
    parent,
    limit: 1,
  });
  return records.length > 0;
}
