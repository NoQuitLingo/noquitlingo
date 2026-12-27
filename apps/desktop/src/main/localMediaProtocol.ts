import { protocol } from "electron";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat as statAsync } from "node:fs/promises";
import { basename } from "node:path";
import { Readable } from "node:stream";
import { CACHED_COVER_PROTOCOL_SCHEME } from "./mediaCacheProtocol";
import { AUDIOBOOK_DOWNLOAD_PROTOCOL_SCHEME } from "./audiobookDownloadIpc";

export const LOCAL_MEDIA_PROTOCOL_SCHEME = "noquitlingo-media";

const LOCAL_MEDIA_HOST = "local-audio";
const MAX_MEDIA_TOKENS = 128;
const AUDIO_FILE_EXTENSIONS = new Set([
  "aac",
  "flac",
  "m4a",
  "mp3",
  "mp4",
  "mpeg",
  "oga",
  "ogg",
  "opus",
  "wav",
  "webm",
]);

type LocalMediaRecord = {
  filePath: string;
  createdAt: number;
};

type RegisterLocalMediaProtocolHandlerOptions = {
  isDesktopPathAllowed: (targetPath: string) => boolean;
  logDesktop: (message: string) => void;
};

const localMediaRecords = new Map<string, LocalMediaRecord>();
let schemeRegistered = false;
let handlerRegistered = false;

function getAudioExtension(filePath: string): string {
  const fileName = basename(filePath).toLowerCase();
  const dotIndex = fileName.lastIndexOf(".");
  return dotIndex >= 0 ? fileName.slice(dotIndex + 1) : "";
}

function isSupportedAudioPath(filePath: string): boolean {
  return AUDIO_FILE_EXTENSIONS.has(getAudioExtension(filePath));
}

function inferAudioMimeType(filePath: string): string {
  switch (getAudioExtension(filePath)) {
    case "mp3":
    case "mpeg":
      return "audio/mpeg";
    case "m4a":
    case "mp4":
      return "audio/mp4";
    case "wav":
      return "audio/wav";
    case "ogg":
    case "oga":
    case "opus":
      return "audio/ogg";
    case "aac":
      return "audio/aac";
    case "flac":
      return "audio/flac";
    case "webm":
      return "audio/webm";
    default:
      return "application/octet-stream";
  }
}

function pruneLocalMediaRecords(): void {
  if (localMediaRecords.size < MAX_MEDIA_TOKENS) {
    return;
  }

  const entries = Array.from(localMediaRecords.entries()).sort(
    (left, right) => left[1].createdAt - right[1].createdAt,
  );
  for (const [token] of entries.slice(
    0,
    entries.length - MAX_MEDIA_TOKENS + 1,
  )) {
    localMediaRecords.delete(token);
  }
}

function encodeUrlPathSegment(value: string): string {
  return encodeURIComponent(value).replace(/%2F/gi, "%252F");
}

function createRangeNotSatisfiableResponse(fileSize: number): Response {
  return new Response(null, {
    status: 416,
    headers: {
      "Accept-Ranges": "bytes",
      "Access-Control-Allow-Origin": "*",
      "Content-Range": `bytes */${fileSize}`,
    },
  });
}

function parseRangeHeader(
  rangeHeader: string | null,
  fileSize: number,
): { start: number; end: number } | null | "invalid" {
  if (!rangeHeader) {
    return null;
  }

  const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match) {
    return "invalid";
  }

  const rawStart = match[1] ?? "";
  const rawEnd = match[2] ?? "";
  if (!rawStart && !rawEnd) {
    return "invalid";
  }

  if (!rawStart) {
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return "invalid";
    }
    const start = Math.max(0, fileSize - suffixLength);
    return { start, end: fileSize - 1 };
  }

  const start = Number.parseInt(rawStart, 10);
  const end = rawEnd ? Number.parseInt(rawEnd, 10) : fileSize - 1;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end < start ||
    start >= fileSize
  ) {
    return "invalid";
  }

  return { start, end: Math.min(end, fileSize - 1) };
}

