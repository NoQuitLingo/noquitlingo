const STORAGE_KEY = "desktop_exported_audio_map";

type DesktopAudioMap = Record<string, string>;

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

export function setDesktopExportedAudioPath(
  episodeId: number,
  filePath: string,
): void {
  const map = readMap();
  map[String(episodeId)] = filePath;
  writeMap(map);
}

export function getDesktopExportedAudioPath(episodeId: number): string | null {
  const map = readMap();
  return map[String(episodeId)] || null;
}

export function removeDesktopExportedAudioPath(episodeId: number): void {
  const map = readMap();
  delete map[String(episodeId)];
  writeMap(map);
}

export function toDesktopFileUrl(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const prefix = normalized.startsWith("/") ? "" : "/";
  return encodeURI(`file://${prefix}${normalized}`);
}
