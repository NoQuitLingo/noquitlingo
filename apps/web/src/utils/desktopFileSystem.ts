import {
  desktopPathExists,
  getDesktopSystemPath,
  isDesktopRuntime,
  readDesktopTextFile,
  writeDesktopTextFile,
} from "./desktopBridge";

function joinDesktopPath(...parts: string[]): string {
  const filtered = parts
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (filtered.length === 0) {
    return "";
  }

  const root = filtered[0] as string;
  const rest = filtered.slice(1).map((part) => part.replace(/[\\/]+/g, "/"));
  const separator = root.includes("\\") ? "\\" : "/";

  return [root.replace(/[\\/]+$/, ""), ...rest]
    .join(separator)
    .replace(/[\\/]{2,}/g, separator);
}

export async function getDesktopAppDataFilePath(
  fileName: string,
  subDir = "lumoralingo",
): Promise<string | null> {
  if (!isDesktopRuntime()) {
    return null;
  }

  const appDataPath = await getDesktopSystemPath("appData");
  if (!appDataPath) {
    return null;
  }

  return joinDesktopPath(appDataPath, subDir, fileName);
}

export async function readDesktopJsonFile<T>(
  filePath: string,
): Promise<T | null> {
  const exists = await desktopPathExists(filePath);
  if (!exists) {
    return null;
  }

  const raw = await readDesktopTextFile(filePath);
  if (!raw) {
    return null;
  }

  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function writeDesktopJsonFile(
  filePath: string,
  value: unknown,
): Promise<boolean> {
  const content = JSON.stringify(value, null, 2);
  return writeDesktopTextFile(filePath, content);
}
