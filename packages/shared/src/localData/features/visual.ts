import type { ClientReadCache } from "../../clientCache/clientReadCache";
import type { NavigationRequest } from "../../clientCache/resources/navigation";
import {
  comicManifestResource,
  type ComicManifest,
} from "../../clientCache/resources/comicManifest";
import {
  pdfManifestResource,
  type PdfManifest,
} from "../../clientCache/resources/pdfManifest";
import { pageOcrResource } from "../../clientCache/resources/pageOcr";
import { defineFeatureData } from "../registry";
import { getLocalDataRuntime, type LocalDataRuntime } from "../runtime";
import { projectedRecord, readRecord } from "../records";
import type { LocalImageOwner } from "./images";

export const visualData = defineFeatureData({
  id: "visual-reading",
  preparation: {
    mode: "coordinated",
    owner: "registerVisualPreparation",
    detail:
      "Prepare nearby revision-bound pages and completed OCR through the content/image owners; never start scans.",
  },
  resources: [
    {
      id: "manifests-pages",
      policy: "versioned-content",
      owner: "client-content",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "completed-ocr",
      policy: "versioned-content",
      owner: "ocr-result",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
  ],
  commands: [
    { id: "page-bookmark", mode: "delegated", owner: "page-progress" },
    {
      id: "scan",
      mode: "online",
      owner: "content-ocr",
      reason:
        "A new scan requires an available configured engine and source bytes.",
    },
  ],
});
interface ActiveVisual {
  sourceId: string;
  revision: string;
  pageIndex: number;
  pageCount: number;
}
export async function rememberActiveVisual(
  manifest: PdfManifest | ComicManifest,
  pageIndex: number,
  cache: ClientReadCache,
) {
  const runtime = getLocalDataRuntime(cache),
    admission = cache.getAdmission();
  if (
    !runtime ||
    !admission.scope ||
    !Number.isSafeInteger(pageIndex) ||
    pageIndex < 0 ||
    pageIndex >= manifest.metadata.page_count
  )
    return;
  const context = await runtime.context();
  if (cache.getAdmission() !== admission) return;
  const value: ActiveVisual = {
    sourceId: manifest.id,
    revision: manifest.metadata.document_revision,
    pageIndex,
    pageCount: manifest.metadata.page_count,
  };
  await context.commit({
    origin: "local",
    upserts: [projectedRecord("open-targets", "visual:active", value)],
  });
  runtime.wakeRecipe("visual:nearby");
}
export function registerVisualPreparation(
  runtime: LocalDataRuntime,
  request: NavigationRequest,
  cache: ClientReadCache,
  images: LocalImageOwner,
  assetUrl: (
    sourceId: string,
    assetPath: string,
    revision: string,
    hints?: unknown,
  ) => string,
) {
  return runtime.registerRecipe({
    id: "visual:nearby",
    feature: "visual-reading",
    kind: "asset",
    async run(context) {
      const active = (
        await readRecord(context, "open-targets", "visual:active")
      )?.value as unknown as ActiveVisual | undefined;
      if (!active) return false;
      const resource = active.sourceId.startsWith("pdf:")
        ? pdfManifestResource(request, active.sourceId, "en-US")
        : comicManifestResource(request, active.sourceId, "en-US");
      const manifest = await cache.read<PdfManifest | ComicManifest>(resource, {
        cacheOnly: true,
        signal: context.signal,
      });
      if (manifest.data.metadata.document_revision !== active.revision)
        return false;
      const identity = JSON.stringify(active),
        marker = await context.checkpoint("visual:nearby");
      const offset =
        marker?.snapshot === identity && marker.coverage === "partial"
          ? Number(marker.cursor)
          : 0;
      const pages = manifest.data.metadata.page_refs.slice(
        Math.max(0, active.pageIndex - 1),
        active.pageIndex + 3,
      );
      const page = pages[offset];
      if (!page) return false;
      const hints =
        "image_delivery_urls" in manifest.data.metadata
          ? manifest.data.metadata.image_delivery_urls
          : undefined;
      const uri = assetUrl(
        active.sourceId,
        page.asset_path,
        active.revision,
        hints,
      );
      const ready = await images.prepare(uri, "pages", context.signal);
      // GET only reads an already completed result; it never schedules OCR.
      const ocr = pageOcrResource(request, {
        sourceId: active.sourceId,
        documentRevision: active.revision,
        pageIndex: page.index,
      });
      await cache
        .prefetch(ocr, { signal: context.signal })
        .catch(() => undefined);
      const more = offset + 1 < pages.length;
      await context.commit({
        origin: "remote",
        checkpoint: {
          id: "visual:nearby",
          recipe: 1,
          snapshot: identity,
          cursor: ready ? offset + 1 : offset,
          coverage: ready && !more ? "complete" : "partial",
          synchronizedAt: Date.now(),
        },
      });
      return ready && more;
    },
  });
}
