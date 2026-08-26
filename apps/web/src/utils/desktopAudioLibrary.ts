import {
  getDesktopSystemPath,
  isDesktopRuntime,
  listDesktopDirectory,
  statDesktopPath,
} from "./desktopBridge";
import {
  getDesktopAppDataFilePath,
  readDesktopJsonFile,
  writeDesktopJsonFile,
} from "./desktopFileSystem";
import {
  buildScopedStorageKey,
  getPodcastOfflineScope,
} from "./podcastOfflineScope";

const STORAGE_KEY_BASE = "desktop_exported_audio_map";
const DESKTOP_AUDIO_MAP_FILE_BASE = "desktop_exported_audio_map";

export type DesktopAudioRepair = {
  sourcePath: string;
  repairedPath: string;
  sourceDurationSeconds: number;
  repairedDurationSeconds: number;
  reason:
    | "decode_error"
    | "duration_mismatch"
    | "decode_error_and_duration_mismatch";
  sourceSizeBytes: number;
  repairedSizeBytes: number;
};

export type DesktopAudioRecord = {
  path: string;
  size: number;
  mtimeMs: number;
  updatedAt: string;
  sourceTitle?: string;
  repair?: DesktopAudioRepair;
};

type LegacyDesktopAudioMap = Record<string, string | DesktopAudioRecord>;
type DesktopAudioMap = Record<string, DesktopAudioRecord>;

type UserSettingsSnapshot = {
  desktopContentDownloadDir?: string;
};

const cachedDesktopMapFilePathByScope = new Map<string, string | null>();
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

async function getDesktopMapFilePath(
  scopeHash: string,
): Promise<string | null> {
  if (cachedDesktopMapFilePathByScope.has(scopeHash)) {
    return cachedDesktopMapFilePathByScope.get(scopeHash) ?? null;
  }

  const filePath = await getDesktopAppDataFilePath(
    `${DESKTOP_AUDIO_MAP_FILE_BASE}_${scopeHash}.json`,
    "lumoralingo",
  );
  cachedDesktopMapFilePathByScope.set(scopeHash, filePath);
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

function normalizeRecord(value: unknown): DesktopAudioRecord | null {
  if (typeof value === "string") {
    const path = value.trim();
    if (!path) {
      return null;
    }
    return {
      path,
      size: 0,
      mtimeMs: 0,
      updatedAt: new Date().toISOString(),
    };
  }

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
    repair: normalizeRepair(raw.repair),
  };
}

function normalizeMap(input: unknown): DesktopAudioMap {
  if (!input || typeof input !== "object") {
    return {};
  }

  const raw = input as LegacyDesktopAudioMap;
  const normalized: DesktopAudioMap = {};
  for (const [episodeId, value] of Object.entries(raw)) {
    const record = normalizeRecord(value);
    if (!record) {
      continue;
    }
    normalized[episodeId] = record;
  }
  return normalized;
}

function readMap(): DesktopAudioMap {
  const storageKey = buildScopedStorageKey(STORAGE_KEY_BASE);
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    return normalizeMap(parsed);
  } catch {
    return {};
  }
}

function writeMap(map: DesktopAudioMap): void {
  const storageKey = buildScopedStorageKey(STORAGE_KEY_BASE);
  localStorage.setItem(storageKey, JSON.stringify(map));
}

async function persistDesktopMap(map: DesktopAudioMap): Promise<void> {
  if (!isDesktopRuntime()) {
    return;
  }

  const { scopeHash } = getPodcastOfflineScope();
  const filePath = await getDesktopMapFilePath(scopeHash);
  if (!filePath) {
    return;
  }

  await writeDesktopJsonFile(filePath, map);
}

