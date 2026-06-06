export function buildManagedBackendContentEnv(
  baseEnv: NodeJS.ProcessEnv,
  contentDownloadDir: string,
  bundledArchiveToolPath = "",
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  const normalizedDir = contentDownloadDir.trim();
  if (normalizedDir) {
    env.CONTENT_ROOT = normalizedDir;
  }

  const normalizedBundledArchiveToolPath = bundledArchiveToolPath.trim();
  if (
    normalizedBundledArchiveToolPath &&
    !env.COMIC_ARCHIVE_BUNDLED_TOOL
  ) {
    env.COMIC_ARCHIVE_BUNDLED_TOOL = normalizedBundledArchiveToolPath;
  }

  return env;
}
