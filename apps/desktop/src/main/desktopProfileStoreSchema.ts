export const DESKTOP_PROFILE_STORE_SCHEMA_VERSION = 1;

export function ensureDesktopProfileStoreSchema(database: {
  exec(sql: string): void;
}): void {
  database.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS local_profiles (
      local_profile_id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      cloud_account_id TEXT,
      binding_state TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS local_store_metadata (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}
