import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import { Platform } from "react-native";

import { renderWithProviders } from "../../test/renderWithProviders";
import {
  ExpoSettingsCheckbox,
  ExpoSettingsPicker,
  ExpoSettingsSwitch,
} from "./ExpoSettingsControls";
import { colorTokens } from "../../styles/tokens";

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
  setActiveWordbooks: vi.fn(),
  listSources: vi.fn(),
  getMedia3PodcastPlaybackCacheInfo: vi.fn(),
  setTtsRate: vi.fn(),
  setAutoPronounce: vi.fn(),
  setPodcastKeymapMode: vi.fn(),
}));

const expoUiMockState = vi.hoisted(() => ({
  hostStyles: [] as unknown[],
  pickerStyles: [] as unknown[],
  pickerItemMounts: new Map<string, number>(),
  segmentedControlProps: [] as {
    values?: string[];
    selectedIndex?: number;
    style?: unknown;
    onValueChange?: (value: string) => void;
  }[],
  checkboxProps: [] as {
    disabled?: boolean;
    label?: string;
    modifiers?: unknown[];
    value?: boolean;
    onValueChange?: (value: boolean) => void;
  }[],
  composeCheckboxProps: [] as {
    colors?: Record<string, unknown>;
    enabled?: boolean;
    modifiers?: unknown[];
    value?: boolean;
    onCheckedChange?: (value: boolean) => void;
  }[],
  composeSwitchProps: [] as {
    colors?: Record<string, unknown>;
    enabled?: boolean;
    modifiers?: unknown[];
    value?: boolean;
    onCheckedChange?: (value: boolean) => void;
  }[],
  switchProps: [] as {
    disabled?: boolean;
    modifiers?: unknown[];
    value?: boolean;
    onValueChange?: (value: boolean) => void;
  }[],
}));

const storeMockState = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  settings: {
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
    activeWordbookWords: [] as string[],
    backendOverrideEnabled: false,
    backendBaseUrl: "",
    realtimeCaptionProvider: "backend_default",
    enabledDictionarySourceIds: [] as string[],
  },
}));

const notifySettingsListeners = () => {
  for (const listener of storeMockState.listeners) listener();
};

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

vi.mock("@expo/ui", async () => {
  const { Text, View } = await import("react-native");

  const Host = ({
    children,
    style,
  }: {
    children?: React.ReactNode;
    style?: unknown;
  }) => {
    expoUiMockState.hostStyles.push(style);
    return <View>{children}</View>;
  };
  const Switch = ({
    disabled,
    modifiers,
    onValueChange,
    value,
  }: {
    disabled?: boolean;
    modifiers?: unknown[];
    onValueChange?: (value: boolean) => void;
    value: boolean;
  }) => {
    expoUiMockState.switchProps.push({ disabled, modifiers, onValueChange, value });
    return (
      <Text accessibilityRole="switch" onPress={() => onValueChange?.(!value)}>
        {value ? "On" : "Off"}
      </Text>
    );
  };

  const Checkbox = ({
    disabled,
    label,
    modifiers,
    onValueChange,
    value,
  }: {
    disabled?: boolean;
    label?: string;
    modifiers?: unknown[];
    onValueChange?: (value: boolean) => void;
    value: boolean;
  }) => {
    expoUiMockState.checkboxProps.push({ disabled, label, modifiers, onValueChange, value });
    return (
      <Text accessibilityRole="checkbox" onPress={() => onValueChange?.(!value)}>
        {label ?? (value ? "Checked" : "Unchecked")}
      </Text>
    );
  };

  return { Checkbox, Host, Switch };
});

vi.mock("@expo/ui/jetpack-compose", async () => {
  const { Text } = await import("react-native");

  const Checkbox = ({
    colors,
    enabled,
    modifiers,
    onCheckedChange,
    value,
  }: {
    colors?: Record<string, unknown>;
    enabled?: boolean;
    modifiers?: unknown[];
    onCheckedChange?: (value: boolean) => void;
    value: boolean;
  }) => {
    expoUiMockState.composeCheckboxProps.push({ colors, enabled, modifiers, onCheckedChange, value });
    return (
      <Text accessibilityRole="checkbox" onPress={() => onCheckedChange?.(!value)}>
        {value ? "Compose Checked" : "Compose Unchecked"}
      </Text>
    );
  };

  const Switch = ({
    colors,
    enabled,
    modifiers,
    onCheckedChange,
    value,
  }: {
    colors?: Record<string, unknown>;
    enabled?: boolean;
    modifiers?: unknown[];
    onCheckedChange?: (value: boolean) => void;
    value: boolean;
  }) => {
    expoUiMockState.composeSwitchProps.push({ colors, enabled, modifiers, onCheckedChange, value });
    return (
      <Text accessibilityRole="switch" onPress={() => onCheckedChange?.(!value)}>
        {value ? "Compose On" : "Compose Off"}
      </Text>
    );
  };

  return { Checkbox, Switch };
});

vi.mock("@expo/ui/jetpack-compose/modifiers", () => ({
  testID: (value: string) => ({ type: "testID", value }),
}));

