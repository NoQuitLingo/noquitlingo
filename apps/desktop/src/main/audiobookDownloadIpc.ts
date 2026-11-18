import { net, protocol, type IpcMain, type IpcMainInvokeEvent } from "electron";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, extname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import {
  AudiobookPublisherError,
  canRelayAudiobookPublisherError,
  fetchAudiobookPublisher,
} from "./audiobookPublisherTransport";

import {
  IPC_CHANNELS,
  type DesktopNetworkSettings,
  type DesktopAudiobookDownloadIdentity,
  type DesktopAudiobookDownloadProgressPayload,
  type DesktopAudiobookDownloadResult,
  type StoreDesktopAudiobookDownloadRequest,
} from "../shared/ipc";

export const AUDIOBOOK_DOWNLOAD_PROTOCOL_SCHEME = "lumoralingo-audiobook";
const AUDIOBOOK_DOWNLOAD_HOST = "download";
const INDEX_SCHEMA_VERSION = 1;
const MAX_AUDIO_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_ACTIVE_TRANSFERS = 2;
const HEX_64 = /^[a-f0-9]{64}$/;
const HASHED_ID = /^[a-f0-9]{48}$/;

interface DownloadEntry {
  byteSize: number;
  contentType: string;
  fileName: string;
  mediaRevision: string;
  sourceRevision: string;
  ownerHash: string;
  token: string;
}

interface DownloadIndex {
  schemaVersion: 1;
  entries: Record<string, DownloadEntry>;
}

interface ActiveTransfer {
  controller: AbortController;
  identityKey: string;
  ownerHash: string;
}

interface RegisterOptions {
  getNetworkSettings: () => DesktopNetworkSettings | undefined;
  assertTrustedIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
  getRootPath: () => string;
  isApprovedSourceUrl: (url: URL) => boolean;
  ipcMain: IpcMain;
  logDesktop: (message: string) => void;
}

interface ValidIdentity extends DesktopAudiobookDownloadIdentity {
  ownerHash: string;
  token: string;
}

let handlerRegistered = false;
let protocolHandlerRegistered = false;
let activeOwnerHash: string | null = null;
let ownerGeneration = 0;
const activeReads = new Map<Readable, string>();

function setActiveOwner(ownerHash: string | null): void {
  if (ownerHash === activeOwnerHash) return;
  activeOwnerHash = ownerHash;
  ownerGeneration += 1;
  abortTransfersExcept(ownerHash);
  for (const stream of activeReads.keys())
    stream.destroy(new Error("Audiobook owner retired"));
  activeReads.clear();
}
let indexPromise: Promise<DownloadIndex> | null = null;
let indexRoot: string | null = null;
let indexMutation: Promise<void> = Promise.resolve();
const activeTransfers = new Map<string, ActiveTransfer>();
const activeIdentityKeys = new Set<string>();

function hash48(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 48);
}

function cleanString(value: unknown, maximum: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim();
  if (!cleaned || cleaned.length > maximum || cleaned.includes("\0")) {
    return null;
  }
  return cleaned;
}

function sanitizeIdentity(value: unknown): ValidIdentity | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<DesktopAudiobookDownloadIdentity>;
  const ownerScope = cleanString(candidate.ownerScope, 2_048);
  const bookId = cleanString(candidate.bookId, 512);
  const trackId = cleanString(candidate.trackId, 512);
  const sourceRevision = cleanString(
    candidate.sourceRevision,
    64,
  )?.toLowerCase();
  if (!ownerScope || !bookId || !trackId || !sourceRevision) return null;
  if (!HEX_64.test(sourceRevision)) return null;
  const ownerHash = hash48(ownerScope);
  const token = hash48(`${bookId}\u0000${trackId}\u0000${sourceRevision}`);
  return { ownerScope, bookId, trackId, sourceRevision, ownerHash, token };
}

