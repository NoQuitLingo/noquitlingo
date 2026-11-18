import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDesktopProfileStore } from "../out/main/desktopProfileStore.js";

const tempRoot = mkdtempSync(join(tmpdir(), "lumoralingo-local-profile-"));
const databasePath = join(tempRoot, "lumoralingo.sqlite");
const originalDatabaseUrl = process.env.DATABASE_URL;

let idCounter = 0;
const store = createDesktopProfileStore({
  databasePath,
  now: () => "2026-07-01T00:00:00.000Z",
  generateId: (prefix) => `${prefix}_${++idCounter}`,
});

try {
  const damaged = join(tempRoot, "damaged-profile.sqlite");
  writeFileSync(damaged, "not a SQLite database");
  assert.throws(() => createDesktopProfileStore({ databasePath: damaged }));
  // Windows refuses this rename while a failed initializer retains a handle.
  renameSync(damaged, join(tempRoot, "retained-damaged-profile.sqlite"));
  assert.equal(process.env.DATABASE_URL, originalDatabaseUrl);

  const initialStatus = store.getStatus();
  assert.equal(initialStatus.available, true);
  assert.equal(initialStatus.databasePath, databasePath);
  assert.equal(initialStatus.schemaVersion, 1);
  assert.equal(initialStatus.profileCount, 0);
  assert.equal(initialStatus.pendingSyncCount, 0);

  const profile = store.ensureLocalProfile({ displayName: "Offline User" });
  assert.equal(profile.localProfileId, "local_profile_1");
  assert.equal(profile.deviceId, "device_2");
  assert.equal(profile.displayName, "Offline User");
  assert.equal(profile.bindingState, "local_only");
  assert.equal(profile.cloudAccountId, null);

  const sameProfile = store.ensureLocalProfile({
    displayName: "Ignored",
    bindingState: "merge_pending",
  });
  assert.equal(sameProfile.localProfileId, profile.localProfileId);
  assert.equal(sameProfile.displayName, "Offline User");
  assert.equal(sameProfile.bindingState, "local_only");

  const loadedProfile = store.getLocalProfile();
  assert.deepEqual(loadedProfile, profile);

  const finalStatus = store.getStatus();
  assert.equal(finalStatus.profileCount, 1);
  assert.equal(finalStatus.pendingSyncCount, 0);
} finally {
  store.close?.();
  rmSync(tempRoot, { recursive: true, force: true });
}
