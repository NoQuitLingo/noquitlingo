import { useSyncExternalStore } from "react";
import { ApiError } from "@noquitlingo/api";
import type { ComicOcrPage } from "../../../../desktop/src/shared/comicOcr";
import { getWebClientCache } from "../../lib/webClientCache";
import {
  ComicModelMissing,
  OriginalPageUnavailable,
  deviceComicManifest,
  devicePage,
  openDeviceComicScan,
  readDeviceComicPage,
  scanDeviceComicPage,
} from "../../api/deviceComicOcr";

type Batch = {
  scope: string;
  epoch: number;
  sourceId: string;
  status:
    | "running"
    | "completed"
    | "cancelled"
    | "failed"
    | "original"
    | "modelNeeded";
  total: number;
  ready: number;
  noText: number;
  failed: number;
};

// One foreground batch across reader/library navigation. The native page store
// is the only checkpoint. No second copy of pages, OCR text or previews.
let batch: Batch | undefined;
let active: AbortController | undefined;
const listeners = new Set<() => void>();
const pageListeners = new Set<(page: ComicOcrPage) => void>();

export function subscribeDeviceComicPages(
  listener: (page: ComicOcrPage) => void,
) {
  pageListeners.add(listener);
  return () => {
    pageListeners.delete(listener);
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const snapshot = () => batch;
export function useDeviceComicBatch(scope: string | null) {
  const state = useSyncExternalStore(subscribe, snapshot, () => undefined);
  return state &&
    state.scope === scope &&
    state.epoch === getWebClientCache().getAdmission().epoch
    ? state
    : undefined;
}

export function resetDeviceComicBatch() {
  active?.abort();
  active = undefined;
  batch = undefined;
  listeners.forEach((listener) => listener());
}

export function cancelDeviceComicBatch(scope: string, sourceId: string) {
  if (batch?.scope === scope && batch.sourceId === sourceId) active?.abort();
}

export async function startDeviceComicBatch(
  scope: string,
  sourceId: string,
  force = false,
) {
  if (active && !active.signal.aborted) return;
  const controller = new AbortController();
  const { signal } = controller;
  active = controller;
  let owner: ReturnType<typeof openDeviceComicScan> | undefined;
  const job: Batch = {
    scope,
    sourceId,
    epoch: getWebClientCache().getAdmission().epoch,
    status: "running",
    total: 0,
    ready: 0,
    noText: 0,
    failed: 0,
  };
  const publish = () => {
    if (controller !== active) return;
    batch = { ...job };
    listeners.forEach((listener) => listener());
  };
  publish();
  try {
    owner = openDeviceComicScan(scope, controller);
    if (!(await window.noQuitLingoDesktop?.comicOcr?.status())?.installed)
      throw new ComicModelMissing();
    owner.check();
    const manifest = await deviceComicManifest(sourceId, signal);
    owner.check();
    job.total = manifest.metadata.page_count;
    publish();
    for (let index = 0; index < job.total; index++) {
      owner.check();
      const page = devicePage(scope, manifest, index);
      try {
        const existing = force ? null : await readDeviceComicPage(page, signal);
        const result =
          existing ??
          (await scanDeviceComicPage(page, manifest, signal, owner.check));
        owner.check();
        if (result.status === "ready") job.ready++;
        else job.noText++;
        if (!existing) pageListeners.forEach((listener) => listener(page));
      } catch (error) {
        owner.check();
        if (
          error instanceof ApiError ||
          (error instanceof DOMException && error.name === "AbortError")
        )
          throw error;
        job.failed++;
        if (error instanceof OriginalPageUnavailable) throw error;
      }
      publish();
    }
    job.status = job.failed ? "failed" : "completed";
  } catch (error) {
    job.status =
      signal.aborted ||
      (error instanceof DOMException && error.name === "AbortError")
        ? "cancelled"
        : error instanceof OriginalPageUnavailable
          ? "original"
          : error instanceof ComicModelMissing
            ? "modelNeeded"
            : "failed";
  } finally {
    owner?.close();
    publish();
    if (active === controller) active = undefined;
  }
}
