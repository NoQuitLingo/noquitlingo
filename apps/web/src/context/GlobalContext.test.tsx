// @vitest-environment jsdom

import {
  act,
  render,
  screen,
  renderHook,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route, Link } from "react-router-dom";
import { FeatureRoute } from "../components/FeatureRoute";
import { useSyncedPreferences } from "@noquitlingo/shared";
import { useBetaOptInAvailable } from "@noquitlingo/shared/client-policy";
import { preferencesApi } from "@noquitlingo/api";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const contextMocks = vi.hoisted(() => ({
  activeAccount: {
    id: "account-1",
    email: "ada@example.com",
    backendBaseUrl: "https://api.example.com",
  } as { id: string; email: string; backendBaseUrl: string } | null,
  syncedActions: {
    updatePreference: vi.fn(),
    updatePreferences: vi.fn(),
    refreshPreferences: vi.fn(),
  },
  syncedData: {
    preferences: {
      theme: "dark",
      uiLocalePreference: "en-US",
      autoPronounce: false,
      contextualLookupMaxTurns: 4,
    },
    hydrated: true,
    syncStatus: "synced",
    lastError: null,
  },
  getActiveWordbookEntries: vi.fn(async () => ({
    notModified: false,
    etag: null as string | null,
    snapshot: { words: [] as string[], phrases: [] as string[], total: 0 },
  })),
  initializeAuthBaseUrlFromSettings: vi.fn(),
  authScopeListeners: new Set<() => void>(),
  accessTokenListeners: new Set<(token: string | null) => void>(),
  readActiveAccount: vi.fn(),
  isDesktopRuntime: vi.fn(() => false),
  loadDesktopSettingsSnapshot: vi.fn(),
  patchDesktopSettingsSnapshot: vi.fn(),
}));

vi.mock("@noquitlingo/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@noquitlingo/shared")>();
  return {
    ...actual,
    useSyncedPreferences: vi.fn(() => ({
      data: contextMocks.syncedData,
      actions: contextMocks.syncedActions,
    })),
  };
});

vi.mock("@noquitlingo/shared/client-policy", () => ({
  useBetaOptInAvailable: vi.fn(),
  useClientPolicyReady: () => true,
}));

