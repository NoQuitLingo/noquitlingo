import { describe, expect, it, vi } from "vitest";

import { shouldSyncApiBaseUrlForSettingsChange } from "./platform-init";

describe("platform init", () => {
  it("does not resync the API base URL when backend settings are unchanged", () => {
    const syncApiBaseUrlFromRuntime = vi.fn();
    let backendSettingsKey = "false::";

    backendSettingsKey = shouldSyncApiBaseUrlForSettingsChange({
      previousBackendSettingsKey: backendSettingsKey,
      settings: {
        backendOverrideEnabled: false,
        backendBaseUrl: "",
      },
      syncApiBaseUrlFromRuntime,
    });

    expect(syncApiBaseUrlFromRuntime).not.toHaveBeenCalled();
  });

  it("resyncs the API base URL when backend override settings change", () => {
    const syncApiBaseUrlFromRuntime = vi.fn();

    const nextKey = shouldSyncApiBaseUrlForSettingsChange({
      previousBackendSettingsKey: "false::",
      settings: {
        backendOverrideEnabled: true,
        backendBaseUrl: "http://192.168.0.10:8000",
      },
      syncApiBaseUrlFromRuntime,
    });

    expect(nextKey).toBe("true::http://192.168.0.10:8000");
    expect(syncApiBaseUrlFromRuntime).toHaveBeenCalledTimes(1);
  });
});
