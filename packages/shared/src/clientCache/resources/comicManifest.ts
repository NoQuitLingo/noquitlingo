import { visualLanguageMetadata } from "./visualLanguage";
import { fetchConditionalCacheJson } from "../conditionalJson";
import { CacheReadError } from "../errors";
import { projectOriginalImageDeliveryUrls } from "../media/originalImageDelivery";
import type { CacheResource } from "../types";
import type { NavigationRequest } from "./navigation";
import { isExactDocumentRevision } from "./pdfManifest";

export interface ComicManifest {
  id: string;
  source_type: "comic";
  title: string;
  metadata: {
    document_revision: string;
    content_language?: string;
    language_revision?: string;
    language_source?: string;
    language_rule_version?: number;
    page_count: number;
    image_delivery_urls?: Record<string, string>;
    reading_direction: "ltr" | "rtl" | "unknown";
    page_refs: Array<{
      index: number;
      asset_path: string;
      width?: number;
      height?: number;
    }>;
  };
}

const invalid = (): never => {
  throw new CacheReadError("invalid-response");
};
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
const dimension = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : invalid();

/** Directory only. Archive paths, signed URLs, provider jobs, OCR and learning
 * state have separate owners and must not survive inside this projection. */
export function projectComicManifest(
  input: unknown,
  sourceId: string,
): ComicManifest {
  const value = object(input);
  const metadata = object(value.metadata);
  const count = metadata.page_count;
  if (
    !/^comic:.+:0$/.test(sourceId) ||
    value.id !== sourceId ||
    value.source_type !== "comic" ||
    typeof value.title !== "string" ||
    !isExactDocumentRevision(metadata.document_revision) ||
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count <= 0 ||
    !Array.isArray(metadata.page_refs) ||
    metadata.page_refs.length !== count
  )
    invalid();
  const direction = metadata.reading_direction ?? "unknown";
  if (direction !== "ltr" && direction !== "rtl" && direction !== "unknown")
    invalid();
  const result: ComicManifest = {
    id: sourceId,
    source_type: "comic",
    title: value.title as string,
    metadata: {
      document_revision: metadata.document_revision as string,
      ...visualLanguageMetadata(metadata),
      page_count: count as number,
      reading_direction:
        direction as ComicManifest["metadata"]["reading_direction"],
      page_refs: (metadata.page_refs as unknown[]).map((entry, index) => {
        const page = object(entry);
        if (page.index !== index || page.asset_path !== `pages/${index}`)
          invalid();
        return {
          index,
          asset_path: `pages/${index}`,
          ...(page.width != null ? { width: dimension(page.width) } : {}),
          ...(page.height != null ? { height: dimension(page.height) } : {}),
        };
      }),
    },
  };
  const hints = projectOriginalImageDeliveryUrls(metadata.image_delivery_urls, {
    kind: "comic",
    revision: result.metadata.document_revision,
    referencedPaths: result.metadata.page_refs.map((page) => page.asset_path),
  });
  if (hints) result.metadata.image_delivery_urls = hints;
  return result;
}

export function comicManifestResource(
  request: NavigationRequest,
  sourceId: string,
  _locale: string,
): CacheResource<ComicManifest> {
  return {
    domain: "visual-content",
    denialDomains: ["ocr-result"],
    representation: "comic-manifest-v1",
    id: sourceId,
    parameters: {},
    validate: (value): value is ComicManifest => {
      try {
        return (
          JSON.stringify(projectComicManifest(value, sourceId)) ===
          JSON.stringify(value)
        );
      } catch {
        return false;
      }
    },
    fetch: ({ signal, validators }) =>
      fetchConditionalCacheJson({
        signal,
        validators,
        content: {
          key: `visual-manifest/${encodeURIComponent(sourceId)}/v1`,
          revisionOf: (data) => data.metadata.document_revision,
        },
        request: (init) =>
          request(
            `/api/content/local-manifest?${new URLSearchParams({ source_id: sourceId })}`,
            init,
          ),
        project: (value) => projectComicManifest(value, sourceId),
      }),
  };
}
