import { authService, AuthRuntimeChangedError } from "@noquitlingo/api";
import {
  getDesktopSystemPath,
  deleteDesktopPath,
  isDesktopRuntime,
  listDesktopDirectory,
  statDesktopPath,
} from "./desktopBridge";
import {
  getDesktopAppDataFilePath,
  readDesktopJsonFile,
  writeDesktopJsonFile,
} from "./desktopFileSystem";
const STORAGE_KEY_BASE = "desktop_exported_audio_map_v2";
const DESKTOP_AUDIO_MAP_FILE_BASE = "desktop_exported_audio_map_v2";

export type DesktopAudioRepair = {
  sourcePath: string;
  repairedPath: string;
  sourceDurationSeconds: number;
  repairedDurationSeconds: number;
  reason:
    "decode_error" | "duration_mismatch" | "decode_error_and_duration_mismatch";
  sourceSizeBytes: number;
  repairedSizeBytes: number;
};

export type DesktopPodcastSubtitleAlignment = {
  transcriptRevision: string;
  offsetSeconds: number;
};

export type DesktopAudioRecord = {
  path: string;
  size: number;
  mtimeMs: number;
  updatedAt: string;
  sourceTitle?: string;
  /** Linked files are not owned by the app and must be retained on removal. */
  ownsFile?: boolean;
  repair?: DesktopAudioRepair;
  subtitleAlignment?: DesktopPodcastSubtitleAlignment;
};

function sameAudioCopy(
  current: DesktopAudioRecord,
  target: DesktopAudioRecord,
) {
  return (
    current.path === target.path &&
    current.size === target.size &&
    current.mtimeMs === target.mtimeMs &&
    current.updatedAt === target.updatedAt
  );
}

type DesktopAudioMap = Record<string, DesktopAudioRecord>;
type DesktopAudioIndex = {
  version: 2;
  scope: string;
  records: DesktopAudioMap;
};

type UserSettingsSnapshot = {
  desktopContentDownloadDir?: string;
};

const cachedDesktopMapFilePathByScope = new Map<string, string | null>();
const pendingIndexWrites = new Map<string, Promise<void>>();
function captureIndexRuntime() {
  const isCurrent = authService.captureRuntimeGuard();
  const scope = authService.getSessionScope();
  return () => {
    if (!scope || !isCurrent()) throw new AuthRuntimeChangedError();
  };
}

function getIndexScope(): string {
  const scope = authService.getSessionScope();
  if (!scope) throw new AuthRuntimeChangedError();
  return scope;
}

function getIndexStorageKey(scope = getIndexScope()): string {
  return `${STORAGE_KEY_BASE}::${encodeURIComponent(scope)}`;
}