vi.mock("@expo/ui/swift-ui/modifiers", () => ({
  tint: (color: string) => ({ color, type: "tint" }),
}));

vi.mock("@expo/ui/community/segmented-control", async () => {
  const { Text, View } = await import("react-native");

  const SegmentedControl = ({
    onValueChange,
    selectedIndex,
    style,
    values,
  }: {
    onValueChange?: (value: string) => void;
    selectedIndex?: number;
    style?: unknown;
    values?: string[];
  }) => {
    expoUiMockState.segmentedControlProps.push({
      onValueChange,
      selectedIndex,
      style,
      values,
    });
    return (
      <View>
        {values?.map((value) => (
          <Text
            accessibilityRole="button"
            key={value}
            onPress={() => onValueChange?.(value)}
          >
            {value}
          </Text>
        ))}
      </View>
    );
  };

  return { default: SegmentedControl };
});

vi.mock("@expo/ui/community/picker", async () => {
  const ReactModule = await import("react");
  const { Text, View } = await import("react-native");

  const Picker = ({
    children,
    onValueChange,
    style,
  }: {
    children?: React.ReactNode;
    onValueChange?: (value: string | number) => void;
    style?: unknown;
  }) => (
    <View>
      {expoUiMockState.pickerStyles.push(style) ? null : null}
      {ReactModule.Children.map(children, (child) => {
        if (!ReactModule.isValidElement(child)) return child;
        const props = child.props as { value?: string | number };
        return ReactModule.cloneElement(child, {
          onSelect: () => {
            if (props.value !== undefined) onValueChange?.(props.value);
          },
        } as Partial<typeof props>);
      })}
    </View>
  );
  Picker.Item = ({
    label,
    onSelect,
  }: {
    label: string;
    onSelect?: () => void;
    value: string | number;
  }) => {
    ReactModule.useEffect(() => {
      expoUiMockState.pickerItemMounts.set(
        label,
        (expoUiMockState.pickerItemMounts.get(label) || 0) + 1,
      );
    }, [label]);

    return (
      <Text accessibilityRole="button" onPress={onSelect}>
        {label}
      </Text>
    );
  };

  return { Picker };
});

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
    setActiveWordbooks: settingsMocks.setActiveWordbooks,
  },
}));

