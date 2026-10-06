import { defineFeatureData } from "../registry";

/** These modules retain their own storage and lifecycle. Registration must not
 * turn a delegated command into a second local-data operation journal. */
const platforms = ["mobile", "desktop", "browser"] as const;

export const preferencesData = defineFeatureData({
  id: "preferences",
  preparation: {
    mode: "delegated",
    owner: "PreferenceJournal/useSyncedPreferences",
    detail:
      "Hydrate scoped preference keys before refresh; the existing focus/reconnect lifecycle delivers frozen pending batches.",
  },
  resources: [
    {
      id: "preferences",
      policy: "synced-records",
      owner: "PreferenceJournal",
      representation: 2,
      platforms,
    },
    {
      id: "device-settings",
      policy: "synced-records",
      owner: "platform-settings-store",
      representation: 1,
      platforms,
    },
  ],
  commands: [
    { id: "preferences.patch", mode: "delegated", owner: "PreferenceJournal" },
    {
      id: "device-settings.patch",
      mode: "delegated",
      owner: "platform-settings-store",
    },
  ],
});

export const importsData = defineFeatureData({
  id: "content-imports",
  preparation: {
    mode: "delegated",
    owner: "contentUploadQueue/platform-upload-providers",
    detail:
      "The existing queue owns selected originals, session resume and file reselection; this registry never copies or evicts an original.",
  },
  resources: [
    {
      id: "selected-files-and-upload-state",
      policy: "temporary",
      owner: "contentUploadQueue",
      representation: 1,
      platforms,
      reason:
        "Selection handles and active transfer state are owner-scoped; a restarted client may need explicit file reselection.",
    },
    {
      id: "processing",
      policy: "online-only",
      owner: "content-upload-backend",
      representation: 1,
      platforms,
      reason:
        "Upload, indexing and publication require the selected backend and source bytes.",
    },
  ],
  commands: [
    {
      id: "import.select-resume",
      mode: "delegated",
      owner: "contentUploadQueue",
    },
    {
      id: "import.process",
      mode: "online",
      owner: "content-upload-backend",
      reason: "Server processing is not a replayable client command.",
    },
  ],
});

export const accountData = defineFeatureData({
  id: "account-capabilities",
  preparation: {
    mode: "delegated",
    owner: "AuthService/platform-account-routing",
    detail:
      "Only successful account verification creates a native retained binding; credentials, roles and entitlements retain separate owners.",
  },
  resources: [
    {
      id: "retained-profile",
      policy: "synced-records",
      owner: "AuthService-retained-binding",
      representation: 1,
      platforms: ["mobile", "desktop"],
    },
    {
      id: "browser-session",
      policy: "temporary",
      owner: "AuthService",
      representation: 1,
      platforms: ["browser"],
    },
    {
      id: "privileged-capabilities",
      policy: "online-only",
      owner: "auth-billing-admin-provider-settings",
      representation: 1,
      platforms,
      reason:
        "A saved profile never authorizes purchases, administration or provider configuration; secrets stay in credential stores.",
    },
  ],
  commands: [
    {
      id: "account.activate-retire",
      mode: "delegated",
      owner: "AuthService/platform-account-routing",
    },
    {
      id: "account.privileged",
      mode: "online",
      owner: "auth-billing-admin-provider-settings",
      reason: "Privileged mutations require current backend authorization.",
    },
  ],
});
