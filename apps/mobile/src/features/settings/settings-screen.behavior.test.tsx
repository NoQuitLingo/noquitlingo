import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../test/renderWithProviders";

const settingsMocks = vi.hoisted(() => ({
  logout: vi.fn(),
  refreshUser: vi.fn(),
  changePassword: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  readMobileAccountRegistry: vi.fn(),
  activateMobileAccountById: vi.fn(),
  removeMobileAccountById: vi.fn(),
  getWordbooks: vi.fn(),
  getActiveWordbookWords: vi.fn(),
  listSources: vi.fn(),
  getMedia3PodcastPlaybackCacheInfo: vi.fn(),
}));

vi.mock("expo-router", () => ({
  useRouter: () => ({
    push: settingsMocks.push,
    replace: settingsMocks.replace,
  }),
}));

vi.mock("expo-document-picker", () => ({
  getDocumentAsync: vi.fn(),
}));

vi.mock("lucide-react-native", () => ({
  ArrowLeftRight: () => null,
  Bell: () => null,
  BookOpen: () => null,
  Check: () => null,
  ChevronRight: () => null,
  Clock: () => null,
  Cloud: () => null,
  Gauge: () => null,
  Key: () => null,
  LogOut: () => null,
  Plus: () => null,
  RefreshCw: () => null,
  Trash2: () => null,
  Upload: () => null,
  Volume2: () => null,
  X: () => null,
}));

vi.mock("@lumoralingo/api", () => ({
  dictionaryApi: {
    listSources: settingsMocks.listSources,
  },
  userSettingsApi: {
    createWordbook: vi.fn(),
    deleteWordbook: vi.fn(),
    getActiveWordbookWords: settingsMocks.getActiveWordbookWords,
    getWordbooks: settingsMocks.getWordbooks,
    importWordsToWordbook: vi.fn(),
    setActiveWordbooks: vi.fn(),
  },
}));

vi.mock("@lumoralingo/store", () => {
  const authState = {
    logout: settingsMocks.logout,
    user: { email: "reader@test.com" },
    changePassword: settingsMocks.changePassword,
    isLoading: false,
    refreshUser: settingsMocks.refreshUser,
  };
  const settingsState = {
    ttsRate: 1,
    podcastSpeed: 1,
    podcastProxyPlaybackEnabled: false,
    podcastKeymapMode: "default",
    notificationsEnabled: false,
    reminderTime: "09:00",
    autoPronounce: false,
    autoAddLookupToReview: false,
    markerModePrefetchExplanation: false,
    focusListeningQuickMarkEnabled: false,
    focusListeningTranscriptRevealOnDemand: false,
    activeWordbookWords: [],
    backendOverrideEnabled: false,
    backendBaseUrl: "",
    realtimeCaptionProvider: "backend_default",
    enabledDictionarySourceIds: [],
    setTtsRate: vi.fn(),
    setPodcastSpeed: vi.fn(),
    setPodcastProxyPlaybackEnabled: vi.fn(),
    setPodcastKeymapMode: vi.fn(),
    setNotificationsEnabled: vi.fn(),
    setReminderTime: vi.fn(),
    setAutoPronounce: vi.fn(),
    setAutoAddLookupToReview: vi.fn(),
    setMarkerModePrefetchExplanation: vi.fn(),
    setFocusListeningQuickMarkEnabled: vi.fn(),
    setFocusListeningTranscriptRevealOnDemand: vi.fn(),
    setActiveWordbookWords: vi.fn(),
    setBackendOverrideEnabled: vi.fn(),
    setBackendBaseUrl: vi.fn(),
    setRealtimeCaptionProvider: vi.fn(),
  };

  return {
    useAuthStore: () => authState,
    useSettingsStore: () => settingsState,
  };
});

vi.mock("../../../src/lib/platform-init", () => ({
  activateMobileAccountById: settingsMocks.activateMobileAccountById,
  readMobileAccountRegistry: settingsMocks.readMobileAccountRegistry,
  removeMobileAccountById: settingsMocks.removeMobileAccountById,
}));

vi.mock("../../../src/features/podcast/media3Audio", () => ({
  clearMedia3PodcastPlaybackCache: vi.fn(),
  getMedia3PodcastPlaybackCacheInfo:
    settingsMocks.getMedia3PodcastPlaybackCacheInfo,
}));

vi.mock("../../../src/lib/dictionarySourcePreferences", () => ({
  setDictionarySourcePreferenceIds: vi.fn(),
  useDictionarySourcePreferenceIds: () => [],
}));

vi.mock("../../../src/services/NotificationService", () => ({
  notificationService: {
    syncDailyReminder: vi.fn(() => Promise.resolve(true)),
  },
}));

vi.mock("../../../src/features/settings/DictionarySourceSettingsSection", () => ({
  DictionarySourceSettingsSection: () => null,
}));

vi.mock("../../../src/features/settings/DesignSystemSettingsRow", () => ({
  DesignSystemSettingsRow: () => null,
}));

import SettingsScreen from "../../../app/settings";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("SettingsScreen saved accounts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settingsMocks.getWordbooks.mockResolvedValue({ items: [] });
    settingsMocks.getActiveWordbookWords.mockResolvedValue({ words: [] });
    settingsMocks.listSources.mockResolvedValue({ items: [] });
    settingsMocks.getMedia3PodcastPlaybackCacheInfo.mockResolvedValue({
      available: false,
      maxSizeBytes: 0,
      sizeBytes: 0,
    });
  });

  it("does not show the empty saved accounts state while accounts are loading", async () => {
    const registry = deferred<{
      version: number;
      activeAccountId: string | null;
      migratedLegacy: boolean;
      accounts: unknown[];
      tokensByAccountId: Record<string, unknown>;
    }>();
    settingsMocks.readMobileAccountRegistry.mockReturnValue(registry.promise);

    renderWithProviders(<SettingsScreen />);

    await waitFor(() => {
      expect(settingsMocks.readMobileAccountRegistry).toHaveBeenCalled();
    });

    expect(screen.queryByText("No saved accounts on this device.")).toBeNull();
  });
});
