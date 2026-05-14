export function buildManagedBackendContentEnv(
  baseEnv: NodeJS.ProcessEnv,
  contentDownloadDir: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  const normalizedDir = contentDownloadDir.trim();
  if (!normalizedDir) {
    return env;
  }

  env.CONTENT_ROOT = normalizedDir;
  return env;
}