export async function getDesktopAudioScopeDigest(): Promise<string> {
  const assertCurrent = captureIndexRuntime();
  const scope = getIndexScope();
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(scope),
  );
  assertCurrent();
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
const PODCAST_AUDIO_FILE_EXTENSIONS = new Set([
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

async function getDesktopMapFilePath(scope: string): Promise<string | null> {
  if (cachedDesktopMapFilePathByScope.has(scope)) {
    return cachedDesktopMapFilePathByScope.get(scope) ?? null;
  }
  const scopeHash = await getDesktopAudioScopeDigest();
  const filePath = await getDesktopAppDataFilePath(
    `${DESKTOP_AUDIO_MAP_FILE_BASE}_${scopeHash}.json`,
    "noquitlingo",
  );
  if (filePath) cachedDesktopMapFilePathByScope.set(scope, filePath);
  return filePath;
}

function normalizeRepair(value: unknown): DesktopAudioRepair | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const raw = value as Record<string, unknown>;
  const sourcePath =
    typeof raw.sourcePath === "string" ? raw.sourcePath.trim() : "";
  const repairedPath =
    typeof raw.repairedPath === "string" ? raw.repairedPath.trim() : "";
  const sourceDurationSeconds = Number(raw.sourceDurationSeconds);
  const repairedDurationSeconds = Number(raw.repairedDurationSeconds);
  const sourceSizeBytes = Number(raw.sourceSizeBytes);
  const repairedSizeBytes = Number(raw.repairedSizeBytes);
  const reason = raw.reason;
  const validReason =
    reason === "decode_error" ||
    reason === "duration_mismatch" ||
    reason === "decode_error_and_duration_mismatch";

  if (
    !sourcePath ||
    !repairedPath ||
    !Number.isFinite(sourceDurationSeconds) ||
    sourceDurationSeconds <= 0 ||
    !Number.isFinite(repairedDurationSeconds) ||
    repairedDurationSeconds <= 0 ||
    !Number.isFinite(sourceSizeBytes) ||
    sourceSizeBytes < 0 ||
    !Number.isFinite(repairedSizeBytes) ||
    repairedSizeBytes <= 0 ||
    !validReason
  ) {
    return undefined;
  }

  return {
    sourcePath,
    repairedPath,
    sourceDurationSeconds,
    repairedDurationSeconds,
    reason,
    sourceSizeBytes: Math.floor(sourceSizeBytes),
    repairedSizeBytes: Math.floor(repairedSizeBytes),
  };
}

function normalizeSubtitleAlignment(
  value: unknown,
): DesktopPodcastSubtitleAlignment | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { transcriptRevision, offsetSeconds } =
    value as Partial<DesktopPodcastSubtitleAlignment>;
  if (
    !transcriptRevision ||
    typeof transcriptRevision !== "string" ||
    transcriptRevision === "missing" ||
    typeof offsetSeconds !== "number" ||
    !Number.isFinite(offsetSeconds)
  )
    return undefined;
  return { transcriptRevision, offsetSeconds };
}

function normalizeRecord(value: unknown): DesktopAudioRecord | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const raw = value as Record<string, unknown>;
  const path = typeof raw.path === "string" ? raw.path.trim() : "";
  if (!path) {
    return null;
  }

  return {
    path,
    size:
      typeof raw.size === "number" && Number.isFinite(raw.size)
        ? Math.max(0, Math.floor(raw.size))
        : 0,
    mtimeMs:
      typeof raw.mtimeMs === "number" && Number.isFinite(raw.mtimeMs)
        ? Math.max(0, Math.floor(raw.mtimeMs))
        : 0,
    updatedAt:
      typeof raw.updatedAt === "string" && raw.updatedAt.trim()
        ? raw.updatedAt
        : new Date().toISOString(),
    sourceTitle:
      typeof raw.sourceTitle === "string" && raw.sourceTitle.trim()
        ? raw.sourceTitle.trim()
        : undefined,
    ownsFile: raw.ownsFile === true,
    repair: normalizeRepair(raw.repair),
    subtitleAlignment: normalizeSubtitleAlignment(raw.subtitleAlignment),
  };
}

function normalizeMap(input: unknown): DesktopAudioMap {
  if (!input || typeof input !== "object") {
    return {};
  }

  const raw = input as Record<string, unknown>;
  const normalized: DesktopAudioMap = {};
  for (const [episodeId, value] of Object.entries(raw)) {
    if (
      !/^[1-9]\d*$/.test(episodeId) ||
      !Number.isSafeInteger(Number(episodeId))
    )
      continue;
    const record = normalizeRecord(value);
    if (!record) {
      continue;
    }
    normalized[episodeId] = record;
  }
  return normalized;
}

function readStoredMap(): DesktopAudioMap | null {
  try {
    const scope = getIndexScope();
    const storageKey = getIndexStorageKey(scope);
    const raw = localStorage.getItem(storageKey);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as unknown;
    return readScopedIndex(parsed, scope);
  } catch {
    return null;
  }
}

function readMap(): DesktopAudioMap {
  return readStoredMap() ?? {};
}

function writeMap(map: DesktopAudioMap): void {
  const scope = getIndexScope();
  localStorage.setItem(
    getIndexStorageKey(scope),
    JSON.stringify({
      version: 2,
      scope,
      records: map,
    } satisfies DesktopAudioIndex),
  );
}