function sanitizeStoreRequest(
  value: unknown,
): (StoreDesktopAudiobookDownloadRequest & ValidIdentity) | null {
  const identity = sanitizeIdentity(value);
  if (!identity || !value || typeof value !== "object") return null;
  const candidate = value as Partial<StoreDesktopAudiobookDownloadRequest>;
  const transferId = cleanString(candidate.transferId, 128);
  const sourceUrl = cleanString(candidate.sourceUrl, 8_192);
  if (!transferId || !sourceUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(sourceUrl);
  } catch {
    return null;
  }
  const expectedPath = `/api/content/audiobook/books/${encodeURIComponent(identity.bookId)}/chapters/${encodeURIComponent(identity.trackId)}/download-source`;
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    !parsed.pathname.endsWith(expectedPath) ||
    parsed.searchParams.getAll("media_token").length !== 1 ||
    !parsed.searchParams.get("media_token") ||
    [...parsed.searchParams.keys()].some((key) => key !== "media_token")
  )
    return null;
  return { ...identity, transferId, sourceUrl };
}

function extensionForContentType(contentType: string): string {
  const normalized = contentType.split(";", 1)[0]?.trim().toLowerCase();
  switch (normalized) {
    case "audio/aac":
      return ".aac";
    case "audio/flac":
      return ".flac";
    case "audio/mp4":
    case "audio/x-m4a":
      return ".m4a";
    case "audio/ogg":
      return ".ogg";
    case "audio/opus":
      return ".opus";
    case "audio/wav":
    case "audio/x-wav":
      return ".wav";
    case "audio/webm":
      return ".webm";
    default:
      return ".mp3";
  }
}

function entryKey(ownerHash: string, token: string): string {
  return `${ownerHash}:${token}`;
}

function storageRef(ownerHash: string, token: string): string {
  return `${AUDIOBOOK_DOWNLOAD_PROTOCOL_SCHEME}://${AUDIOBOOK_DOWNLOAD_HOST}/${ownerHash}/${token}`;
}

function emptyIndex(): DownloadIndex {
  return { schemaVersion: INDEX_SCHEMA_VERSION, entries: {} };
}

async function assertOwnedDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error("audiobook_download_root_invalid");
  }
}

async function cleanupOrphanedFiles(
  root: string,
  entries: Record<string, DownloadEntry>,
): Promise<void> {
  const expected = new Set(
    Object.values(entries).map((entry) =>
      join(entry.ownerHash, entry.fileName).replaceAll("\\", "/"),
    ),
  );
  const rootEntries = await readdir(root, { withFileTypes: true }).catch(
    () => [],
  );
  for (const ownerEntry of rootEntries) {
    if (
      !HASHED_ID.test(ownerEntry.name) ||
      !ownerEntry.isDirectory() ||
      ownerEntry.isSymbolicLink()
    ) {
      continue;
    }
    const ownerDirectory = join(root, ownerEntry.name);
    const files = await readdir(ownerDirectory, { withFileTypes: true }).catch(
      () => [],
    );
    for (const file of files) {
      const relative = `${ownerEntry.name}/${file.name}`;
      const isPartial = file.name.endsWith(".partial");
      const isManagedFinal = HASHED_ID.test(file.name.slice(0, 48));
      if (
        (!isPartial && (!isManagedFinal || expected.has(relative))) ||
        file.isDirectory()
      ) {
        continue;
      }
      await rm(join(ownerDirectory, file.name), { force: true }).catch(
        () => undefined,
      );
    }
  }
}

