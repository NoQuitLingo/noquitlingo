import { cleanup } from "@testing-library/react";
import { beforeEach, afterEach } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import { authService } from "@noquitlingo/api";
import { clearPdfAnnotationApiTestState } from "./pdfAnnotationApiTestAdapter";
import {
  createClientReadQueryClient,
  usePdfReadModel,
  createPageProgressStore,
} from "@noquitlingo/shared";
import { getPdfBundle, getPdfProgress, putPdfProgress } from "../../api/pdf";

let bookmarks = new Map<string, string>();
let remote = new Map<string, Record<string, unknown>>();
let version = 1;
const progressStore = createPageProgressStore({
  getItem: (key) => bookmarks.get(key) ?? null,
  setItem: (key, raw) => {
    bookmarks.set(key, raw);
  },
  keys: () => [...bookmarks.keys()],
});
let cache: ClientReadCache;
let storage: ReturnType<typeof createMemoryCacheStorage>;
let queries: ReturnType<typeof createClientReadQueryClient>;
export const getPdfReadModelTestCache = () => cache;
export const getPdfProgressStoreForTest = () => progressStore;
function createRuntime() {
  cache = new ClientReadCache(storage);
  const scope = createCacheScope("https://fixture.test", "pdf-ui-fixture");
  cache.setScope(scope);
  authService.setSessionScope(scope);
  authService.setRetainedLocalAccessEnabled(true);
  queries = createClientReadQueryClient(cache);
}
export function restartPdfReadModelTestRuntime() {
  queries.dispose();
  cache.dispose();
  createRuntime();
}
beforeEach(() => {
  clearPdfAnnotationApiTestState();
  bookmarks = new Map();
  remote = new Map();
  version = 1;
  storage = createMemoryCacheStorage();
  createRuntime();
});
afterEach(() => {
  cleanup();
  queries.dispose();
  cache.dispose();
  authService.setRetainedLocalAccessEnabled(false);
  authService.setSessionScope(null);
});

// Existing renderer fixtures predate canonical bundle IDs/revisioned progress.
// Supply their API envelope here; do not fake the cache or read-model lifecycle.
const readResponse = async (path: string, init?: RequestInit) => {
  if (path === "/api/content/progress/sync") {
    const value = JSON.parse(init!.body as string);
    const result = await putPdfProgress(
      value.source_id,
      value.anchor.index,
      value.document_revision,
    );
    const response = {
      ...result,
      source_type: "pdf",
      source_id: value.source_id,
      document_revision: value.document_revision,
      anchor: value.anchor,
      is_completed: Boolean(
        value.is_completed || remote.get(value.source_id)?.is_completed,
      ),
      progress_version: String(++version).padStart(64, "0"),
    };
    remote.set(value.source_id, response);
    return Response.json(response);
  }
  const url = new URL(path, "https://fixture.test");
  const sourceId = url.searchParams.get("source_id")!;
  const revision = url.searchParams.get("document_revision")!;
  if (url.pathname === "/api/content/local-manifest") {
    const bundle = await getPdfBundle(sourceId);
    const documentRevision =
      bundle.metadata?.document_revision ?? `sha256:${"a".repeat(64)}`;
    return Response.json(
      {
        ...bundle,
        id: sourceId,
        metadata: {
          ...bundle.metadata,
          document_revision: documentRevision,
          page_refs:
            bundle.metadata?.page_refs ??
            bundle.blocks?.map((block) => ({
              index: block.page_index,
              asset_path: block.image_path,
              width: block.image_width,
              height: block.image_height,
            })),
        },
      },
      {
        headers: {
          "Cache-Control": "private, max-age=0",
          "X-NoQuitLingo-Local-Retention": "v1",
          "X-NoQuitLingo-Content-Key": `visual-manifest/${encodeURIComponent(sourceId)}/v1`,
          "X-NoQuitLingo-Content-Revision": documentRevision,
          ETag: `"${documentRevision.slice(7)}"`,
        },
      },
    );
  }
  if (url.pathname === "/api/content/progress") {
    const progress = await getPdfProgress(sourceId, revision);
    return Response.json({
      ...progress,
      progress_version: String(version).padStart(64, "0"),
      ...remote.get(sourceId),
      source_id: sourceId,
      source_type: "pdf",
      document_revision: revision,
    });
  }
  throw new Error("Unexpected PDF read");
};
const request = async (path: string, init?: RequestInit) => {
  try {
    return await readResponse(path, init);
  } catch (error) {
    const status = (error as { status?: number } | null)?.status;
    if (typeof status === "number" && status >= 400 && status <= 599)
      return new Response(null, { status });
    throw error;
  }
};
export const useWebPdfReadModel = (sourceId: string) =>
  usePdfReadModel({
    cache,
    request,
    progressStore,
    queryClient: queries.client,
    sourceId,
    locale: "en-US",
  });
