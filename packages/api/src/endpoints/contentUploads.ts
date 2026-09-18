import {
  apiDelete,
  apiGet,
  apiPostForm,
  authService,
  AuthRuntimeChangedError,
} from "../auth";
import { publishApiMutation } from "../apiMutations";
import { runWithRequestDeadline } from "../requestDeadline";
import type { components } from "../schema";

const CONTENT_UPLOADS_PATH = "/api/content/uploads";
const DEFAULT_POLL_INTERVAL_MS = 1_000;
const DEFAULT_WAIT_TIMEOUT_MS = 10 * 60 * 1_000;
const MAX_HISTORY_PAGE_SIZE = 100;

export const CONTENT_UPLOAD_FORMATS = [
  "epub",
  "pdf",
  "mobi",
  "azw",
  "azw3",
] as const;

export type ContentUploadFormat = (typeof CONTENT_UPLOAD_FORMATS)[number];
export type ContentUpload = components["schemas"]["ContentUploadResponse"];
export type ContentUploadStatus = ContentUpload["status"];
export type ContentUploadList =
  components["schemas"]["ContentUploadListResponse"];
export type ContentUploadRemoval =
  components["schemas"]["ContentUploadRemovalResponse"];
export type ContentUploadError = components["schemas"]["ContentUploadError"];

export const CONTENT_UPLOAD_MEDIA_TYPE_BY_FORMAT: Readonly<
  Record<ContentUploadFormat, string>
> = Object.freeze({
  epub: "application/epub+zip",
  pdf: "application/pdf",
  mobi: "application/x-mobipocket-ebook",
  azw: "application/vnd.amazon.ebook",
  azw3: "application/vnd.amazon.ebook",
});

export const CONTENT_UPLOAD_MEDIA_TYPES = Object.freeze([
  ...new Set(Object.values(CONTENT_UPLOAD_MEDIA_TYPE_BY_FORMAT)),
]) as readonly string[];

export const CONTENT_UPLOAD_FILE_EXTENSIONS = Object.freeze(
  CONTENT_UPLOAD_FORMATS.map((format) => `.${format}`),
) as readonly `.${ContentUploadFormat}`[];

export const CONTENT_UPLOAD_ACCEPT = [
  ...CONTENT_UPLOAD_FILE_EXTENSIONS,
  ...CONTENT_UPLOAD_MEDIA_TYPES,
].join(",");

export interface ContentUploadRequestOptions {
  signal?: AbortSignal;
}

export interface ContentUploadListOptions extends ContentUploadRequestOptions {
  cursor?: string | null;
  limit?: number;
}

export interface ContentUploadWaitOptions extends ContentUploadRequestOptions {
  pollIntervalMs?: number;
  timeoutMs?: number;
  onUpdate?: (upload: ContentUpload) => void;
  /** Batch coordinators suppress per-file invalidation and publish once on drain. */
  mutationNotification?: "auto" | "none";
}

export interface ContentUploadBatchCompletedEvent {
  readonly scope: string;
}

const batchCompletedListeners = new Set<
  (event: ContentUploadBatchCompletedEvent) => void
>();

export function subscribeContentUploadBatchCompletions(
  listener: (event: ContentUploadBatchCompletedEvent) => void,
): () => void {
  batchCompletedListeners.add(listener);
  return () => batchCompletedListeners.delete(listener);
}

const TERMINAL_CONTENT_UPLOAD_STATUSES: ReadonlySet<ContentUploadStatus> =
  new Set(["ready", "failed", "removed"]);

function normalizedNonNegativeDuration(
  value: number | undefined,
  fallback: number,
): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : fallback;
}

function normalizedPositiveDuration(
  value: number | undefined,
  fallback: number,
): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

function abortError(): Error {
  const error = new Error("Request aborted");
  error.name = "AbortError";
  return error;
}

function waitForDelay(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(done, delayMs);
    signal.addEventListener("abort", aborted, { once: true });

    function cleanup() {
      globalThis.clearTimeout(timer);
      signal.removeEventListener("abort", aborted);
    }

    function done() {
      cleanup();
      resolve();
    }

    function aborted() {
      cleanup();
      reject(abortError());
    }
  });
}

function assertRuntimeCurrent(isCurrent: () => boolean): void {
  if (!isCurrent()) throw new AuthRuntimeChangedError();
}

/** Notify narrow live shelf owners without invalidating unrelated desktop reads. */
export function notifyContentUploadBatchCompleted(
  scope: string | null = authService.getSessionScope(),
): void {
  if (!scope) return;
  const event = Object.freeze({ scope });
  for (const listener of batchCompletedListeners) {
    try {
      listener(event);
    } catch {
      /* Shelf refresh failures must not fail a completed upload batch. */
    }
  }
}