async function loadIndex(root: string): Promise<DownloadIndex> {
  if (indexPromise && indexRoot === root) return indexPromise;
  indexRoot = root;
  indexPromise = (async () => {
    await assertOwnedDirectory(root);
    const path = join(root, "index-v1.json");
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink()) {
        await cleanupOrphanedFiles(root, {});
        return emptyIndex();
      }
      const parsed = JSON.parse(
        await readFile(path, "utf8"),
      ) as Partial<DownloadIndex>;
      if (parsed.schemaVersion !== INDEX_SCHEMA_VERSION || !parsed.entries) {
        await cleanupOrphanedFiles(root, {});
        return emptyIndex();
      }
      const entries: Record<string, DownloadEntry> = {};
      for (const [key, raw] of Object.entries(parsed.entries)) {
        if (
          raw &&
          HASHED_ID.test(raw.ownerHash) &&
          HASHED_ID.test(raw.token) &&
          HEX_64.test(raw.mediaRevision) &&
          HEX_64.test(raw.sourceRevision) &&
          Number.isSafeInteger(raw.byteSize) &&
          raw.byteSize > 0 &&
          raw.byteSize <= MAX_AUDIO_BYTES &&
          cleanString(raw.fileName, 128) === raw.fileName &&
          !raw.fileName.includes("/") &&
          !raw.fileName.includes("\\") &&
          cleanString(raw.contentType, 128) === raw.contentType &&
          key === entryKey(raw.ownerHash, raw.token)
        ) {
          entries[key] = raw;
        }
      }
      await cleanupOrphanedFiles(root, entries);
      return { schemaVersion: INDEX_SCHEMA_VERSION, entries };
    } catch {
      await cleanupOrphanedFiles(root, {});
      return emptyIndex();
    }
  })();
  return indexPromise;
}

async function persistIndex(
  root: string,
  index: DownloadIndex,
  assertCurrent?: () => void,
): Promise<void> {
  const path = join(root, "index-v1.json");
  const temporary = join(root, `.index-${randomUUID()}.tmp`);
  await writeFile(temporary, JSON.stringify(index), {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    assertCurrent?.();
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function mutateIndex(
  root: string,
  mutate: (index: DownloadIndex) => void | Promise<void>,
  assertCurrent?: () => void,
): Promise<void> {
  const operation = indexMutation.then(async () => {
    const previous = await loadIndex(root);
    const next = { ...previous, entries: { ...previous.entries } };
    await mutate(next);
    assertCurrent?.();
    try {
      await persistIndex(root, next, assertCurrent);
      assertCurrent?.();
    } catch (error) {
      // Keep both the cached and durable index at the previous publication if
      // retirement races the native rename or publication itself fails.
      await persistIndex(root, previous).catch(() => undefined);
      throw error;
    }
    indexPromise = Promise.resolve(next);
  });
  indexMutation = operation.catch(() => undefined);
  return operation;
}

function entryPath(root: string, entry: DownloadEntry): string {
  return join(root, entry.ownerHash, entry.fileName);
}

async function validEntryFile(
  root: string,
  entry: DownloadEntry,
): Promise<boolean> {
  try {
    const ownerDirectory = join(root, entry.ownerHash);
    const directoryInfo = await lstat(ownerDirectory);
    if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink())
      return false;
    const path = entryPath(root, entry);
    const info = await lstat(path);
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.size !== entry.byteSize
    ) {
      return false;
    }
    const [realRoot, realFile] = await Promise.all([
      realpath(root),
      realpath(path),
    ]);
    return realFile.startsWith(`${realRoot}${sep}`);
  } catch {
    return false;
  }
}

function abortTransfersExcept(ownerHash: string | null): void {
  for (const transfer of activeTransfers.values()) {
    if (!ownerHash || transfer.ownerHash !== ownerHash)
      transfer.controller.abort();
  }
}

function parseStorageUrl(
  rawUrl: string,
): { ownerHash: string; token: string } | null {
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (
      parsed.protocol !== `${AUDIOBOOK_DOWNLOAD_PROTOCOL_SCHEME}:` ||
      parsed.hostname !== AUDIOBOOK_DOWNLOAD_HOST ||
      segments.length !== 2 ||
      !HASHED_ID.test(segments[0]) ||
      !HASHED_ID.test(segments[1])
    ) {
      return null;
    }
    return { ownerHash: segments[0], token: segments[1] };
  } catch {
    return null;
  }
}

