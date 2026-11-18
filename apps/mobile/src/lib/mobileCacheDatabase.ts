import type {
  CacheSqlDatabase,
  CachePersistenceObservation,
} from "@lumoralingo/shared/client-cache";
import { openMobileSqlite } from "./mobileSqliteDriver";

function supportsSafeWal(version: unknown): boolean {
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version))
    return false;
  const [major, minor, patch] = version.split(".").map(Number);
  if (![major, minor, patch].every(Number.isSafeInteger)) return false;
  return (
    major > 3 ||
    (major === 3 &&
      (minor > 51 ||
        (minor === 51 && patch >= 3) ||
        (minor === 50 && patch >= 7) ||
        (minor === 44 && patch >= 6)))
  );
}

/** Convert only the platform-owned cache URI, not caller/provider file paths. */
function nativeDirectory(uri: string): string {
  const url = new URL(uri);
  if (
    url.protocol !== "file:" ||
    url.hostname ||
    url.search ||
    url.hash ||
    !url.pathname.startsWith("/")
  )
    throw new Error("Client cache unavailable");
  const directory = decodeURIComponent(url.pathname).replace(/\/$/, "");
  if (directory.includes("\0")) throw new Error("Client cache unavailable");
  return directory;
}

/** Keep loading lazy so an old native client can still fall back to online reads. */
export async function createMobileCacheDatabase<T>(
  directoryName: "client-read" | "client-media" | "client-page-images",
  filename: "client-read.sqlite" | "media-index.sqlite",
  initialize: (driver: CacheSqlDatabase) => Promise<T>,
  observe?: (event: CachePersistenceObservation) => void,
): Promise<T> {
  const FileSystem = await import("expo-file-system/legacy");
  if (!FileSystem.documentDirectory)
    throw new Error("Client cache unavailable");
  // Approved reusable content survives OS cache-directory purges. Old cache
  // rows stay disposable; no synthetic revalidation or business data migration.
  const directory = `${FileSystem.documentDirectory}client-content/${directoryName}/`;
  const location = nativeDirectory(directory);
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
  const lease = await openMobileSqlite(
    { name: filename, directory: location },
    observe,
  );
  const database = lease.database;
  try {
    // Individual statements: OP's execute is not Expo's multi-statement exec.
    await database.run("PRAGMA busy_timeout = 5000");
    await database.run("PRAGMA foreign_keys = ON");
    const storage = await initialize(database);
    // Select by the actual native engine, after the schema owner has rejected
    // foreign databases. Existing cache files/schema remain compatible.
    const [engine] = await database.all<{ version: string }>(
      "SELECT sqlite_version() AS version",
    );
    const journalMode = supportsSafeWal(engine?.version) ? "WAL" : "DELETE";
    const synchronous = "FULL";
    await database.run(`PRAGMA journal_mode = ${journalMode}`);
    await database.run(`PRAGMA synchronous = ${synchronous}`);
    const [journal] = await database.all<{ journal_mode: string }>(
      "PRAGMA journal_mode",
    );
    const [sync] = await database.all<{ synchronous: number }>(
      "PRAGMA synchronous",
    );
    if (
      journal?.journal_mode !== journalMode.toLowerCase() ||
      sync?.synchronous !== 2
    )
      throw new Error("Client cache journal unavailable");
    return storage;
  } catch (error) {
    // Retire this initializer only; another healthy owner may hold the same DB.
    // Native close waits for actual work completion, never just a UI timeout.
    await lease.close().catch(() => undefined);
    throw error;
  }
}
