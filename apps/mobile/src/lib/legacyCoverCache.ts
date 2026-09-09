import * as FileSystem from "expo-file-system/legacy";

/** This retired, app-private directory contained only disposable nav covers.
 * Never clear the cache root or document/download directories. */
export async function removeLegacyCoverCache(): Promise<void> {
  const base = FileSystem.cacheDirectory;
  if (!base) return;
  try {
    const root = new URL(base);
    if (
      root.protocol !== "file:" ||
      root.search ||
      root.hash ||
      !root.pathname.endsWith("/")
    )
      return;
    const target = new URL("nav-covers/", root);
    if (
      target.protocol !== root.protocol ||
      target.host !== root.host ||
      target.pathname !== `${root.pathname}nav-covers/`
    )
      return;
    const info = await FileSystem.getInfoAsync(target.href);
    if (info.exists && info.isDirectory) {
      await FileSystem.deleteAsync(target.href, { idempotent: true });
    }
  } catch {
    // Disposable migration is best effort and retries when the store reopens.
  }
}