vi.mock("@lumoralingo/store", async () => {
  const ReactModule = await import("react");

  const authState = {
    logout: settingsMocks.logout,
    user: { email: "reader@test.com" },
    changePassword: settingsMocks.changePassword,
    isLoading: false,
    refreshUser: settingsMocks.refreshUser,
  };
  const settingsActions = {
    setTtsRate: settingsMocks.setTtsRate,
    setPodcastSpeed: vi.fn(),
    setPodcastProxyPlaybackEnabled: vi.fn(),
    setPodcastKeymapMode: settingsMocks.setPodcastKeymapMode,
    setNotificationsEnabled: vi.fn(),
    setReminderTime: vi.fn(),
    setAutoPronounce: (autoPronounce: boolean) => {
      settingsMocks.setAutoPronounce(autoPronounce);
      storeMockState.settings.autoPronounce = autoPronounce;
      notifySettingsListeners();
    },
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
    useSettingsStore: () => {
      ReactModule.useSyncExternalStore(
        (listener) => {
          storeMockState.listeners.add(listener);
          return () => storeMockState.listeners.delete(listener);
        },
        () => storeMockState.settings,
        () => storeMockState.settings,
      );
      return { ...storeMockState.settings, ...settingsActions };
    },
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
    expoUiMockState.hostStyles = [];
    expoUiMockState.pickerStyles = [];
    expoUiMockState.pickerItemMounts.clear();
    expoUiMockState.segmentedControlProps = [];
    expoUiMockState.checkboxProps = [];
    expoUiMockState.composeCheckboxProps = [];
    expoUiMockState.composeSwitchProps = [];
    expoUiMockState.switchProps = [];
    storeMockState.listeners.clear();
    storeMockState.settings.ttsRate = 1;
    storeMockState.settings.podcastKeymapMode = "default";
    storeMockState.settings.autoPronounce = false;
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

  it("shows saved accounts without waiting for remote settings refreshes", async () => {
    const wordbooks = deferred<{ items: unknown[] }>();
    const activeWords = deferred<{ words: string[] }>();
    const sources = deferred<{ items: unknown[] }>();

    settingsMocks.getWordbooks.mockReturnValue(wordbooks.promise);
    settingsMocks.getActiveWordbookWords.mockReturnValue(activeWords.promise);
    settingsMocks.listSources.mockReturnValue(sources.promise);
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: "acct_1",
      migratedLegacy: true,
      accounts: [
        {
          id: "acct_1",
          email: "reader@test.com",
          backendBaseUrl: "http://127.0.0.1:8000",
          status: "active",
          createdAt: "2026-06-30T00:00:00.000Z",
          lastUsedAt: "2026-06-30T00:00:00.000Z",
        },
      ],
      tokensByAccountId: {},
    });

    renderWithProviders(<SettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("reader@test.com")).toBeTruthy();
    });

    expect(screen.queryByText("Loading saved accounts...")).toBeNull();

    await act(async () => {
      wordbooks.resolve({ items: [] });
      activeWords.resolve({ words: [] });
      sources.resolve({ items: [] });
    });
  });

  it("updates TTS speed from the native picker options", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    renderWithProviders(<SettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("TTS Speed")).toBeTruthy();
    });

    fireEvent.press(screen.getAllByText("1x")[0]);
    fireEvent.press(screen.getAllByText("1.25x")[0]);

    expect(settingsMocks.setTtsRate).toHaveBeenCalledWith(1.25);
  });

  it("keeps native picker containers within the settings row width", () => {
    render(
      <ExpoSettingsPicker
        onValueChange={settingsMocks.setTtsRate}
        options={[
          { label: "1x", value: 1 },
          { label: "1.25x", value: 1.25 },
        ]}
        value={1}
      />,
    );

    expect(expoUiMockState.pickerStyles).toContainEqual(
      expect.arrayContaining([expect.objectContaining({ maxWidth: "100%" })]),
    );
  });

  it("uses neutral active colors for settings native controls", () => {
    render(
      <>
        <ExpoSettingsSwitch value={true} onValueChange={vi.fn()} />
        <ExpoSettingsCheckbox value={true} onValueChange={vi.fn()} />
      </>,
    );

    expect(expoUiMockState.switchProps.at(-1)?.modifiers).toContainEqual(
      expect.objectContaining({ color: colorTokens.text.primary, type: "tint" }),
    );
    expect(expoUiMockState.checkboxProps.at(-1)?.modifiers).toContainEqual(
      expect.objectContaining({ color: colorTokens.text.primary, type: "tint" }),
    );
  });

  it("uses neutral active colors for android settings native controls", () => {
    const originalPlatform = Platform.OS;
    Object.defineProperty(Platform, "OS", {
      configurable: true,
      value: "android",
    });

    try {
      render(
        <>
          <ExpoSettingsSwitch value={true} onValueChange={vi.fn()} />
          <ExpoSettingsCheckbox value={true} onValueChange={vi.fn()} />
        </>,
      );

      expect(expoUiMockState.composeSwitchProps.at(-1)?.colors).toEqual(
        expect.objectContaining({
          checkedTrackColor: colorTokens.text.primary,
          checkedThumbColor: colorTokens.surface.canvas,
        }),
      );
      expect(expoUiMockState.composeCheckboxProps.at(-1)?.colors).toEqual(
        expect.objectContaining({
          checkedColor: colorTokens.text.primary,
          checkmarkColor: colorTokens.surface.canvas,
        }),
      );
    } finally {
      Object.defineProperty(Platform, "OS", {
        configurable: true,
        value: originalPlatform,
      });
    }
  });

  it("does not remount picker rows when toggling a switch", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    renderWithProviders(<SettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("TTS Speed")).toBeTruthy();
    });

    const initialMounts = expoUiMockState.pickerItemMounts.get("1.25x");

    fireEvent.press(screen.getAllByRole("switch")[0]);

    await waitFor(() => {
      expect(settingsMocks.setAutoPronounce).toHaveBeenCalledWith(true);
    });

    expect(expoUiMockState.pickerItemMounts.get("1.25x")).toBe(initialMounts);
  });

  it("updates podcast shortcut mode from the native segmented control", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    renderWithProviders(<SettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("Podcast Shortcut Mode")).toBeTruthy();
    });

    fireEvent.press(screen.getByText("Vim"));

    expect(settingsMocks.setPodcastKeymapMode).toHaveBeenCalledWith("vim");
    expect(expoUiMockState.segmentedControlProps[0]?.values).toEqual([
      "Standard",
      "Vim",
    ]);
    expect(expoUiMockState.segmentedControlProps[0]?.style).toEqual(
      expect.objectContaining({ width: "100%" }),
    );
  });

  it("toggles a wordbook from the native checkbox without waiting for refresh", async () => {
    const activeWordbooks = deferred<unknown>();
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
    settingsMocks.getWordbooks.mockResolvedValue({
      items: [{ id: 1, name: "Travel", word_count: 12, is_active: false }],
    });
    settingsMocks.setActiveWordbooks.mockReturnValue(activeWordbooks.promise);

    renderWithProviders(<SettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("Travel")).toBeTruthy();
    });

    fireEvent.press(screen.getByRole("checkbox"));

    expect(settingsMocks.setActiveWordbooks).toHaveBeenCalledWith([1]);
    expect(expoUiMockState.checkboxProps.at(-1)?.value).toBe(true);
    expect(expoUiMockState.checkboxProps.at(-1)?.disabled).toBeFalsy();
    expect(screen.queryByText(/Import a txt\/csv word list/)).toBeNull();
    expect(screen.queryByText(/active wordbook/i)).toBeNull();
    expect(screen.queryByText(/active in highlights/i)).toBeNull();

    await act(async () => {
      activeWordbooks.resolve({});
    });

    expect(expoUiMockState.checkboxProps.at(-1)?.disabled).toBeFalsy();
    expect(screen.queryByText("Active wordbooks updated.")).toBeNull();
  });
});
