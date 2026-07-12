// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const contextMocks = vi.hoisted(() => ({
  syncedActions: {
    updatePreference: vi.fn(),
    updatePreferences: vi.fn(),
    refreshPreferences: vi.fn(),
  },
  syncedData: {
    preferences: { autoPronounce: false },
    hydrated: true,
    syncStatus: "synced",
    lastError: null,
  },
  getActiveWordbookWords: vi.fn(async () => ({ words: [] })),
  initializeAuthBaseUrlFromSettings: vi.fn(),
  isDesktopRuntime: vi.fn(() => false),
  loadDesktopSettingsSnapshot: vi.fn(),
  saveDesktopSettingsSnapshot: vi.fn(),
}));

vi.mock("@lumoralingo/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lumoralingo/shared")>();
  return {
    ...actual,
    useSyncedPreferences: vi.fn(() => ({
      data: contextMocks.syncedData,
      actions: contextMocks.syncedActions,
    })),
  };
});

vi.mock("../components/ui/Toast", () => ({
  ToastProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("../auth/accountProfiles", () => ({
  getActiveAccountProfile: () => ({
    id: "account-1",
    email: "ada@example.com",
    backendBaseUrl: "https://api.example.com",
  }),
}));

vi.mock("../api/userSettings", () => ({
  getActiveWordbookWords: contextMocks.getActiveWordbookWords,
}));

vi.mock("../api/auth", () => ({
  initializeAuthBaseUrlFromSettings:
    contextMocks.initializeAuthBaseUrlFromSettings,
}));

vi.mock("../utils/desktopBridge", () => ({
  isDesktopRuntime: contextMocks.isDesktopRuntime,
  loadDesktopSettingsSnapshot: contextMocks.loadDesktopSettingsSnapshot,
  saveDesktopSettingsSnapshot: contextMocks.saveDesktopSettingsSnapshot,
}));

import { GlobalProvider, useGlobalState } from "./GlobalContext";

function wrapper({ children }: { children: ReactNode }) {
  return <GlobalProvider>{children}</GlobalProvider>;
}

describe("GlobalContext synced preferences", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    contextMocks.syncedData.preferences = { autoPronounce: false };
    contextMocks.syncedData.hydrated = true;
    contextMocks.isDesktopRuntime.mockReturnValue(false);
    contextMocks.loadDesktopSettingsSnapshot.mockResolvedValue(null);
  });

  it("hydrates syncable preferences from the synced snapshot", async () => {
    const { result } = renderHook(() => useGlobalState(), { wrapper });

    await waitFor(() => {
      expect(result.current.state.settings.autoPronounce).toBe(false);
    });
  });

  it("routes syncable setting updates to synced preferences", async () => {
    const { result } = renderHook(() => useGlobalState(), { wrapper });

    await act(async () => {
      result.current.actions.updateSetting("autoPronounce", true);
    });

    expect(contextMocks.syncedActions.updatePreference).toHaveBeenCalledWith(
      "autoPronounce",
      true,
    );
  });

  it("keeps backend override local", async () => {
    const { result } = renderHook(() => useGlobalState(), { wrapper });

    await act(async () => {
      result.current.actions.updateSetting("backendBaseUrl", "http://127.0.0.1:8000");
    });

    expect(result.current.state.settings.backendBaseUrl).toBe(
      "http://127.0.0.1:8000",
    );
    expect(contextMocks.syncedActions.updatePreference).not.toHaveBeenCalledWith(
      "backendBaseUrl",
      expect.anything(),
    );
  });

  it("repairs unsupported locally persisted learning languages", () => {
    localStorage.setItem(
      "user_settings",
      JSON.stringify({ learningLanguage: "pt-br" }),
    );

    const { result } = renderHook(() => useGlobalState(), { wrapper });

    expect(result.current.state.settings.learningLanguage).toBe("en");
  });

  it("keeps local learning-language updates on the current language", async () => {
    const { result } = renderHook(() => useGlobalState(), { wrapper });

    await act(async () => {
      result.current.actions.updateSetting("learningLanguage", "pt-br");
    });

    expect(result.current.state.settings.learningLanguage).toBe("en");
    expect(contextMocks.syncedActions.updatePreference).toHaveBeenCalledWith(
      "learningLanguage",
      "en",
    );
  });

  it("saves only desktop runtime settings to desktop snapshot", async () => {
    vi.useFakeTimers();
    contextMocks.isDesktopRuntime.mockReturnValue(true);

    renderHook(() => useGlobalState(), { wrapper });

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(500);
    });

    expect(contextMocks.saveDesktopSettingsSnapshot).toHaveBeenCalled();
    const saved = contextMocks.saveDesktopSettingsSnapshot.mock.calls.at(-1)?.[0] as
      | Record<string, unknown>
      | undefined;
    expect(saved?.backendBaseUrl).toBeDefined();
    expect(saved?.desktopRuntimeMode).toBeDefined();
    expect(saved?.autoPronounce).toBeUndefined();
    expect(saved?.enabledDictionarySourceIds).toBeUndefined();
    expect(saved?.podcastSpeed).toBeUndefined();
    expect(saved?.realtimeCaptionProvider).toBeUndefined();
  });
});
