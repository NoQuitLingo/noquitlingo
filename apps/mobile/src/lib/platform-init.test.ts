import { describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "@lumoralingo/store";

import {
  applySyncedPreferencesToSettingsStore,
  shouldSyncApiBaseUrlForSettingsChange,
} from "./platform-init";

describe("platform init", () => {
  it("projects default versus explicit-empty selection from account-scoped journal metadata", () => {
    applySyncedPreferencesToSettingsStore(
      { enabledDictionarySourceIds: [] },
      [],
    );
    expect(
      useSettingsStore.getState().enabledDictionarySourceSelectionExplicit,
    ).toBe(false);
    applySyncedPreferencesToSettingsStore({ enabledDictionarySourceIds: [] }, [
      "enabledDictionarySourceIds",
    ]);
    expect(
      useSettingsStore.getState().enabledDictionarySourceSelectionExplicit,
    ).toBe(true);
    expect(useSettingsStore.getState().enabledDictionarySourceIds).toEqual([]);
    applySyncedPreferencesToSettingsStore({}, []);
    expect(
      useSettingsStore.getState().enabledDictionarySourceSelectionExplicit,
    ).toBe(false);
    expect(useSettingsStore.getState().enabledDictionarySourceIds).toEqual([]);
  });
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

  it("applies only synced account preferences to the settings store", () => {
    useSettingsStore.setState({
      autoPronounce: true,
      uiLocalePreference: "system",
      backendBaseUrl: "http://local-device:8000",
      enabledDictionarySourceIds: [],
      contextualLookupMaxTurns: 10,
      unclearMarkRevealContextOnFinalReplay: true,
    });

    applySyncedPreferencesToSettingsStore({
      autoPronounce: false,
      uiLocalePreference: "zh-CN",
      backendBaseUrl: "https://should-not-sync.example.com",
      enabledDictionarySourceIds: [
        "local_collins",
        "local_collins",
        "free_ecdict",
      ],
      contextualLookupMaxTurns: 4,
      unclearMarkRevealContextOnFinalReplay: false,
    });

    expect(useSettingsStore.getState().autoPronounce).toBe(false);
    expect(useSettingsStore.getState().uiLocalePreference).toBe("zh-CN");
    expect(useSettingsStore.getState().enabledDictionarySourceIds).toEqual([
      "local_collins",
      "free_ecdict",
    ]);
    expect(useSettingsStore.getState().contextualLookupMaxTurns).toBe(4);
    expect(
      useSettingsStore.getState().unclearMarkRevealContextOnFinalReplay,
    ).toBe(false);
    expect(useSettingsStore.getState().backendBaseUrl).toBe(
      "http://local-device:8000",
    );
  });
});
