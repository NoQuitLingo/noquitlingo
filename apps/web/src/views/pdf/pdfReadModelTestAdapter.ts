import { cleanup } from "@testing-library/react";
import { beforeEach, afterEach } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import {
  createClientReadQueryClient,
  usePdfReadModel,
} from "@lumoralingo/shared";
import { getPdfBundle, getPdfProgress } from "../../api/pdf";

let cache: ClientReadCache;
let storage: ReturnType<typeof createMemoryCacheStorage>;
let queries: ReturnType<typeof createClientReadQueryClient>;
export const getPdfReadModelTestCache = () => cache;
function createRuntime() {
  cache = new ClientReadCache(storage);
  cache.setScope("pdf-ui-fixture");
  queries = createClientReadQueryClient(cache);
}
export function restartPdfReadModelTestRuntime() {
  queries.dispose();
  cache.dispose();
  createRuntime();
}
beforeEach(() => {
  storage = createMemoryCacheStorage();
  createRuntime();
});
afterEach(() => {
  cleanup();
  queries.dispose();
  cache.dispose();
});

// Existing renderer fixtures predate canonical bundle IDs/revisioned progress.
// Supply their API envelope here; do not fake the cache or read-model lifecycle.
const readResponse = async (path: string) => {
  const url = new URL(path, "https://fixture.test");
  const sourceId = url.searchParams.get("source_id")!;
  const revision = url.searchParams.get("document_revision")!;
  if (url.pathname === "/api/content/bundle") {
    const bundle = await getPdfBundle(sourceId);
    return Response.json({
      ...bundle,
      id: sourceId,
      metadata: {
        ...bundle.metadata,
        document_revision:
          bundle.metadata?.document_revision ?? `sha256:${"a".repeat(64)}`,
        page_refs:
          bundle.metadata?.page_refs ??
          bundle.blocks?.map((block) => ({
            index: block.page_index,
            asset_path: block.image_path,
            width: block.image_width,
            height: block.image_height,
          })),
      },
    });
  }
  if (url.pathname === "/api/content/progress") {
    const progress = await getPdfProgress(sourceId, revision);
    return Response.json({
      ...progress,
      source_id: sourceId,
      source_type: "pdf",
      document_revision: revision,
    });
  }
  throw new Error("Unexpected PDF read");
};
const request = async (path: string) => {
  try {
    return await readResponse(path);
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
    queryClient: queries.client,
    sourceId,
    locale: "en-US",
  });