vi.mock("../components/ui/Toast", () => ({
  ToastProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("../auth/accountProfiles", () => ({
  getActiveAccountProfile: () => contextMocks.readActiveAccount(),
}));

vi.mock("../api/userSettings", () => ({
  getActiveWordbookEntries: contextMocks.getActiveWordbookEntries,
}));

vi.mock("../api/auth", () => ({
  subscribeAccessToken: (listener: (token: string | null) => void) => {
    contextMocks.accessTokenListeners.add(listener);
    return () => contextMocks.accessTokenListeners.delete(listener);
  },
  subscribeAuthSessionScope: (listener: () => void) => {
    contextMocks.authScopeListeners.add(listener);
    return () => contextMocks.authScopeListeners.delete(listener);
  },
  initializeAuthBaseUrlFromSettings:
    contextMocks.initializeAuthBaseUrlFromSettings,
}));

vi.mock("../utils/desktopBridge", () => ({
  isDesktopRuntime: contextMocks.isDesktopRuntime,
  loadDesktopSettingsSnapshot: contextMocks.loadDesktopSettingsSnapshot,
  patchDesktopSettingsSnapshot: contextMocks.patchDesktopSettingsSnapshot,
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
    vi.mocked(useBetaOptInAvailable).mockReturnValue(false);
    contextMocks.authScopeListeners.clear();
    contextMocks.accessTokenListeners.clear();
    contextMocks.syncedActions = {
      updatePreference: vi.fn(),
      updatePreferences: vi.fn(),
      refreshPreferences: vi.fn(),
    };
    contextMocks.syncedData.preferences = {
      theme: "dark",
      uiLocalePreference: "en-US",
      autoPronounce: false,
      contextualLookupMaxTurns: 4,
    };
    contextMocks.syncedData.hydrated = true;
    contextMocks.isDesktopRuntime.mockReturnValue(false);
    contextMocks.loadDesktopSettingsSnapshot.mockResolvedValue(null);
    contextMocks.activeAccount = {
      id: "account-1",
      email: "ada@example.com",
      backendBaseUrl: "https://api.example.com",
    };
    contextMocks.readActiveAccount.mockImplementation(
      () => contextMocks.activeAccount,
    );
    contextMocks.getActiveWordbookEntries.mockResolvedValue({
      notModified: false,
      etag: null,
      snapshot: { words: [], phrases: [], total: 0 },
    });
  });

  it("rebinds preferences on sign-in and account selection without a settings edit", async () => {
    contextMocks.activeAccount = null;
    const view = renderHook(() => useGlobalState(), { wrapper });
    expect(useSyncedPreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({ account: null }),
    );

    for (const id of ["account-a", "account-b"]) {
      await act(async () => {
        contextMocks.activeAccount = {
          id,
          email: `${id}@example.com`,
          backendBaseUrl: "https://api.example.com",
        };
        // First login publishes tokens before any auth-scope change; switching
        // existing profiles uses the scope coordinator instead.
        if (id === "account-a") {
          contextMocks.accessTokenListeners.forEach((listener) =>
            listener("token"),
          );
        } else {
          contextMocks.authScopeListeners.forEach((listener) => listener());
        }
      });
      expect(useSyncedPreferences).toHaveBeenLastCalledWith(
        expect.objectContaining({
          account: { backendOrigin: "https://api.example.com", userId: id },
        }),
      );
    }
    await act(async () => {
      contextMocks.activeAccount = null;
      contextMocks.authScopeListeners.forEach((listener) => listener());
    });
    expect(useSyncedPreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({ account: null }),
    );
    view.unmount();
    expect(contextMocks.authScopeListeners.size).toBe(0);
    expect(contextMocks.accessTokenListeners.size).toBe(0);
  });

  it("refreshes preferences when desktop runtime admission changes without changing the selected profile", async () => {
    const actual = await vi.importActual<typeof import("@noquitlingo/shared")>(
      "@noquitlingo/shared",
    );
    const mockedHook = vi.mocked(useSyncedPreferences);
    const previousImplementation = mockedHook.getMockImplementation()!;
    mockedHook.mockImplementation(actual.useSyncedPreferences);
    const getPreferences = vi
      .spyOn(preferencesApi, "getPreferences")
      .mockRejectedValueOnce(new Error("Desktop runtime not ready"))
      .mockResolvedValue({
        schema_version: 1,
        revision: 2,
        preferences: {
          betaFeaturesEnabled: true,
          autoPronounce: false,
          liveAssistantModel: "gpt-live-1.1",
        },
        field_updated_at: {},
        updated_at: null,
      });
    contextMocks.isDesktopRuntime.mockReturnValue(true);
    const view = renderHook(() => useGlobalState(), { wrapper });
    try {
      await waitFor(() => expect(getPreferences).toHaveBeenCalledTimes(1));
      expect(view.result.current.state.settings.betaFeaturesEnabled).toBe(
        false,
      );

      expect(
        view.result.current.state.settings.liveAssistantModel,
      ).toBeUndefined();

      // Desktop starts with its runtime unresolved, then restores remote routing
      // for the same saved profile. Its credentials/profile need not change.
      await act(async () => {
        contextMocks.authScopeListeners.forEach((listener) => listener());
      });
      await waitFor(() => {
        expect(view.result.current.state.settings.betaFeaturesEnabled).toBe(
          true,
        );
        expect(view.result.current.state.settings.autoPronounce).toBe(false);
        expect(view.result.current.state.settings.liveAssistantModel).toBe(
          "gpt-live-1.1",
        );
      });
      expect(
        JSON.parse(localStorage.getItem("user_settings")!),
      ).not.toHaveProperty("liveAssistantModel");
      expect(getPreferences).toHaveBeenCalledTimes(2);
    } finally {
      view.unmount();
      getPreferences.mockRestore();
      mockedHook.mockImplementation(previousImplementation);
    }
  });

  it("retries selected preferences when login finishes, but not for a retired account", async () => {
    renderHook(() => useGlobalState(), { wrapper });
    await act(async () => {
      contextMocks.accessTokenListeners.forEach((listener) =>
        listener("token"),
      );
    });
    expect(contextMocks.syncedActions.refreshPreferences).toHaveBeenCalledTimes(
      1,
    );
    await act(async () => {
      // A token can arrive while the old provider effect is still mounted.
      contextMocks.activeAccount = {
        id: "account-new",
        email: "new@example.com",
        backendBaseUrl: "https://other.example.com",
      };
      contextMocks.accessTokenListeners.forEach((listener) =>
        listener("new-token"),
      );
      contextMocks.authScopeListeners.forEach((listener) => listener());
    });
    expect(contextMocks.syncedActions.refreshPreferences).toHaveBeenCalledTimes(
      1,
    );
  });

  it("persists and syncs Beta, blocks direct routes before mounting, and exits when disabled", async () => {
    vi.mocked(useBetaOptInAvailable).mockReturnValue(true);
    const mount = vi.fn();
    function ComicPage() {
      mount();
      return <p>Comic reader</p>;
    }
    function BetaControl() {
      const {
        state: { settings },
        actions,
      } = useGlobalState();
      return (
        <>
          <button
            onClick={() =>
              actions.updateSetting(
                "betaFeaturesEnabled",
                !settings.betaFeaturesEnabled,
              )
            }
          >
            Toggle Beta
          </button>
          <Link to="/comic/book">Open comic</Link>
        </>
      );
    }
    const user = userEvent.setup();
    const view = render(
      <GlobalProvider>
        <MemoryRouter initialEntries={["/comic/book"]}>
          <BetaControl />
          <Routes>
            <Route path="/library" element={<p>Books hub</p>} />
            <Route
              path="/comic/:itemId"
              element={
                <FeatureRoute feature="comics">
                  <ComicPage />
                </FeatureRoute>
              }
            />
          </Routes>
        </MemoryRouter>
      </GlobalProvider>,
    );
    expect(screen.getByText("Books hub")).toBeTruthy();
    expect(mount).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Toggle Beta" }));
    await user.click(screen.getByRole("link", { name: "Open comic" }));
    expect(screen.getByText("Comic reader")).toBeTruthy();
    expect(
      JSON.parse(localStorage.getItem("user_settings")!).betaFeaturesEnabled,
    ).toBe(true);
    await user.click(screen.getByRole("button", { name: "Toggle Beta" }));
    expect(screen.queryByText("Comic reader")).toBeNull();
    expect(screen.getByText("Books hub")).toBeTruthy();
    expect(contextMocks.syncedActions.updatePreference).toHaveBeenCalledWith(
      "betaFeaturesEnabled",
      true,
    );
    expect(
      contextMocks.syncedActions.updatePreference,
    ).toHaveBeenLastCalledWith("betaFeaturesEnabled", false);
    view.unmount();
    const restored = renderHook(() => useGlobalState(), { wrapper });
    expect(restored.result.current.state.settings.betaFeaturesEnabled).toBe(
      false,
    );
  });

  it.each([true, false, "true", null])(
    "normalizes saved Beta preference %s",
    (value) => {
      localStorage.setItem(
        "user_settings",
        JSON.stringify({ betaFeaturesEnabled: value }),
      );
      const { result } = renderHook(() => useGlobalState(), { wrapper });
      expect(result.current.state.settings.betaFeaturesEnabled).toBe(
        value === true,
      );
    },
  );

  it("hydrates syncable preferences from the synced snapshot", async () => {
    contextMocks.syncedData.preferences = {
      ...contextMocks.syncedData.preferences,
      betaFeaturesEnabled: true,
    } as typeof contextMocks.syncedData.preferences;
    const { result } = renderHook(() => useGlobalState(), { wrapper });

    await waitFor(() => {
      expect(result.current.state.settings.betaFeaturesEnabled).toBe(true);
      expect(result.current.state.settings.theme).toBe("dark");
      expect(result.current.state.settings.uiLocalePreference).toBe("en-US");
      expect(result.current.state.settings.autoPronounce).toBe(false);
      expect(result.current.state.settings.contextualLookupMaxTurns).toBe(4);
      expect(document.documentElement.dataset.theme).toBe("dark");
    });
  });

  it("hydrates an absent dictionary selection idempotently with fresh account profiles", async () => {
    localStorage.setItem(
      "user_settings",
      JSON.stringify({
        enabledDictionarySourceIds: ["previous-account-source"],
        enabledDictionarySourceSelectionExplicit: true,
      }),
    );
    let profileReads = 0;
    contextMocks.readActiveAccount.mockImplementation(() => {
      // Production reads deserialize a fresh profile. Bound a regression so a
      // passive-effect loop fails instead of hanging the test process.
      if (++profileReads > 100)
        throw new Error("preference hydration render loop");
      return { ...contextMocks.activeAccount };
    });
    const { result, rerender } = renderHook(() => useGlobalState(), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.state.settings.enabledDictionarySourceIds).toEqual(
        [],
      );
      expect(
        result.current.state.settings.enabledDictionarySourceSelectionExplicit,
      ).toBe(false);
    });
    const settledSettings = result.current.state.settings;
    rerender();
    expect(result.current.state.settings).toBe(settledSettings);
  });

  it("routes system theme updates while applying the resolved theme", async () => {
    const { result } = renderHook(() => useGlobalState(), { wrapper });

    await act(async () => {
      result.current.actions.updateSetting("theme", "system");
    });

    expect(contextMocks.syncedActions.updatePreference).toHaveBeenCalledWith(
      "theme",
      "system",
    );
    expect(result.current.state.settings.theme).toBe("system");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("routes UI locale updates to synced preferences", async () => {
    const { result } = renderHook(() => useGlobalState(), { wrapper });

    await act(async () => {
      result.current.actions.updateSetting("uiLocalePreference", "zh-CN");
    });

    expect(contextMocks.syncedActions.updatePreference).toHaveBeenCalledWith(
      "uiLocalePreference",
      "zh-CN",
    );
    expect(result.current.state.settings.uiLocalePreference).toBe("zh-CN");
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

  it.each([false, true])(
    "uses the current preference dispatcher before settings change (switch account: %s)",
    async (switchAccount) => {
      const { result, rerender } = renderHook(() => useGlobalState(), {
        wrapper,
      });
      await waitFor(() => {
        expect(result.current.state.settings.autoPronounce).toBe(false);
      });
      const previousDispatcher = contextMocks.syncedActions.updatePreference;
      previousDispatcher.mockClear();
      contextMocks.syncedActions = {
        updatePreference: vi.fn(),
        updatePreferences: vi.fn(),
        refreshPreferences: vi.fn(),
      };
      if (switchAccount) {
        contextMocks.activeAccount = {
          id: "account-2",
          email: "grace@example.com",
          backendBaseUrl: "https://api.example.com",
        };
      }

      rerender();
      await act(async () => {
        await Promise.resolve();
      });
      await act(async () => {
        result.current.actions.updateSetting("autoPronounce", true);
      });

      expect(previousDispatcher).not.toHaveBeenCalled();
      expect(contextMocks.syncedActions.updatePreference).toHaveBeenCalledWith(
        "autoPronounce",
        true,
      );
      expect(result.current.state.settings.autoPronounce).toBe(true);
    },
  );

  it("normalizes invalid explanation locales against the latest setting", async () => {
    const { result } = renderHook(() => useGlobalState(), { wrapper });
    await act(async () => {
      result.current.actions.updateSetting("explanationLocale", "ja-JP");
    });
    await act(async () => {
      // A persisted/native value can be invalid even though the TS contract is narrow.
      result.current.actions.updateSetting(
        "explanationLocale",
        "invalid" as "ja-JP",
      );
    });
    expect(result.current.state.settings.explanationLocale).toBe("ja-JP");
    expect(
      contextMocks.syncedActions.updatePreference,
    ).toHaveBeenLastCalledWith("explanationLocale", "ja-JP");
  });

  it("routes contextual lookup limit updates to synced preferences", async () => {
    const { result } = renderHook(() => useGlobalState(), { wrapper });

    await act(async () => {
      result.current.actions.updateSetting("contextualLookupMaxTurns", 8);
    });

    expect(contextMocks.syncedActions.updatePreference).toHaveBeenCalledWith(
      "contextualLookupMaxTurns",
      8,
    );
  });

  it("keeps backend override local", async () => {
    const { result } = renderHook(() => useGlobalState(), { wrapper });

    await act(async () => {
      result.current.actions.updateSetting(
        "backendBaseUrl",
        "http://127.0.0.1:8000",
      );
    });

    expect(result.current.state.settings.backendBaseUrl).toBe(
      "http://127.0.0.1:8000",
    );
    expect(
      contextMocks.syncedActions.updatePreference,
    ).not.toHaveBeenCalledWith("backendBaseUrl", expect.anything());
  });

  it("keeps a locally persisted system preference", () => {
    contextMocks.syncedData.hydrated = false;
    localStorage.setItem("user_settings", JSON.stringify({ theme: "system" }));

    const { result } = renderHook(() => useGlobalState(), { wrapper });

    expect(result.current.state.settings.theme).toBe("system");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("uses the system default for unsupported locally persisted values", () => {
    contextMocks.syncedData.hydrated = false;
    localStorage.setItem("user_settings", JSON.stringify({ theme: "auto" }));

    const { result } = renderHook(() => useGlobalState(), { wrapper });

    expect(result.current.state.settings.theme).toBe("system");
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

    expect(contextMocks.patchDesktopSettingsSnapshot).toHaveBeenCalled();
    const saved = contextMocks.patchDesktopSettingsSnapshot.mock.calls.at(
      -1,
    )?.[0] as Record<string, unknown> | undefined;
    expect(saved?.backendBaseUrl).toBeDefined();
    expect(saved?.desktopRuntimeMode).toBeDefined();
    expect(saved?.autoPronounce).toBeUndefined();
    expect(saved?.enabledDictionarySourceIds).toBeUndefined();
    expect(saved?.podcastSpeed).toBeUndefined();
    expect(saved?.realtimeCaptionProvider).toBeUndefined();
  });

  it("does not publish an in-flight response after the account changes", async () => {
    let resolveFirst!: (value: {
      notModified: boolean;
      etag: string | null;
      snapshot: { words: string[]; phrases: string[]; total: number };
    }) => void;
    contextMocks.getActiveWordbookEntries.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const { result, rerender } = renderHook(() => useGlobalState(), {
      wrapper,
    });
    await waitFor(() =>
      expect(contextMocks.getActiveWordbookEntries).toHaveBeenCalledTimes(1),
    );

    contextMocks.activeAccount = {
      id: "account-2",
      email: "grace@example.com",
      backendBaseUrl: "https://api.example.com",
    };
    rerender();
    await waitFor(() =>
      expect(contextMocks.getActiveWordbookEntries).toHaveBeenCalledTimes(2),
    );

    await act(async () => {
      resolveFirst({
        notModified: false,
        etag: 'W/"old"',
        snapshot: { words: ["old-account"], phrases: [], total: 1 },
      });
    });

    expect(result.current.state.settings.activeWordbookWords).toEqual([]);
    expect(
      localStorage.getItem(
        "shared-wordbooks-active-v2:https%3A%2F%2Fapi.example.com:account-2",
      ),
    ).not.toContain("old-account");
  });
});