function streamFileResponse({
  filePath,
  fileSize,
  method,
  rangeHeader,
}: {
  filePath: string;
  fileSize: number;
  method: string;
  rangeHeader: string | null;
}): Response {
  const mimeType = inferAudioMimeType(filePath);
  const range = parseRangeHeader(rangeHeader, fileSize);
  if (range === "invalid") {
    return createRangeNotSatisfiableResponse(fileSize);
  }

  const start = range?.start ?? 0;
  const end = range?.end ?? Math.max(0, fileSize - 1);
  const isPartial = Boolean(range);
  const contentLength = fileSize === 0 ? 0 : end - start + 1;
  const headers: Record<string, string> = {
    "Accept-Ranges": "bytes",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
    "Content-Length": String(contentLength),
    "Content-Type": mimeType,
  };
  if (isPartial) {
    headers["Content-Range"] = `bytes ${start}-${end}/${fileSize}`;
  }

  if (method.toUpperCase() === "HEAD" || fileSize === 0) {
    return new Response(null, {
      status: isPartial ? 206 : 200,
      headers,
    });
  }

  const nodeStream = createReadStream(filePath, { start, end });
  const body = Readable.toWeb(nodeStream) as unknown as BodyInit;
  return new Response(body, {
    status: isPartial ? 206 : 200,
    headers,
  });
}

function getTokenFromUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol !== `${LOCAL_MEDIA_PROTOCOL_SCHEME}:` ||
      parsed.hostname !== LOCAL_MEDIA_HOST
    ) {
      return null;
    }

    return decodeURIComponent(
      parsed.pathname.split("/").filter(Boolean)[0] || "",
    );
  } catch {
    return null;
  }
}

export function registerLocalMediaProtocolScheme(
  additionalSchemes: Electron.CustomScheme[] = [],
): void {
  if (schemeRegistered) {
    return;
  }
  schemeRegistered = true;
  protocol.registerSchemesAsPrivileged([
    ...additionalSchemes,
    {
      scheme: CACHED_COVER_PROTOCOL_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        corsEnabled: true,
        supportFetchAPI: true,
      },
    },
    {
      scheme: LOCAL_MEDIA_PROTOCOL_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        corsEnabled: true,
        stream: true,
        supportFetchAPI: true,
      },
    },
    {
      scheme: AUDIOBOOK_DOWNLOAD_PROTOCOL_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        corsEnabled: true,
        stream: true,
        supportFetchAPI: true,
      },
    },
  ]);
}

export function registerLocalMediaProtocolHandler({
  isDesktopPathAllowed,
  logDesktop,
}: RegisterLocalMediaProtocolHandlerOptions): void {
  if (handlerRegistered) {
    return;
  }
  handlerRegistered = true;
  protocol.handle(LOCAL_MEDIA_PROTOCOL_SCHEME, async (request) => {
    const token = getTokenFromUrl(request.url);
    const record = token ? localMediaRecords.get(token) : null;
    if (!record) {
      return new Response(null, { status: 404 });
    }

    if (
      !isDesktopPathAllowed(record.filePath) ||
      !isSupportedAudioPath(record.filePath)
    ) {
      localMediaRecords.delete(token as string);
      return new Response(null, { status: 404 });
    }

    try {
      const stats = await statAsync(record.filePath);
      if (!stats.isFile()) {
        localMediaRecords.delete(token as string);
        return new Response(null, { status: 404 });
      }

      return streamFileResponse({
        filePath: record.filePath,
        fileSize: stats.size,
        method: request.method,
        rangeHeader: request.headers.get("Range"),
      });
    } catch (error) {
      logDesktop(
        `Failed to stream local media file: ${error instanceof Error ? error.message : String(error)}`,
      );
      return new Response(null, { status: 404 });
    }
  });
}

export async function createDesktopLocalMediaUrl(
  filePath: string,
  isDesktopPathAllowed: (targetPath: string) => boolean,
): Promise<string | null> {
  const normalizedPath = filePath.trim();
  if (
    !normalizedPath ||
    !isDesktopPathAllowed(normalizedPath) ||
    !isSupportedAudioPath(normalizedPath)
  ) {
    return null;
  }

  const stats = await statAsync(normalizedPath).catch(() => null);
  if (!stats?.isFile()) {
    return null;
  }

  pruneLocalMediaRecords();
  const token = randomUUID();
  localMediaRecords.set(token, {
    filePath: normalizedPath,
    createdAt: Date.now(),
  });

  const fileName = encodeUrlPathSegment(basename(normalizedPath));
  return `${LOCAL_MEDIA_PROTOCOL_SCHEME}://${LOCAL_MEDIA_HOST}/${encodeURIComponent(token)}/${fileName}`;
}
