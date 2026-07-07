import { apiGet, apiPatch } from "../auth";
import type { components } from "../schema";

export type SyncedPreferencesSnapshot = components["schemas"]["UserPreferencesRead"];
export type SyncedPreferencesPatch = components["schemas"]["UserPreferencesUpdate"];

export const preferencesApi = {
  getPreferences() {
    return apiGet("/api/settings/preferences") as Promise<SyncedPreferencesSnapshot>;
  },

  patchPreferences(payload: SyncedPreferencesPatch) {
    return apiPatch(
      "/api/settings/preferences",
      payload,
    ) as Promise<SyncedPreferencesSnapshot>;
  },
};