async function loadDesktopMap(): Promise<DesktopAudioMap | null> {
  if (!isDesktopRuntime()) {
    return null;
  }

  const { scopeHash } = getPodcastOfflineScope();
  const filePath = await getDesktopMapFilePath(scopeHash);
  if (!filePath) {
    return null;
  }

  const parsed = await readDesktopJsonFile<LegacyDesktopAudioMap>(filePath);
  if (!parsed) {
    return null;
  }

  return normalizeMap(parsed);
}

async function getMergedDesktopMap(): Promise<DesktopAudioMap> {
  const desktopMap = await loadDesktopMap();
  const source = desktopMap || readMap();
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
  const match = fileName.trim().toLowerCase().match(/\.([a-z0-9]+)$/);
  return Boolean(match?.[1] && PODCAST_AUDIO_FILE_EXTENSIONS.has(match[1]));
}

export function normalizePodcastDownloadTitleForFileName(title: string): string {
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
  return fileName.trim().toLowerCase().startsWith(expectedPrefix);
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

export function setDesktopExportedAudioPath(
  episodeId: number,
  filePath: string,
  metadata?: {
    size?: number;
    mtimeMs?: number;
    sourceTitle?: string;
    repair?: DesktopAudioRepair;
  },
): Promise<void> {
  const map = readMap();
  map[String(episodeId)] = {
    path: filePath,
    size: normalizeStatNumber(metadata?.size),
    mtimeMs: normalizeStatNumber(metadata?.mtimeMs),
    updatedAt: new Date().toISOString(),
    sourceTitle: metadata?.sourceTitle?.trim() || undefined,
    repair: metadata?.repair,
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
  const inMemory = getDesktopExportedAudioRecord(episodeId);
  if (inMemory) {
    return inMemory;
  }

  const desktopMap = await getMergedDesktopMap();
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
  return /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized;
}

export async function registerDesktopRepairedAudio(
  episodeId: number,
  repair: DesktopAudioRepair,
): Promise<void> {
  const current = await getDesktopExportedAudioRecordAsync(episodeId);
  if (!current) {
    throw new Error("Cannot register repaired audio without an indexed source.");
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
  if (!stat?.exists || stat.isDirectory || stat.size <= 0) {
    throw new Error("Repaired audio file is unavailable.");
  }
  const repairedSize = normalizeStatNumber(stat.size);
  if (
    repair.repairedSizeBytes > 0 &&
    repairedSize > 0 &&
    repair.repairedSizeBytes !== repairedSize
  ) {
    throw new Error("Repaired audio file size does not match the repair result.");
  }

  await setDesktopExportedAudioPath(episodeId, repair.repairedPath, {
    size: repairedSize,
    mtimeMs: stat.mtimeMs,
    sourceTitle: current.sourceTitle,
    repair,
  });
}

export function getDesktopAudioPathsForRemoval(
  record: DesktopAudioRecord,
): string[] {
  const paths = [record.path, record.repair?.sourcePath].filter(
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
  resolveExpectedTitles?: (episodeIds: number[]) => Promise<Map<number, string>>;
};

export async function restoreDesktopExportedAudioPathsFromSearchDirectories(
  options: RestoreDesktopAudioOptions = {},
): Promise<number[]> {
  if (!isDesktopRuntime()) {
    return [];
  }

  const map = await getMergedDesktopMap();
  const searchDirs = await listPodcastSearchDirectories();
  if (searchDirs.length === 0) {
    return [];
  }

  const candidates = new Map<string, DesktopAudioRecord>();
  const updatedAt = new Date().toISOString();

  for (const directoryPath of searchDirs) {
    const entries = await listDesktopDirectory(directoryPath);
    for (const entry of entries) {
      if (entry.isDirectory || entry.size <= 0) {
        continue;
      }
      if (!hasPodcastAudioExtension(entry.name)) {
        continue;
      }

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
      };
      const existingCandidate = candidates.get(key);
      if (
        !existingCandidate ||
        nextRecord.mtimeMs > existingCandidate.mtimeMs
      ) {
        candidates.set(key, nextRecord);
      }
    }
  }

  const candidateIds = Array.from(candidates.keys())
    .map((key) => Number.parseInt(key, 10))
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((a, b) => a - b);

  if (candidateIds.length === 0 || !options.resolveExpectedTitles) {
    return [];
  }

  const expectedTitleByEpisodeId = await options.resolveExpectedTitles(
    candidateIds,
  );
  const restoredIds = candidateIds.filter((episodeId) => {
    const record = candidates.get(String(episodeId));
    const expectedTitle = expectedTitleByEpisodeId.get(episodeId);
    if (!record || !expectedTitle) {
      return false;
    }
    const fileName = record.path.split(/[\\/]/).pop() || record.path;
    return isDesktopPodcastFileNameCompatibleWithEpisodeTitle(
      fileName,
      episodeId,
      expectedTitle,
    );
  });

  if (restoredIds.length === 0) {
    return [];
  }

  for (const episodeId of restoredIds) {
    const record = candidates.get(String(episodeId));
    if (record) {
      record.sourceTitle = expectedTitleByEpisodeId.get(episodeId);
      map[String(episodeId)] = record;
    }
  }

  writeMap(map);
  await persistDesktopMap(map);
  return restoredIds;
}

export async function getValidatedDesktopExportedAudioPath(
  episodeId: number,
): Promise<string | null> {
  const record = await getDesktopExportedAudioRecordAsync(episodeId);
  if (!record) {
    return null;
  }

  const fileName = record.path.split(/[\\/]/).pop() || record.path;
  if (!hasPodcastAudioExtension(fileName)) {
    await removeDesktopExportedAudioPath(episodeId);
    return null;
  }

  const stat = await statDesktopPath(record.path);
  if (!stat || !stat.exists || stat.isDirectory) {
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
    });
  }

  return record.path;
}

export async function resolveDesktopExportedAudioPathForPlayback(
  episodeId: number,
): Promise<string | null> {
  if (!Number.isFinite(episodeId) || episodeId <= 0) {
    return null;
  }

  const indexedPath = await getValidatedDesktopExportedAudioPath(episodeId);
  if (indexedPath) {
    return indexedPath;
  }

  if (!isDesktopRuntime()) {
    return null;
  }

  const searchDirs = await listPodcastSearchDirectories();
  if (searchDirs.length === 0) {
    return null;
  }

  const namePrefix = `${episodeId}_`;
  for (const directoryPath of searchDirs) {
    const entries = await listDesktopDirectory(directoryPath);
    const candidates = entries
      .filter(
        (entry) =>
          !entry.isDirectory &&
          entry.name.startsWith(namePrefix) &&
          hasPodcastAudioExtension(entry.name),
      )
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    const match = candidates[0];
    if (!match) {
      continue;
    }

    await setDesktopExportedAudioPath(episodeId, match.path, {
      size: match.size,
      mtimeMs: match.mtimeMs,
    });
    return match.path;
  }

  return null;
}

export async function pruneInvalidDesktopExportedAudioRecords(): Promise<
  number[]
> {
  const map = await getMergedDesktopMap();
  const removed: number[] = [];

  for (const [episodeId, record] of Object.entries(map)) {
    const numericId = Number.parseInt(episodeId, 10);
    const stat = await statDesktopPath(record.path);
    const invalid = !stat || !stat.exists || stat.isDirectory;
    if (invalid) {
      delete map[episodeId];
      if (Number.isFinite(numericId) && numericId > 0) {
        removed.push(numericId);
      }
    }
  }

  if (removed.length > 0) {
    writeMap(map);
    await persistDesktopMap(map);
  }

  return removed;
}

export async function removeDesktopExportedAudioPath(
  episodeId: number,
): Promise<void> {
  const map = await getMergedDesktopMap();
  delete map[String(episodeId)];
  writeMap(map);
  await persistDesktopMap(map);
}

export async function clearDesktopExportedAudioPaths(): Promise<void> {
  writeMap({});
  await persistDesktopMap({});
}
