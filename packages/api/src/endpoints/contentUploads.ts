import {
  apiErrorFromResponse,
  apiGet,
  apiPost,
  authFetch,
  authService,
  AuthRuntimeChangedError,
  ApiError,
  type FetchImplementation,
} from "../auth";
import { publishApiMutation } from "../apiMutations";
import { runWithRequestDeadline } from "../requestDeadline";
import type { components } from "../schema";

const CONTENT_UPLOADS_PATH = "/api/content/uploads";
const DEFAULT_POLL_INTERVAL_MS = 1_000;
const DEFAULT_WAIT_TIMEOUT_MS = 10 * 60 * 1_000;
const MAX_HISTORY_PAGE_SIZE = 100;
const MAX_ACTIVE_SESSION_PAGE_SIZE = 100;

export const READING_CONTENT_UPLOAD_FORMATS = [
  "epub",
  "pdf",
  "mobi",
  "azw",
  "azw3",
] as const;
export const AUDIOBOOK_CONTENT_UPLOAD_FORMATS = [
  "mp3",
  "m4a",
  "m4b",
  "wav",
  "zip",
] as const;
export const COMIC_CONTENT_UPLOAD_FORMATS = [
  "cbz",
  "cbr",
  "zip",
  "rar",
  "epub",
] as const;
export const CONTENT_UPLOAD_FORMATS = [
  ...new Set([
    ...READING_CONTENT_UPLOAD_FORMATS,
    ...AUDIOBOOK_CONTENT_UPLOAD_FORMATS,
    ...COMIC_CONTENT_UPLOAD_FORMATS,
  ]),
] as const;

export type ReadingContentUploadFormat =
  (typeof READING_CONTENT_UPLOAD_FORMATS)[number];
export type AudiobookContentUploadFormat =
  (typeof AUDIOBOOK_CONTENT_UPLOAD_FORMATS)[number];
export type ComicContentUploadFormat =
  (typeof COMIC_CONTENT_UPLOAD_FORMATS)[number];
export type ContentUploadFormat = (typeof CONTENT_UPLOAD_FORMATS)[number];
export type ContentUpload = components["schemas"]["ContentUploadResponse"];
export type ContentUploadStatus = ContentUpload["status"];
export type ContentUploadList =
  components["schemas"]["ContentUploadListResponse"];
export type ContentUploadError = components["schemas"]["ContentUploadError"];
export type ContentUploadSession =
  components["schemas"]["ContentUploadSessionResponse"];
export type ContentUploadSessionCreate =
  components["schemas"]["ContentUploadSessionCreate"];
export type ContentUploadSessionFileCreate =
  components["schemas"]["ContentUploadSessionFileCreate"];
export type ContentUploadSessionList =
  components["schemas"]["ContentUploadSessionListResponse"];
export type ContentUploadChunk =
  components["schemas"]["ContentUploadChunkResponse"];
export type ContentUploadSessionStatus = ContentUploadSession["status"];
export type ContentUploadKind = ContentUpload["content_kind"];
export type ContentUploadInputKind = ContentUploadSession["input_kind"];

export const CONTENT_UPLOAD_MEDIA_TYPE_BY_FORMAT: Readonly<
  Record<ContentUploadFormat, string>