function parseRangeHeader(
  value: string | null,
  size: number,
): { start: number; end: number } | null | "invalid" {
  if (!value) return null;
  const match = value.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match || (!match[1] && !match[2])) return "invalid";
  if (!match[1]) {
    const suffix = Number.parseInt(match[2], 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number.parseInt(match[1], 10);
  const end = match[2] ? Number.parseInt(match[2], 10) : size - 1;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end < start ||
    start >= size
  ) {
    return "invalid";
  }
  return { start, end: Math.min(end, size - 1) };
}

function fileResponse(
  path: string,
  entry: DownloadEntry,
  request: Request,
): Response {
  const range = parseRangeHeader(request.headers.get("Range"), entry.byteSize);
  if (range === "invalid") {
    return new Response(null, {
      status: 416,
      headers: {
        "Accept-Ranges": "bytes",
        "Access-Control-Allow-Origin": "*",
        "Content-Range": `bytes */${entry.byteSize}`,
      },
    });
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? entry.byteSize - 1;
  const partial = Boolean(range);
  const headers: Record<string, string> = {
    "Accept-Ranges": "bytes",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
    "Content-Length": String(end - start + 1),
    "Content-Type": entry.contentType,
  };
  if (partial)
    headers["Content-Range"] = `bytes ${start}-${end}/${entry.byteSize}`;
  if (request.method.toUpperCase() === "HEAD") {
    return new Response(null, { status: partial ? 206 : 200, headers });
  }
  const stream = createReadStream(path, { start, end });
  activeReads.set(stream, entryKey(entry.ownerHash, entry.token));
  const cancel = () => stream.destroy(new Error("Audiobook request cancelled"));
  request.signal.addEventListener("abort", cancel, { once: true });
  stream.once("close", () => {
    activeReads.delete(stream);
    request.signal.removeEventListener("abort", cancel);
  });
  const body = Readable.toWeb(stream) as unknown as BodyInit;
  if (request.signal.aborted) cancel();
  return new Response(body, { status: partial ? 206 : 200, headers });
}

export function registerAudiobookDownloadProtocolHandler(options: {
  getRootPath: () => string;
  logDesktop: (message: string) => void;
}): void {
  if (protocolHandlerRegistered) return;
  protocolHandlerRegistered = true;
  protocol.handle(AUDIOBOOK_DOWNLOAD_PROTOCOL_SCHEME, async (request) => {
    const identity = parseStorageUrl(request.url);
    if (!identity || identity.ownerHash !== activeOwnerHash) {
      return new Response(null, { status: 404 });
    }
    const generation = ownerGeneration;
    const root = options.getRootPath();
    const index = await loadIndex(root);
    const entry = index.entries[entryKey(identity.ownerHash, identity.token)];
    if (
      !entry ||
      !(await validEntryFile(root, entry)) ||
      generation !== ownerGeneration ||
      identity.ownerHash !== activeOwnerHash ||
      request.signal.aborted
    ) {
      return new Response(null, { status: 404 });
    }
    try {
      return fileResponse(entryPath(root, entry), entry, request);
    } catch (error) {
      options.logDesktop(
        `Failed to stream retained audiobook: ${error instanceof Error ? error.message : String(error)}`,
      );
      return new Response(null, { status: 404 });
    }
  });
}

function failure(
  errorCode: NonNullable<DesktopAudiobookDownloadResult["errorCode"]>,
): DesktopAudiobookDownloadResult {
  return { ok: false, errorCode };
}

class DownloadFailure extends Error {
  constructor(
    readonly code: NonNullable<DesktopAudiobookDownloadResult["errorCode"]>,
  ) {
    super(code);
  }
}

async function approvedSource(
  request: StoreDesktopAudiobookDownloadRequest,
  signal: AbortSignal,
) {
  const response = await net.fetch(request.sourceUrl, {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    throw new DownloadFailure("network_failed");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 64 * 1024) throw new DownloadFailure("invalid_request");
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new DownloadFailure("invalid_request");
  }
  if (
    !data ||
    data.book_id !== request.bookId ||
    data.track_id !== request.trackId ||
    data.source_revision !== request.sourceRevision ||
    typeof data.audio_url !== "string"
  )
    throw new DownloadFailure("invalid_request");
  let relayUrl: string | null = null;
  if (data.relay_url != null) {
    if (typeof data.relay_url !== "string")
      throw new DownloadFailure("invalid_request");
    const approval = new URL(request.sourceUrl);
    const relay = new URL(data.relay_url, approval);
    if (
      relay.origin !== approval.origin ||
      relay.username ||
      relay.password ||
      relay.hash ||
      relay.pathname !==
        approval.pathname.replace(/\/download-source$/, "/audio") ||
      relay.searchParams.get("media_token") !==
        approval.searchParams.get("media_token") ||
      relay.searchParams.getAll("media_token").length !== 1 ||
      [...relay.searchParams.keys()].some(
        (key) => !["media_token", "download"].includes(key),
      )
    )
      throw new DownloadFailure("invalid_request");
    relayUrl = relay.href;
  }
  return { publisherUrl: data.audio_url, relayUrl };
}

async function copyAudioToStaging(
  response: Response,
  path: string,
  assertCurrent: () => void,
  progress: (received: number, total: number | null) => void,
): Promise<{ byteSize: number; sha256: string; contentType: string }> {
  let file: Awaited<ReturnType<typeof open>> | undefined;
  const reader = response.body?.getReader();
  try {
    assertCurrent();
    if (response.status !== 200 || !reader)
      throw new AudiobookPublisherError("network", response.status);
    const rawLength = response.headers.get("content-length");
    const length = rawLength === null ? null : Number(rawLength);
    const encoding = response.headers.get("content-encoding");
    const contentType = (response.headers.get("content-type") || "audio/mpeg")
      .split(";", 1)[0]
      .trim();
    if (
      (rawLength !== null &&
        (!/^\d+$/.test(rawLength) ||
          !Number.isSafeInteger(length) ||
          length! <= 0 ||
          length! > MAX_AUDIO_BYTES)) ||
      (encoding && encoding.toLowerCase() !== "identity") ||
      !/^(audio\/|application\/(octet-stream|ogg)\b)/i.test(contentType)
    )
      throw new DownloadFailure("verification_failed");
    file = await open(path, "wx", 0o600);
    const digest = createHash("sha256");
    let received = 0;
    while (true) {
      let next;
      try {
        next = await reader.read();
      } catch {
        assertCurrent();
        throw new AudiobookPublisherError("network");
      }
      assertCurrent();
      if (next.done) break;
      received += next.value.byteLength;
      if (received > MAX_AUDIO_BYTES || (length !== null && received > length))
        throw new DownloadFailure("verification_failed");
      let offset = 0;
      while (offset < next.value.byteLength) {
        const written = await file.write(
          next.value,
          offset,
          next.value.byteLength - offset,
        );
        assertCurrent();
        if (written.bytesWritten <= 0)
          throw new DownloadFailure("write_failed");
        offset += written.bytesWritten;
      }
      digest.update(next.value);
      progress(received, length);
    }
    if (
      received <= 0 ||
      (length !== null && received !== length) ||
      (await file.stat()).size !== received
    )
      throw new DownloadFailure("verification_failed");
    await file.sync();
    assertCurrent();
    return { byteSize: received, sha256: digest.digest("hex"), contentType };
  } finally {
    await reader?.cancel().catch(() => undefined);
    await file?.close().catch(() => undefined);
  }
}

export function registerAudiobookDownloadIpcHandlers({
  getNetworkSettings,
  assertTrustedIpcSender,
  getRootPath,
  isApprovedSourceUrl,
  ipcMain,
  logDesktop,
}: RegisterOptions): void {
  if (handlerRegistered) return;
  handlerRegistered = true;

  ipcMain.handle(IPC_CHANNELS.audiobookDownloadAdmitOwner, (event, raw) => {
    assertTrustedIpcSender(event, IPC_CHANNELS.audiobookDownloadAdmitOwner);
    const identity = sanitizeIdentity({
      ...(raw && typeof raw === "object" ? raw : {}),
      bookId: "admission",
      trackId: "admission",
      sourceRevision: "0".repeat(64),
    });
    if (!identity) return false;
    setActiveOwner(identity.ownerHash);
    return true;
  });

  ipcMain.handle(IPC_CHANNELS.audiobookDownloadRevokeOwner, (event, raw) => {
    assertTrustedIpcSender(event, IPC_CHANNELS.audiobookDownloadRevokeOwner);
    const ownerScope = cleanString(
      raw && typeof raw === "object"
        ? (raw as { ownerScope?: unknown }).ownerScope
        : null,
      2_048,
    );
    if (!ownerScope) return false;
    const ownerHash = hash48(ownerScope);
    if (activeOwnerHash === ownerHash) {
      setActiveOwner(null);
    }
    return true;
  });

  ipcMain.handle(
    IPC_CHANNELS.audiobookDownloadPurgeOwner,
    async (event, raw) => {
      assertTrustedIpcSender(event, IPC_CHANNELS.audiobookDownloadPurgeOwner);
      const scope = cleanString(
        raw && typeof raw === "object"
          ? (raw as { ownerScope?: unknown }).ownerScope
          : null,
        2048,
      );
      if (!scope) return false;
      const ownerHash = hash48(scope);
      if (activeOwnerHash === ownerHash) setActiveOwner(null);
      for (const transfer of activeTransfers.values())
        if (transfer.ownerHash === ownerHash) transfer.controller.abort();
      const root = getRootPath();
      try {
        await mutateIndex(root, async (index) => {
          for (const [key, entry] of Object.entries(index.entries)) {
            if (entry.ownerHash !== ownerHash) continue;
            for (const [stream, streamKey] of activeReads)
              if (streamKey === key)
                stream.destroy(new Error("Account erased"));
            if (await validEntryFile(root, entry))
              await rm(entryPath(root, entry), { force: true });
            delete index.entries[key];
          }
          const directory = join(root, ownerHash);
          const info = await lstat(directory).catch(() => null);
          if (info?.isSymbolicLink())
            throw new Error("Invalid download directory");
          if (info) await rm(directory, { recursive: true, force: true });
        });
        return true;
      } catch {
        return false;
      }
    },
  );

  ipcMain.handle(IPC_CHANNELS.audiobookDownloadCancel, (event, raw) => {
    assertTrustedIpcSender(event, IPC_CHANNELS.audiobookDownloadCancel);
    const transferId = cleanString(
      raw && typeof raw === "object"
        ? (raw as { transferId?: unknown }).transferId
        : null,
      128,
    );
    if (!transferId) return false;
    const transfer = activeTransfers.get(transferId);
    if (!transfer) return false;
    transfer.controller.abort();
    return true;
  });

  ipcMain.handle(IPC_CHANNELS.audiobookDownloadExists, async (event, raw) => {
    assertTrustedIpcSender(event, IPC_CHANNELS.audiobookDownloadExists);
    const identity = sanitizeIdentity(raw);
    if (!identity || identity.ownerHash !== activeOwnerHash) return false;
    const generation = ownerGeneration;
    const root = getRootPath();
    const index = await loadIndex(root);
    const entry = index.entries[entryKey(identity.ownerHash, identity.token)];
    return Boolean(
      entry &&
      (await validEntryFile(root, entry)) &&
      generation === ownerGeneration &&
      identity.ownerHash === activeOwnerHash,
    );
  });

  ipcMain.handle(IPC_CHANNELS.audiobookDownloadRemove, async (event, raw) => {
    assertTrustedIpcSender(event, IPC_CHANNELS.audiobookDownloadRemove);
    const identity = sanitizeIdentity(raw);
    if (!identity || identity.ownerHash !== activeOwnerHash) return false;
    const generation = ownerGeneration;
    const assertCurrent = () => {
      if (
        generation !== ownerGeneration ||
        identity.ownerHash !== activeOwnerHash
      )
        throw new DownloadFailure("account_changed");
    };
    const root = getRootPath();
    let removed = false;
    try {
      await mutateIndex(
        root,
        async (index) => {
          assertCurrent();
          const key = entryKey(identity.ownerHash, identity.token);
          const entry = index.entries[key];
          if (!entry) return;
          const valid = await validEntryFile(root, entry);
          assertCurrent();
          for (const [stream, streamKey] of activeReads) {
            if (streamKey === key)
              stream.destroy(new Error("Audiobook download removed"));
          }
          if (valid) await rm(entryPath(root, entry), { force: true });
          assertCurrent();
          delete index.entries[key];
          removed = true;
        },
        assertCurrent,
      );
      return removed;
    } catch {
      return false;
    }
  });

  ipcMain.handle(IPC_CHANNELS.audiobookDownloadStore, async (event, raw) => {
    assertTrustedIpcSender(event, IPC_CHANNELS.audiobookDownloadStore);
    const request = sanitizeStoreRequest(raw);
    if (!request) return failure("invalid_request");
    if (!isApprovedSourceUrl(new URL(request.sourceUrl))) {
      return failure("invalid_request");
    }
    if (request.ownerHash !== activeOwnerHash)
      return failure("account_changed");
    if (
      activeTransfers.size >= MAX_ACTIVE_TRANSFERS ||
      activeTransfers.has(request.transferId)
    ) {
      return failure("write_failed");
    }
    const generation = ownerGeneration;
    const isCurrent = () =>
      generation === ownerGeneration && request.ownerHash === activeOwnerHash;
    const identityKey = entryKey(request.ownerHash, request.token);
    if (activeIdentityKeys.has(identityKey)) return failure("write_failed");

    const controller = new AbortController();
    activeTransfers.set(request.transferId, {
      controller,
      identityKey,
      ownerHash: request.ownerHash,
    });
    activeIdentityKeys.add(identityKey);
    let relayAttempted = false;
    let deadlineExpired = false;
    const deadline = setTimeout(
      () => {
        deadlineExpired = true;
        controller.abort();
      },
      2 * 60 * 60 * 1000,
    );
    const assertCurrent = () => {
      if (!isCurrent()) throw new DownloadFailure("account_changed");
      if (controller.signal.aborted)
        throw new DownloadFailure(
          deadlineExpired ? "network_failed" : "cancelled",
        );
    };
    try {
      const root = getRootPath();
      await assertOwnedDirectory(root);
      const index = await loadIndex(root);
      const existing = index.entries[identityKey];
      if (!isCurrent()) return failure("account_changed");
      if (controller.signal.aborted) return failure("cancelled");
      if (
        existing?.sourceRevision === request.sourceRevision &&
        (await validEntryFile(root, existing))
      ) {
        assertCurrent();
        return {
          ok: true,
          storageRef: storageRef(request.ownerHash, request.token),
          byteSize: existing.byteSize,
          sha256: existing.mediaRevision,
          contentType: existing.contentType,
        } satisfies DesktopAudiobookDownloadResult;
      }

      const ownerDirectory = join(root, request.ownerHash);
      await assertOwnedDirectory(ownerDirectory);
      if (!isCurrent()) return failure("account_changed");
      const temporaryPath = join(
        ownerDirectory,
        `.${request.token}-${randomUUID()}.partial`,
      );
      let finalPath: string | null = null;
      let published = false;
      try {
        const source = await approvedSource(request, controller.signal);
        assertCurrent();
        const reportProgress = (received: number, total: number | null) => {
          assertCurrent();
          const progress: DesktopAudiobookDownloadProgressPayload = {
            transferId: request.transferId,
            received,
            total,
          };
          if (!event.sender.isDestroyed())
            event.sender.send(IPC_CHANNELS.audiobookDownloadProgress, progress);
        };
        let observed;
        try {
          observed = await copyAudioToStaging(
            await fetchAudiobookPublisher(
              source.publisherUrl,
              controller.signal,
              getNetworkSettings(),
            ),
            temporaryPath,
            assertCurrent,
            reportProgress,
          );
        } catch (error) {
          assertCurrent();
          await rm(temporaryPath, { force: true });
          assertCurrent();
          if (!source.relayUrl || !canRelayAudiobookPublisherError(error))
            throw error;
          // Exactly one relay attempt, authorized by the backend capability.
          // Filesystem, verification, cancellation and owner errors never enter it.
          relayAttempted = true;
          const response = await net.fetch(source.relayUrl, {
            headers: { "Accept-Encoding": "identity" },
            cache: "no-store",
            credentials: "omit",
            redirect: "error",
            signal: controller.signal,
          });
          observed = await copyAudioToStaging(
            response,
            temporaryPath,
            assertCurrent,
            reportProgress,
          );
        }
        assertCurrent();
        const fileName = `${request.token}-${randomUUID()}${extensionForContentType(observed.contentType)}`;
        finalPath = join(ownerDirectory, fileName);
        if (await lstat(finalPath).catch(() => null))
          throw new DownloadFailure("write_failed");
        assertCurrent();
        await rename(temporaryPath, finalPath);
        assertCurrent();
        const entry: DownloadEntry = {
          byteSize: observed.byteSize,
          contentType: observed.contentType,
          fileName,
          mediaRevision: observed.sha256,
          sourceRevision: request.sourceRevision,
          ownerHash: request.ownerHash,
          token: request.token,
        };
        await mutateIndex(
          root,
          (current) => {
            assertCurrent();
            current.entries[identityKey] = entry;
          },
          assertCurrent,
        );
        published = true;
        if (existing && existing.fileName !== fileName)
          await rm(entryPath(root, existing), { force: true }).catch(
            () => undefined,
          );
        assertCurrent();
        return {
          ok: true,
          storageRef: storageRef(request.ownerHash, request.token),
          byteSize: observed.byteSize,
          sha256: observed.sha256,
          contentType: observed.contentType,
        } satisfies DesktopAudiobookDownloadResult;
      } finally {
        await rm(temporaryPath, { force: true }).catch(() => undefined);
        if (finalPath && !published)
          await rm(finalPath, { force: true }).catch(() => undefined);
      }
    } catch (error) {
      if (!isCurrent()) return failure("account_changed");
      if (controller.signal.aborted)
        return failure(deadlineExpired ? "network_failed" : "cancelled");
      if (error instanceof DownloadFailure) return failure(error.code);
      if (error instanceof AudiobookPublisherError) {
        if (error.kind === "unsafe_url") return failure("invalid_request");
        if (!relayAttempted && (error.status === 404 || error.status === 410))
          return failure("source_unavailable");
        return failure("network_failed");
      }
      logDesktop("Audiobook download failed before safe publication");
      return failure("write_failed");
    } finally {
      clearTimeout(deadline);
      activeTransfers.delete(request.transferId);
      activeIdentityKeys.delete(identityKey);
    }
  });
}

export function resetAudiobookDownloadRuntimeForTests(): void {
  setActiveOwner(null);
  indexPromise = null;
  indexRoot = null;
  indexMutation = Promise.resolve();
  activeTransfers.clear();
  activeIdentityKeys.clear();
  handlerRegistered = false;
  protocolHandlerRegistered = false;
}
