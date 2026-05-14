import { join } from "node:path";

export function buildManagedBackendContentEnv(
  baseEnv: NodeJS.ProcessEnv,
  contentDownloadDir: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  const normalizedDir = contentDownloadDir.trim();
  if (!normalizedDir) {
    return env;
  }

  env.CONTENT_DOWNLOAD_DIR = normalizedDir;
  env.LOCAL_RESOURCES_DIR = normalizedDir;
  env.LOCAL_EPUB_LIBRARY_DIR = join(normalizedDir, "epub");
  env.LOCAL_COMIC_LIBRARY_DIR = join(normalizedDir, "comics");
  env.LOCAL_AUDIOBOOK_LIBRARY_DIR = join(normalizedDir, "audiobooks");
  env.LOCAL_CONVERTED_EPUB_DIR = join(
    normalizedDir,
    ".lumoralingo",
    "converted-epub",
  );
  return env;
}