function readScopedIndex(
  value: unknown,
  scope: string,
): DesktopAudioMap | null {
  if (!value || typeof value !== "object") return null;
  const index = value as Partial<DesktopAudioIndex>;
  return index.version === 2 && index.scope === scope
    ? normalizeMap(index.records)
    : null;
}

function persistDesktopMap(map: DesktopAudioMap): Promise<void> {
  if (!isDesktopRuntime()) return Promise.resolve();
  const assertCurrent = captureIndexRuntime();
  const scope = getIndexScope();
  const previous = pendingIndexWrites.get(scope) ?? Promise.resolve();
  const task = previous
    .catch(() => undefined)
    .then(async () => {
      assertCurrent();
      const filePath = await getDesktopMapFilePath(scope);
      assertCurrent();
      if (!filePath) return;
      const saved = await writeDesktopJsonFile(filePath, {
        version: 2,
        scope,
        records: map,
      } satisfies DesktopAudioIndex);
      assertCurrent();
      if (!saved) throw new Error("Podcast audio index could not be saved");
    });
  pendingIndexWrites.set(scope, task);
  void task
    .finally(() => {
      if (pendingIndexWrites.get(scope) === task)
        pendingIndexWrites.delete(scope);
    })
    .catch(() => undefined);
  return task;
}

async function loadDesktopMap(): Promise<DesktopAudioMap | null> {
  if (!isDesktopRuntime()) {
    return null;
  }

  const scope = getIndexScope();
  const filePath = await getDesktopMapFilePath(scope);
  if (!filePath) {
    return null;
  }

  const parsed = await readDesktopJsonFile<unknown>(filePath);
  if (!parsed) {
    return null;
  }

  return readScopedIndex(parsed, scope);
}

async function getMergedDesktopMap(): Promise<DesktopAudioMap> {
  const assertCurrent = captureIndexRuntime();
  // The renderer's valid write-through map is newer than disk, including when
  // the last disk save failed. Hydrate only an absent/invalid local envelope.
  const localMap = readStoredMap();
  if (localMap) return localMap;
  const desktopMap = await loadDesktopMap();
  assertCurrent();
  // Another hydration or mutation may have completed while the disk read waited.
  const source = readStoredMap() ?? desktopMap;
  // A missing/unreadable disk response is not an authoritative empty index.
  // Leave it unhydrated so the next read can retry once storage is available.
  if (!source) return {};
  writeMap(source);
  return source;
}

function normalizeStatNumber(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.floor(value));
}

function normalizeDirectoryPath(value: string): string {
  return value.trim().replace(/[\\/]+$/g, "");
}

function appendPodcastDownloadSubdirectory(basePath: string): string {
  const normalized = normalizeDirectoryPath(basePath);
  if (!normalized) {
    return "";
  }

  const lower = normalized.toLowerCase();
  if (
    lower.endsWith("\\downloads\\podcasts") ||
    lower.endsWith("/downloads/podcasts")
  ) {
    return normalized;
  }

  return `${normalized}/downloads/podcasts`;
}

function parsePodcastEpisodeIdFromFileName(fileName: string): number | null {
  const match = fileName.trim().match(/^(\d+)_/);
  if (!match) {
    return null;
  }

  const episodeId = Number.parseInt(match[1], 10);
  return Number.isFinite(episodeId) && episodeId > 0 ? episodeId : null;
}

function hasPodcastAudioExtension(fileName: string): boolean {
  const match = fileName
    .trim()
    .toLowerCase()
    .match(/\.([a-z0-9]+)$/);
  return Boolean(match?.[1] && PODCAST_AUDIO_FILE_EXTENSIONS.has(match[1]));
}

