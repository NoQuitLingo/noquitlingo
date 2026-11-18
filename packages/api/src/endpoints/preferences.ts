import { apiGet, apiPatch } from "../auth";
import type { components } from "../schema";

export type SyncedPreferencesSnapshot =
  components["schemas"]["UserPreferencesRead"];
export type SyncedPreferencesPatch =
  components["schemas"]["UserPreferencesUpdate"];

export const preferencesApi = {
  getPreferences(options?: RequestInit) {
    return apiGet(
      "/api/settings/preferences",
      options,
    ) as Promise<SyncedPreferencesSnapshot>;
  },

  patchPreferences(
    payload: SyncedPreferencesPatch & { operation_id?: string },
    options?: RequestInit,
  ) {
    return apiPatch(
      "/api/settings/preferences",
      payload,
      options,
    ) as Promise<SyncedPreferencesSnapshot>;
  },
};
