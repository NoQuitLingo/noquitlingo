import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { mkdirSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type {
  DesktopLocalProfile,
  DesktopProfileStoreStatus,
  EnsureLocalProfileRequest,
  LocalProfileBindingState,
} from "../shared/ipc";
import {
  DESKTOP_PROFILE_STORE_SCHEMA_VERSION,
  ensureDesktopProfileStoreSchema,
} from "./desktopProfileStoreSchema";

type Row = Record<string, unknown>;

type DesktopProfileStoreOptions = {
  databasePath: string;
  now?: () => string;
  generateId?: (prefix: string) => string;
  logDesktop?: (message: string) => void;
};

const VALID_BINDING_STATES = new Set<LocalProfileBindingState>([
  "local_only",
  "cloud_login_no_merge",
  "merge_pending",
  "merged",
]);

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function normalizeBindingState(
  value: unknown,
  fallback: LocalProfileBindingState = "local_only",
): LocalProfileBindingState {
  return typeof value === "string" &&
    VALID_BINDING_STATES.has(value as LocalProfileBindingState)
    ? (value as LocalProfileBindingState)
    : fallback;
}

function profileFromRow(row: Row): DesktopLocalProfile {
  return {
    localProfileId: asString(row.local_profile_id),
    deviceId: asString(row.device_id),
    displayName: asString(row.display_name, "Local Profile"),
    cloudAccountId:
      typeof row.cloud_account_id === "string" ? row.cloud_account_id : null,
    bindingState: normalizeBindingState(row.binding_state),
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at),
  };
}

function getOptionalRow(statement: StatementSync): Row | null {
  const row = statement.get() as Row | undefined;
  return row || null;
}

export type DesktopProfileStore = ReturnType<typeof createDesktopProfileStore>;

export function createDesktopProfileStore({
  databasePath,
  now = () => new Date().toISOString(),
  generateId = (prefix: string) => `${prefix}_${randomUUID()}`,
  logDesktop,
}: DesktopProfileStoreOptions) {
  mkdirSync(dirname(databasePath), { recursive: true });
  const database = new DatabaseSync(databasePath);
  try {
    ensureDesktopProfileStoreSchema(database);
  } catch (error) {
    database.close();
    throw error;
  }

  const getLocalProfile = (): DesktopLocalProfile | null => {
    const row = getOptionalRow(
      database.prepare(
        `SELECT *
           FROM local_profiles
          ORDER BY created_at ASC
          LIMIT 1`,
      ),
    );
    return row ? profileFromRow(row) : null;
  };

  const ensureLocalProfile = (
    request: EnsureLocalProfileRequest = {},
  ): DesktopLocalProfile => {
    const existing = getLocalProfile();
    if (existing) {
      return existing;
    }

    const timestamp = now();
    const profileId = generateId("local_profile");
    const deviceId = generateId("device");
    const displayName =
      typeof request.displayName === "string" && request.displayName.trim()
        ? request.displayName.trim()
        : "Local Profile";
    const bindingState = normalizeBindingState(request.bindingState);

    database
      .prepare(
        `INSERT INTO local_profiles (
          local_profile_id,
          device_id,
          display_name,
          cloud_account_id,
          binding_state,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, NULL, ?, ?, ?)`,
      )
      .run(
        profileId,
        deviceId,
        displayName,
        bindingState,
        timestamp,
        timestamp,
      );

    const profile = getLocalProfile();
    if (!profile) {
      throw new Error("Failed to create desktop local profile.");
    }
    return profile;
  };

  const getStatus = (): DesktopProfileStoreStatus => {
    const profileCountRow = database
      .prepare("SELECT COUNT(*) AS count FROM local_profiles")
      .get() as { count?: number } | undefined;
    return {
      available: true,
      databasePath,
      schemaVersion: DESKTOP_PROFILE_STORE_SCHEMA_VERSION,
      profileCount: Number(profileCountRow?.count || 0),
      pendingSyncCount: 0,
    };
  };

  const close = () => {
    try {
      database.close();
    } catch (error) {
      logDesktop?.(
        `Failed to close desktop local profile store: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };

  return {
    getStatus,
    getLocalProfile,
    ensureLocalProfile,
    close,
    // Installation must fail closed if SQLite could not release the owner.
    closeForRecovery: () => database.close(),
  };
}