export function normalizePodcastDownloadTitleForFileName(
  title: string,
): string {
  return title
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

export function isDesktopPodcastFileNameCompatibleWithEpisodeTitle(
  fileName: string,
  episodeId: number,
  episodeTitle: string,
): boolean {
  const safeTitle = normalizePodcastDownloadTitleForFileName(episodeTitle);
  if (!safeTitle) {
    return false;
  }
  const expectedPrefix = `${episodeId}_${safeTitle}`.toLowerCase();
  const normalized = fileName.trim().toLowerCase();
  const suffix = normalized.slice(expectedPrefix.length);
  return (
    normalized.startsWith(expectedPrefix) &&
    /^\.(?:noquitlingo-[a-f0-9]{64}\.)?[a-z0-9]+$/.test(suffix)
  );
}

function readConfiguredPodcastDirectoryFromSettings(): string | null {
  if (typeof localStorage === "undefined") {
    return null;
  }

  try {
    const raw = localStorage.getItem("user_settings");
    if (!raw) {
      return null;
    }

    const parsed = JSON.parse(raw) as UserSettingsSnapshot;
    const configured =
      typeof parsed.desktopContentDownloadDir === "string"
        ? parsed.desktopContentDownloadDir
        : "";
    const podcastDir = appendPodcastDownloadSubdirectory(configured);
    return podcastDir || null;
  } catch {
    return null;
  }
}

async function listPodcastSearchDirectories(): Promise<string[]> {
  const dirs = new Set<string>();

  const configured = readConfiguredPodcastDirectoryFromSettings();
  if (configured) {
    dirs.add(configured);
  }

  const downloadsDir = await getDesktopSystemPath("downloads");
  if (downloadsDir) {
    const fallback = appendPodcastDownloadSubdirectory(downloadsDir);
    if (fallback) {
      dirs.add(fallback);
    }
  }

  return Array.from(dirs);
}

export async function setDesktopExportedAudioPath(
  episodeId: number,
  filePath: string,
  metadata?: {
    size?: number;
    mtimeMs?: number;
    sourceTitle?: string;
    repair?: DesktopAudioRepair;
    ownsFile?: boolean;
  },
): Promise<void> {
  const assertCurrent = captureIndexRuntime();
  if (!readStoredMap()) await getMergedDesktopMap();
  assertCurrent();
  const map = readMap();
  map[String(episodeId)] = {
    path: filePath,
    size: normalizeStatNumber(metadata?.size),
    mtimeMs: normalizeStatNumber(metadata?.mtimeMs),
    updatedAt: new Date().toISOString(),
    sourceTitle: metadata?.sourceTitle?.trim() || undefined,
    repair: metadata?.repair,
    ownsFile: metadata?.ownsFile !== false,
  };
  writeMap(map);
  return persistDesktopMap(map);
}

export function getDesktopExportedAudioRecord(
  episodeId: number,
): DesktopAudioRecord | null {
  const map = readMap();
  return map[String(episodeId)] || null;
}

export function getDesktopExportedAudioPath(episodeId: number): string | null {
  return getDesktopExportedAudioRecord(episodeId)?.path || null;
}

export async function getDesktopExportedAudioRecordAsync(
  episodeId: number,
): Promise<DesktopAudioRecord | null> {
  const assertCurrent = captureIndexRuntime();
  const inMemory = getDesktopExportedAudioRecord(episodeId);
  if (inMemory) {
    return inMemory;
  }

  const desktopMap = await getMergedDesktopMap();
  assertCurrent();
  return desktopMap[String(episodeId)] || null;
}

export async function getDesktopExportedAudioPathAsync(
  episodeId: number,
): Promise<string | null> {
  const record = await getDesktopExportedAudioRecordAsync(episodeId);
  return record?.path || null;
}

function normalizePathForComparison(filePath: string): string {
  const normalized = filePath.trim().replace(/\\/g, "/").replace(/\/+$/g, "");
  return /^[A-Za-z]:\//.test(normalized)
    ? normalized.toLowerCase()
    : normalized;
}

export async function registerDesktopRepairedAudio(
  episodeId: number,
  repair: DesktopAudioRepair,
): Promise<void> {
  const assertCurrent = captureIndexRuntime();
  const current = await getDesktopExportedAudioRecordAsync(episodeId);
  assertCurrent();
  if (!current) {
    throw new Error(
      "Cannot register repaired audio without an indexed source.",
    );
  }

  const currentPath = normalizePathForComparison(current.path);
  const sourcePath = normalizePathForComparison(repair.sourcePath);
  const repairedPath = normalizePathForComparison(repair.repairedPath);
  const alreadyRegistered =
    currentPath === repairedPath &&
    normalizePathForComparison(current.repair?.sourcePath || "") === sourcePath;
  if (alreadyRegistered) {
    return;
  }
  if (currentPath !== sourcePath) {
    throw new Error("Repaired audio source does not match the indexed source.");
  }

  const stat = await statDesktopPath(repair.repairedPath);
  assertCurrent();
  if (getDesktopExportedAudioRecord(episodeId)?.path !== current.path)
    throw new Error("Podcast audio source changed during repair");
  if (!stat?.exists || stat.isDirectory || stat.size <= 0) {
    throw new Error("Repaired audio file is unavailable.");
  }
  const repairedSize = normalizeStatNumber(stat.size);
  if (
    repair.repairedSizeBytes > 0 &&
    repairedSize > 0 &&
    repair.repairedSizeBytes !== repairedSize
  ) {
    throw new Error(
      "Repaired audio file size does not match the repair result.",
    );
  }

  await setDesktopExportedAudioPath(episodeId, repair.repairedPath, {
    size: repairedSize,
    mtimeMs: stat.mtimeMs,
    sourceTitle: current.sourceTitle,
    repair,
    ownsFile: current.ownsFile,
  });
}

export function getDesktopAudioPathsForRemoval(
  record: DesktopAudioRecord,
): string[] {
  if (record.ownsFile !== true) return [];
  // Keep the indexed playback asset until retained sources have been removed.
  // A partial failure then leaves a usable record for a safe removal retry.
  const paths = [record.repair?.sourcePath, record.path].filter(
    (value): value is string => Boolean(value?.trim()),
  );
  return paths.filter(
    (path, index) =>
      paths.findIndex(
        (candidate) =>
          normalizePathForComparison(candidate) ===
          normalizePathForComparison(path),
      ) === index,
  );
}

export async function listDesktopExportedAudioEpisodeIdsAsync(): Promise<
  number[]
> {
  const source = await getMergedDesktopMap();
  return Object.keys(source)
    .map((key) => Number.parseInt(key, 10))
    .filter((value) => Number.isFinite(value) && value > 0);
}

export async function listDesktopExportedAudioRecordsAsync(): Promise<
  Array<{ episodeId: number; record: DesktopAudioRecord }>
> {
  const source = await getMergedDesktopMap();
  const rows: Array<{ episodeId: number; record: DesktopAudioRecord }> = [];

  for (const [episodeIdRaw, record] of Object.entries(source)) {
    const episodeId = Number.parseInt(episodeIdRaw, 10);
    if (!Number.isFinite(episodeId) || episodeId <= 0) {
      continue;
    }
    rows.push({ episodeId, record });
  }

  return rows;
}

type RestoreDesktopAudioOptions = {
  resolveExpectedTitles?: (
    episodeIds: number[],
  ) => Promise<Map<number, string>>;
};

export async function restoreDesktopExportedAudioPathsFromSearchDirectories(
  options: RestoreDesktopAudioOptions = {},
): Promise<number[]> {
  const assertCurrent = captureIndexRuntime();
  if (!isDesktopRuntime()) {
    return [];
  }

  const map = await getMergedDesktopMap();
  assertCurrent();
  const searchDirs = await listPodcastSearchDirectories();
  assertCurrent();
  if (searchDirs.length === 0) {
    return [];
  }

  const candidates = new Map<string, DesktopAudioRecord[]>();
  const scopeDigest = await getDesktopAudioScopeDigest();
  assertCurrent();
  const updatedAt = new Date().toISOString();

  for (const directoryPath of searchDirs) {
    const entries = await listDesktopDirectory(directoryPath);
    assertCurrent();
    for (const entry of entries) {
      if (entry.isDirectory || entry.size <= 0) {
        continue;
      }
      if (!hasPodcastAudioExtension(entry.name)) {
        continue;
      }
      const fileScope = entry.name
        .match(/\.noquitlingo-([a-f0-9]{64})\.[a-z0-9]+$/i)?.[1]
        ?.toLowerCase();
      if (fileScope !== scopeDigest) continue;

      const episodeId = parsePodcastEpisodeIdFromFileName(entry.name);
      if (!episodeId) {
        continue;
      }

      const key = String(episodeId);
      if (map[key]) {
        continue;
      }

      const nextRecord: DesktopAudioRecord = {
        path: entry.path,
        size: normalizeStatNumber(entry.size),
        mtimeMs: normalizeStatNumber(entry.mtimeMs),
        updatedAt,
        ownsFile: fileScope === scopeDigest,
      };
      const episodeCandidates = candidates.get(key) ?? [];
      episodeCandidates.push(nextRecord);
      candidates.set(key, episodeCandidates);
    }
  }

  const candidateIds = Array.from(candidates.keys())
    .map((key) => Number.parseInt(key, 10))
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((a, b) => a - b);

  if (candidateIds.length === 0 || !options.resolveExpectedTitles) {
    return [];
  }

  const expectedTitleByEpisodeId =
    await options.resolveExpectedTitles(candidateIds);
  assertCurrent();
  const matched = new Map<number, DesktopAudioRecord>();
  for (const episodeId of candidateIds) {
    const expectedTitle = expectedTitleByEpisodeId.get(episodeId);
    if (!expectedTitle) continue;
    // Validate before choosing the newest file. A repaired sibling or a file
    // from a different backend may share the ID without matching this episode.
    for (const record of candidates.get(String(episodeId)) ?? []) {
      const fileName = record.path.split(/[\\/]/).pop() || record.path;
      if (
        !isDesktopPodcastFileNameCompatibleWithEpisodeTitle(
          fileName,
          episodeId,
          expectedTitle,
        )
      )
        continue;
      const previous = matched.get(episodeId);
      if (!previous || record.mtimeMs > previous.mtimeMs) {
        matched.set(episodeId, record);
      }
    }
  }

  if (matched.size === 0) {
    return [];
  }

  const latestMap = readMap();
  const committedIds: number[] = [];
  for (const [episodeId, record] of matched) {
    record.sourceTitle = expectedTitleByEpisodeId.get(episodeId);
    if (!latestMap[String(episodeId)]) {
      latestMap[String(episodeId)] = record;
      committedIds.push(episodeId);
    }
  }

  writeMap(latestMap);
  await persistDesktopMap(latestMap);
  assertCurrent();
  return committedIds;
}

async function getValidatedDesktopExportedAudio(
  episodeId: number,
): Promise<DesktopAudioRecord | null> {
  const assertCurrent = captureIndexRuntime();
  const record = await getDesktopExportedAudioRecordAsync(episodeId);
  assertCurrent();
  if (!record) {
    return null;
  }

  const fileName = record.path.split(/[\\/]/).pop() || record.path;
  if (!hasPodcastAudioExtension(fileName)) {
    await removeDesktopExportedAudioPath(episodeId);
    return null;
  }

  const stat = await statDesktopPath(record.path);
  assertCurrent();
  const latest = getDesktopExportedAudioRecord(episodeId);
  if (!latest || !sameAudioCopy(latest, record)) return null;
  // An unavailable bridge, denied root, or transient I/O error is not proof of
  // deletion. Playback may fall back, but the durable association must survive.
  if (!stat) return null;
  if (!stat.exists || stat.isDirectory || stat.size <= 0) {
    await removeDesktopExportedAudioPath(episodeId);
    return null;
  }

  const statSize = normalizeStatNumber(stat.size);
  const statMtimeMs = normalizeStatNumber(stat.mtimeMs);

  if (record.size > 0 && statSize > 0 && record.size !== statSize) {
    await removeDesktopExportedAudioPath(episodeId);
    return null;
  }

  if (
    record.size === 0 ||
    record.mtimeMs === 0 ||
    (record.mtimeMs > 0 && statMtimeMs > 0 && record.mtimeMs !== statMtimeMs)
  ) {
    await setDesktopExportedAudioPath(episodeId, record.path, {
      size: statSize,
      mtimeMs: statMtimeMs,
      sourceTitle: record.sourceTitle,
      repair: record.repair,
      ownsFile: record.ownsFile,
    });
    assertCurrent();
    const updated = getDesktopExportedAudioRecord(episodeId);
    return updated?.path === record.path &&
      updated.size === statSize &&
      updated.mtimeMs === statMtimeMs
      ? updated
      : null;
  }

  return latest;
}

export async function getValidatedDesktopExportedAudioPath(
  episodeId: number,
): Promise<string | null> {
  return (await getValidatedDesktopExportedAudio(episodeId))?.path ?? null;
}

export async function resolveDesktopExportedAudioForPlayback(
  episodeId: number,
): Promise<DesktopAudioRecord | null> {
  if (!Number.isSafeInteger(episodeId) || episodeId <= 0) return null;
  // Discovery/recovery has a separate owner that confirms current metadata.
  // An arbitrary 42_*.mp3 in a shared directory is not account-scoped evidence.
  return getValidatedDesktopExportedAudio(episodeId);
}

export async function resolveDesktopExportedAudioPathForPlayback(
  episodeId: number,
): Promise<string | null> {
  return (
    (await resolveDesktopExportedAudioForPlayback(episodeId))?.path ?? null
  );
}

export function updateDesktopPodcastSubtitleAlignment(
  episodeId: number,
  target: DesktopAudioRecord,
  update: (
    current: DesktopPodcastSubtitleAlignment | undefined,
  ) => DesktopPodcastSubtitleAlignment | undefined,
) {
  const map = readMap();
  const current = map[episodeId];
  if (!current || !sameAudioCopy(current, target)) return null;

  const subtitleAlignment = update(current.subtitleAlignment);
  if (subtitleAlignment === current.subtitleAlignment) return null;
  map[episodeId] = { ...current, subtitleAlignment };
  writeMap(map);
  return { subtitleAlignment, persisted: persistDesktopMap(map) };
}

export async function pruneInvalidDesktopExportedAudioRecords(): Promise<
  number[]
> {
  const assertCurrent = captureIndexRuntime();
  const map = await getMergedDesktopMap();
  assertCurrent();
  const removed: number[] = [];

  for (const [episodeId, record] of Object.entries(map)) {
    const numericId = Number.parseInt(episodeId, 10);
    const stat = await statDesktopPath(record.path);
    assertCurrent();
    const invalid = stat && (!stat.exists || stat.isDirectory);
    if (invalid) {
      if (Number.isFinite(numericId) && numericId > 0) {
        removed.push(numericId);
      }
    }
  }

  const latest = readMap();
  const unchangedRemoved = removed.filter(
    (id) =>
      latest[id]?.path === map[id]?.path &&
      latest[id]?.updatedAt === map[id]?.updatedAt,
  );
  if (unchangedRemoved.length > 0) {
    unchangedRemoved.forEach((id) => delete latest[id]);
    writeMap(latest);
    await persistDesktopMap(latest);
  }
  assertCurrent();
  return unchangedRemoved;
}

export async function removeDesktopExportedAudioPath(
  episodeId: number,
): Promise<void> {
  const assertCurrent = captureIndexRuntime();
  await getMergedDesktopMap();
  assertCurrent();
  const map = readMap();
  delete map[String(episodeId)];
  writeMap(map);
  await persistDesktopMap(map);
}

/** Forget private indexing metadata, never user-selected exported/linked files. */
export async function purgeDesktopExportedAudioIndex(
  scope: string,
): Promise<void> {
  await pendingIndexWrites.get(scope)?.catch(() => undefined);
  if (isDesktopRuntime()) {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(scope),
    );
    const hash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const path = await getDesktopAppDataFilePath(
      `${DESKTOP_AUDIO_MAP_FILE_BASE}_${hash}.json`,
      "noquitlingo",
    );
    if (!path) throw new Error("Audio index cleanup unavailable");
    const info = await statDesktopPath(path);
    if (!info || (info.exists && !(await deleteDesktopPath(path))))
      throw new Error("Audio index cleanup failed");
  }
  localStorage.removeItem(getIndexStorageKey(scope));
  cachedDesktopMapFilePathByScope.delete(scope);
}

export async function clearDesktopExportedAudioPaths(): Promise<void> {
  writeMap({});
  await persistDesktopMap({});
}