function publishTerminalMutation(
  scope: string | null,
  upload: ContentUpload,
): void {
  if (upload.status === "ready") {
    publishApiMutation(scope, "POST", CONTENT_UPLOADS_PATH);
  } else if (upload.status === "removed") {
    publishApiMutation(
      scope,
      "DELETE",
      `${CONTENT_UPLOADS_PATH}/assets/${encodeURIComponent(upload.asset_id)}`,
    );
  }
}

export function getContentUploadFormatFromFilename(
  filename: string,
): ContentUploadFormat | null {
  const basename = filename.replaceAll("\\", "/").split("/").pop() ?? "";
  const dot = basename.lastIndexOf(".");
  if (dot < 0) return null;
  const extension = basename.slice(dot + 1).toLowerCase();
  return CONTENT_UPLOAD_FORMATS.find((format) => format === extension) ?? null;
}

export function isSupportedContentUploadFilename(filename: string): boolean {
  return getContentUploadFormatFromFilename(filename) !== null;
}

export function isTerminalContentUploadStatus(
  status: ContentUploadStatus,
): boolean {
  return TERMINAL_CONTENT_UPLOAD_STATUSES.has(status);
}

async function createContentUpload(
  formData: FormData,
  options: ContentUploadRequestOptions = {},
): Promise<ContentUpload> {
  return apiPostForm(CONTENT_UPLOADS_PATH, formData, {
    cache: "no-store",
    headers: { Accept: "application/json" },
    mutationNotification: "none",
    signal: options.signal,
  }) as Promise<ContentUpload>;
}

async function getContentUpload(
  uploadId: string,
  options: ContentUploadRequestOptions = {},
): Promise<ContentUpload> {
  return apiGet(`${CONTENT_UPLOADS_PATH}/${encodeURIComponent(uploadId)}`, {
    cache: "no-store",
    signal: options.signal,
  }) as Promise<ContentUpload>;
}

async function listContentUploads(
  options: ContentUploadListOptions = {},
): Promise<ContentUploadList> {
  const requestedLimit = options.limit ?? 20;
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(MAX_HISTORY_PAGE_SIZE, Math.max(1, Math.trunc(requestedLimit)))
    : 20;
  const query = new URLSearchParams({ limit: String(limit) });
  if (options.cursor) query.set("cursor", options.cursor);
  return apiGet(`${CONTENT_UPLOADS_PATH}?${query}`, {
    cache: "no-store",
    signal: options.signal,
  }) as Promise<ContentUploadList>;
}

async function removeContentUploadAsset(
  assetId: string,
  options: ContentUploadRequestOptions = {},
): Promise<ContentUploadRemoval> {
  return apiDelete(
    `${CONTENT_UPLOADS_PATH}/assets/${encodeURIComponent(assetId)}`,
    { signal: options.signal },
  ) as Promise<ContentUploadRemoval>;
}

async function waitForTerminalContentUpload(
  uploadOrId: ContentUpload | string,
  options: ContentUploadWaitOptions = {},
): Promise<ContentUpload> {
  const pollIntervalMs = normalizedNonNegativeDuration(
    options.pollIntervalMs,
    DEFAULT_POLL_INTERVAL_MS,
  );
  const timeoutMs = normalizedPositiveDuration(
    options.timeoutMs,
    DEFAULT_WAIT_TIMEOUT_MS,
  );
  const isRuntimeCurrent = authService.captureRuntimeGuard();
  const mutationScope = authService.getSessionScope();
  const initial = typeof uploadOrId === "string" ? null : uploadOrId;
  const uploadId =
    typeof uploadOrId === "string" ? uploadOrId : uploadOrId.upload_id;

  return runWithRequestDeadline(
    async (signal) => {
      let current = initial ?? (await getContentUpload(uploadId, { signal }));
      assertRuntimeCurrent(isRuntimeCurrent);
      options.onUpdate?.(current);
      assertRuntimeCurrent(isRuntimeCurrent);

      while (!isTerminalContentUploadStatus(current.status)) {
        await waitForDelay(pollIntervalMs, signal);
        assertRuntimeCurrent(isRuntimeCurrent);
        current = await getContentUpload(uploadId, { signal });
        assertRuntimeCurrent(isRuntimeCurrent);
        options.onUpdate?.(current);
        assertRuntimeCurrent(isRuntimeCurrent);
      }

      if (options.mutationNotification !== "none") {
        publishTerminalMutation(mutationScope, current);
      }
      return current;
    },
    timeoutMs,
    options.signal,
  );
}

export const contentUploadsApi = Object.freeze({
  create: createContentUpload,
  get: getContentUpload,
  list: listContentUploads,
  remove: removeContentUploadAsset,
  waitForTerminal: waitForTerminalContentUpload,
});
