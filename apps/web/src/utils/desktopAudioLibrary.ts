import { isDesktopRuntime } from "./desktopBridge";
import {
  getDesktopAppDataFilePath,
  readDesktopJsonFile,
  writeDesktopJsonFile,
} from "./desktopFileSystem";

const STORAGE_KEY = "desktop_exported_audio_map";
const DESKTOP_AUDIO_MAP_FILE = "desktop_exported_audio_map.json";

type DesktopAudioMap = Record<string, string>;

let cachedDesktopMapFilePath: string | null | undefined;

async function getDesktopMapFilePath(): Promise<string | null> {
  if (cachedDesktopMapFilePath !== undefined) {
    return cachedDesktopMapFilePath;
  }

  cachedDesktopMapFilePath = await getDesktopAppDataFilePath(
    DESKTOP_AUDIO_MAP_FILE,
    "nce",
  );
  return cachedDesktopMapFilePath;
}

function readMap(): DesktopAudioMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return {};
    }
    return parsed as DesktopAudioMap;
  } catch {
    return {};
  }
}

function writeMap(map: DesktopAudioMap): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
}

async function persistDesktopMap(map: DesktopAudioMap): Promise<void> {
  if (!isDesktopRuntime()) {
    return;
  }

  const filePath = await getDesktopMapFilePath();
  if (!filePath) {
    return;
  }

  await writeDesktopJsonFile(filePath, map);
}

async function loadDesktopMap(): Promise<DesktopAudioMap | null> {
  if (!isDesktopRuntime()) {
    return null;
  }

  const filePath = await getDesktopMapFilePath();
  if (!filePath) {
    return null;
  }

  const parsed = await readDesktopJsonFile<DesktopAudioMap>(filePath);
  if (!parsed || typeof parsed !== "object") {
    return null;
  }

  return parsed;
}

export function setDesktopExportedAudioPath(
  episodeId: number,
  filePath: string,
): Promise<void> {
  const map = readMap();
  map[String(episodeId)] = filePath;
  writeMap(map);
  return persistDesktopMap(map);
}

export function getDesktopExportedAudioPath(episodeId: number): string | null {
  const map = readMap();
  return map[String(episodeId)] || null;
}

export async function getDesktopExportedAudioPathAsync(
  episodeId: number,
): Promise<string | null> {
  const inMemory = getDesktopExportedAudioPath(episodeId);
  if (inMemory) {
    return inMemory;
  }

  const desktopMap = await loadDesktopMap();
  if (!desktopMap) {
    return null;
  }

  writeMap(desktopMap);
  return desktopMap[String(episodeId)] || null;
}

export async function listDesktopExportedAudioEpisodeIdsAsync(): Promise<
  number[]
> {
  const desktopMap = await loadDesktopMap();
  const source = desktopMap || readMap();
  return Object.keys(source)
    .map((key) => Number.parseInt(key, 10))
    .filter((value) => Number.isFinite(value) && value > 0);
}

export function removeDesktopExportedAudioPath(
  episodeId: number,
): Promise<void> {
  const map = readMap();
  delete map[String(episodeId)];
  writeMap(map);
  return persistDesktopMap(map);
}

export function clearDesktopExportedAudioPaths(): Promise<void> {
  writeMap({});
  return persistDesktopMap({});
}

export function toDesktopFileUrl(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const prefix = normalized.startsWith("/") ? "" : "/";
  return encodeURI(`file://${prefix}${normalized}`);
}