> = Object.freeze({
  epub: "application/epub+zip",
  pdf: "application/pdf",
  mobi: "application/x-mobipocket-ebook",
  azw: "application/vnd.amazon.ebook",
  azw3: "application/vnd.amazon.ebook",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  m4b: "audio/mp4",
  wav: "audio/wav",
  zip: "application/zip",
  cbz: "application/vnd.comicbook+zip",
  cbr: "application/vnd.comicbook-rar",
  rar: "application/vnd.rar",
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

export interface ContentUploadSessionListOptions extends ContentUploadRequestOptions {
  active?: boolean;
  limit?: number;
}

export interface ContentUploadChunkRequest extends ContentUploadRequestOptions {
  sessionId: string;
  fileId: string;
  offset: number;
  body: BodyInit;
  fetchImplementation?: FetchImplementation;
}

export interface ContentUploadWaitOptions extends ContentUploadRequestOptions {
  pollIntervalMs?: number;
  timeoutMs?: number;
  onUpdate?: (upload: ContentUpload) => void;
  /** Batch coordinators suppress per-file invalidation and publish once on drain. */
  mutationNotification?: "auto" | "none";
}

export interface ContentUploadSessionWaitOptions extends ContentUploadRequestOptions {
  pollIntervalMs?: number;
  timeoutMs?: number;
  onUpdate?: (session: ContentUploadSession) => void;
  mutationNotification?: "auto" | "none";
}

export interface ContentUploadClassification {
  contentKind: ContentUploadKind;
  inputKind: "file" | "zip";
  format: ContentUploadFormat;
}

export interface ContentUploadBatchCompletedEvent {
  readonly scope: string;
  readonly readyKinds?: readonly ContentUploadKind[];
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
const TERMINAL_CONTENT_UPLOAD_SESSION_STATUSES: ReadonlySet<ContentUploadSessionStatus> =
  new Set(["failed", "canceled", "expired"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

function invalidResponse(): ApiError {
  return new ApiError(502, "The upload response was invalid.", undefined, {
    code: "response.invalid",
    params: Object.freeze({}),
    retryable: true,
  });
}

function requireContentUploadSession(value: unknown): ContentUploadSession {
  if (
    !isRecord(value) ||
    typeof value.session_id !== "string" ||
    typeof value.status !== "string" ||
    typeof value.total_size_bytes !== "number" ||
    typeof value.received_size_bytes !== "number" ||
    typeof value.max_chunk_bytes !== "number" ||
    !Array.isArray(value.files)
  ) {
    throw invalidResponse();
  }
  return value as ContentUploadSession;
}

function requireContentUploadSessionList(
  value: unknown,
): ContentUploadSessionList {
  if (!isRecord(value) || !Array.isArray(value.items)) throw invalidResponse();
  return {
    items: value.items.map(requireContentUploadSession),
  };
}

function requireContentUploadChunk(value: unknown): ContentUploadChunk {
  if (
    !isRecord(value) ||
    typeof value.file_id !== "string" ||
    typeof value.received_size_bytes !== "number" ||
    typeof value.session_received_size_bytes !== "number" ||
    typeof value.session_total_size_bytes !== "number"
  ) {
    throw invalidResponse();
  }
  return value as ContentUploadChunk;
}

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
  readyKinds?: readonly ContentUploadKind[],
): void {
  if (!scope) return;
  const event = Object.freeze({
    scope,
    ...(readyKinds ? { readyKinds: Object.freeze([...readyKinds]) } : {}),
  });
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

/** Valid destinations in legacy-default order; filename checks are not validation. */
export function getContentUploadDestinations(
  filename: string,
): readonly ContentUploadKind[] {
  const format = getContentUploadFormatFromFilename(filename);
  if (!format) return [];
  const destinations: ContentUploadKind[] = [];
  if (
    READING_CONTENT_UPLOAD_FORMATS.includes(
      format as ReadingContentUploadFormat,
    )
  ) {
    destinations.push("reading");
  }
  if (
    AUDIOBOOK_CONTENT_UPLOAD_FORMATS.includes(
      format as AudiobookContentUploadFormat,
    )
  ) {
    destinations.push("audiobook");
  }
  if (
    COMIC_CONTENT_UPLOAD_FORMATS.includes(format as ComicContentUploadFormat)
  ) {
    destinations.push("comic");
  }
  return destinations;
}

/** An incompatible explicit destination is rejected, never replaced by a default. */
export function classifyContentUploadFilename(
  filename: string,
  destination?: ContentUploadKind,
): ContentUploadClassification | null {
  const format = getContentUploadFormatFromFilename(filename);
  const destinations = getContentUploadDestinations(filename);
  const contentKind = destination ?? destinations[0];
  if (!format || !contentKind || !destinations.includes(contentKind))
    return null;
  return {
    contentKind,
    inputKind: contentKind === "audiobook" && format === "zip" ? "zip" : "file",
    format,
  };
}

export function isSupportedContentUploadFilename(filename: string): boolean {
  return classifyContentUploadFilename(filename) !== null;
}

export function isTerminalContentUploadStatus(
  status: ContentUploadStatus,
): boolean {
  return TERMINAL_CONTENT_UPLOAD_STATUSES.has(status);
}

async function createContentUpload(
  formData: FormData,
  options: ContentUploadRequestOptions & {
    fetchImplementation?: FetchImplementation;
  } = {},
): Promise<ContentUpload> {
  return requireAuthenticatedJson(
    CONTENT_UPLOADS_PATH,
    {
      method: "POST",
      body: formData,
      cache: "no-store",
      headers: { Accept: "application/json" },
      mutationNotification: "none",
      signal: options.signal,
    },
    options.fetchImplementation,
  ) as Promise<ContentUpload>;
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

async function requireAuthenticatedJson(
  path: string,
  init: RequestInit & { mutationNotification?: "auto" | "none" },
  fetchImplementation?: FetchImplementation,
): Promise<unknown> {
  const isRuntimeCurrent = authService.captureRuntimeGuard();
  const response = fetchImplementation
    ? await authFetch(path, init, fetchImplementation)
    : await authFetch(path, init);
  assertRuntimeCurrent(isRuntimeCurrent);
  if (!response.ok) {
    throw await apiErrorFromResponse(response, "The upload request failed.");
  }
  try {
    const payload: unknown = await response.json();
    assertRuntimeCurrent(isRuntimeCurrent);
    return payload;
  } catch (error) {
    if (error instanceof AuthRuntimeChangedError) throw error;
    throw invalidResponse();
  }
}

async function createContentUploadSession(
  request: ContentUploadSessionCreate,
  options: ContentUploadRequestOptions = {},
): Promise<ContentUploadSession> {
  const isRuntimeCurrent = authService.captureRuntimeGuard();
  const result: unknown = await apiPost(
    `${CONTENT_UPLOADS_PATH}/sessions`,
    request,
    {
      cache: "no-store",
      mutationNotification: "none",
      signal: options.signal,
    },
  );
  assertRuntimeCurrent(isRuntimeCurrent);
  return requireContentUploadSession(result);
}

async function listContentUploadSessions(
  options: ContentUploadSessionListOptions = {},
): Promise<ContentUploadSessionList> {
  const requestedLimit = options.limit ?? 20;
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(
        MAX_ACTIVE_SESSION_PAGE_SIZE,
        Math.max(1, Math.trunc(requestedLimit)),
      )
    : 20;
  const query = new URLSearchParams({
    active: String(options.active ?? true),
    limit: String(limit),
  });
  const isRuntimeCurrent = authService.captureRuntimeGuard();
  const result: unknown = await apiGet(
    `${CONTENT_UPLOADS_PATH}/sessions?${query}`,
    { cache: "no-store", signal: options.signal },
  );
  assertRuntimeCurrent(isRuntimeCurrent);
  return requireContentUploadSessionList(result);
}

async function getContentUploadSession(
  sessionId: string,
  options: ContentUploadRequestOptions = {},
): Promise<ContentUploadSession> {
  const isRuntimeCurrent = authService.captureRuntimeGuard();
  const result: unknown = await apiGet(
    `${CONTENT_UPLOADS_PATH}/sessions/${encodeURIComponent(sessionId)}`,
    { cache: "no-store", signal: options.signal },
  );
  assertRuntimeCurrent(isRuntimeCurrent);
  return requireContentUploadSession(result);
}

async function appendContentUploadSessionChunk(
  request: ContentUploadChunkRequest,
): Promise<ContentUploadChunk> {
  const offset = Math.trunc(request.offset);
  if (!Number.isFinite(request.offset) || offset < 0) {
    throw new ApiError(400, "The upload offset was invalid.", undefined, {
      code: "content_upload.offset_mismatch",
      params: Object.freeze({ expected_offset: 0 }),
      retryable: true,
    });
  }
  const payload = await requireAuthenticatedJson(
    `${CONTENT_UPLOADS_PATH}/sessions/${encodeURIComponent(request.sessionId)}/files/${encodeURIComponent(request.fileId)}`,
    {
      method: "PATCH",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/offset+octet-stream",
        "Upload-Offset": String(offset),
      },
      body: request.body,
      mutationNotification: "none",
      signal: request.signal,
    },
    request.fetchImplementation,
  );
  return requireContentUploadChunk(payload);
}

async function completeContentUploadSession(
  sessionId: string,
  options: ContentUploadRequestOptions = {},
): Promise<ContentUploadSession> {
  const isRuntimeCurrent = authService.captureRuntimeGuard();
  const result: unknown = await apiPost(
    `${CONTENT_UPLOADS_PATH}/sessions/${encodeURIComponent(sessionId)}/complete`,
    undefined,
    {
      cache: "no-store",
      mutationNotification: "none",
      signal: options.signal,
    },
  );
  assertRuntimeCurrent(isRuntimeCurrent);
  return requireContentUploadSession(result);
}

async function cancelContentUploadSession(
  sessionId: string,
  options: ContentUploadRequestOptions = {},
): Promise<ContentUploadSession> {
  const payload = await requireAuthenticatedJson(
    `${CONTENT_UPLOADS_PATH}/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "DELETE",
      cache: "no-store",
      headers: { Accept: "application/json" },
      mutationNotification: "none",
      signal: options.signal,
    },
  );
  return requireContentUploadSession(payload);
}

export function isTerminalContentUploadSession(
  session: ContentUploadSession,
): boolean {
  return (
    TERMINAL_CONTENT_UPLOAD_SESSION_STATUSES.has(session.status) ||
    (session.status === "linked" &&
      Boolean(
        session.upload && isTerminalContentUploadStatus(session.upload.status),
      ))
  );
}

async function waitForTerminalContentUploadSession(
  sessionOrId: ContentUploadSession | string,
  options: ContentUploadSessionWaitOptions = {},
): Promise<ContentUploadSession> {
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
  const initial = typeof sessionOrId === "string" ? null : sessionOrId;
  const sessionId =
    typeof sessionOrId === "string" ? sessionOrId : sessionOrId.session_id;

  return runWithRequestDeadline(
    async (signal) => {
      let current =
        initial ?? (await getContentUploadSession(sessionId, { signal }));
      assertRuntimeCurrent(isRuntimeCurrent);
      options.onUpdate?.(current);
      assertRuntimeCurrent(isRuntimeCurrent);

      while (!isTerminalContentUploadSession(current)) {
        await waitForDelay(pollIntervalMs, signal);
        assertRuntimeCurrent(isRuntimeCurrent);
        current = await getContentUploadSession(sessionId, { signal });
        assertRuntimeCurrent(isRuntimeCurrent);
        options.onUpdate?.(current);
        assertRuntimeCurrent(isRuntimeCurrent);
      }

      if (
        options.mutationNotification !== "none" &&
        current.upload?.status === "ready"
      ) {
        publishApiMutation(
          mutationScope,
          "POST",
          `${CONTENT_UPLOADS_PATH}/sessions/${encodeURIComponent(sessionId)}/complete`,
        );
      }
      return current;
    },
    timeoutMs,
    options.signal,
  );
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
  waitForTerminal: waitForTerminalContentUpload,
  sessions: Object.freeze({
    create: createContentUploadSession,
    list: listContentUploadSessions,
    get: getContentUploadSession,
    appendChunk: appendContentUploadSessionChunk,
    complete: completeContentUploadSession,
    cancel: cancelContentUploadSession,
    waitForTerminal: waitForTerminalContentUploadSession,
  }),
});
