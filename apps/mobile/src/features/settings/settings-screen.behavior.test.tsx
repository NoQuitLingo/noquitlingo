import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import { Platform, StyleSheet } from "react-native";
import type { UiLocalePreference } from "@lumoralingo/i18n";
import type { ExplanationLocale } from "@lumoralingo/shared";

import { renderWithProviders } from "../../test/renderWithProviders";
import {
  ExpoSettingsCheckbox,
  ExpoSettingsPicker,
  ExpoSettingsSwitch,
} from "./ExpoSettingsControls";
import { colorTokensByTheme } from "../../styles/tokens";

const settingsMocks = vi.hoisted(() => ({
  expoFileUris: [] as string[],
  logout: vi.fn(),
  refreshUser: vi.fn(),
  detachActiveWordbookSnapshot: vi.fn(),
  setActiveWordbookWords: vi.fn(),
  setActiveWordbookPhrases: vi.fn(),
  requestMediaLibraryPermissionsAsync: vi.fn(),
  launchImageLibraryAsync: vi.fn(),
  uploadAvatar: vi.fn(),
  changePassword: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  readMobileAccountRegistry: vi.fn(),
  activateMobileAccountById: vi.fn(),
  removeMobileAccountById: vi.fn(),
  deleteWordbook: vi.fn(),
  getWordbooks: vi.fn(),
  getActiveWordbookEntries: vi.fn(),
  setWordbookActive: vi.fn(),
  listSources: vi.fn(),
  getMedia3PodcastPlaybackCacheInfo: vi.fn(),
  setTheme: vi.fn(),
  setUiLocalePreference: vi.fn(),
  setExplanationLocale: vi.fn(),
  setTtsRate: vi.fn(),
  setAutoPronounce: vi.fn(),
  setReadingWordWiseIncludeUnhighlightedCollocations: vi.fn(),
  setEnabledDictionarySourceIds: vi.fn(),
  setContextualLookupMaxTurns: vi.fn(),
  setCollocationDisplayLevel: vi.fn(),
  setPodcastKeymapMode: vi.fn(),
  dictionarySectionProps: null as null | {
    enabledDictionarySourceIds: string[];
    onSetEnabledDictionarySourceIds: (
      sourceIds: string[],
    ) => Promise<void> | void;
  },
  confirmNativeDialog: vi.fn(),
  showNativeAlert: vi.fn(),
  showNativeNotice: vi.fn(),
}));

// The cache panel has real cache-owner/confirmation coverage in its Jest suite.
// These settings/control cases do not own SQLite or API mutation subscriptions.
vi.mock("./ClientCacheSettingsPanel", () => ({
  ClientCacheSettingsPanel: () => null,
}));

const focusEffects = vi.hoisted(() => ({
  callbacks: [] as Array<() => void | (() => void)>,
}));

vi.mock("../../components/ui/nativeDialog", () => ({
  confirmNativeDialog: settingsMocks.confirmNativeDialog,
  showNativeAlert: settingsMocks.showNativeAlert,
}));

vi.mock("../../components/ui/nativeNotice", () => ({
  showNativeNotice: settingsMocks.showNativeNotice,
}));

const expoUiMockState = vi.hoisted(() => ({
  hostStyles: [] as unknown[],
  pickerStyles: [] as unknown[],
  pickerItemStyles: [] as unknown[],
  swiftUIMenuProps: [] as {
    label?: React.ReactElement;
    modifiers?: unknown[];
  }[],
  swiftUIPickerProps: [] as {
    label?: string;
    selection?: string | number;
    modifiers?: unknown[];
  }[],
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
  composeDropdownMenuProps: [] as {
    containerColor?: unknown;
    expanded?: boolean;
    modifiers?: unknown[];
  }[],
  composeTextFieldProps: [] as {
    colors?: Record<string, unknown>;
    enabled?: boolean;
    modifiers?: unknown[];
  }[],
  switchProps: [] as {
    label?: string;
    disabled?: boolean;
    modifiers?: unknown[];
    value?: boolean;
    onValueChange?: (value: boolean) => void;
  }[],
  menuActions: [] as unknown[],
}));

const storeMockState = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  settings: {
    theme: "system" as "system" | "light" | "dark",
    uiLocalePreference: "system" as UiLocalePreference,
    explanationLocale: "en-US" as ExplanationLocale,
    ttsRate: 1,
    podcastSpeed: 1,
    podcastProxyPlaybackEnabled: false,
    podcastKeymapMode: "default",
    notificationsEnabled: false,
    reminderTime: "09:00",
    betaFeaturesEnabled: false,
    autoPronounce: false,
    markerModePrefetchExplanation: false,
    readingWordWiseEnabled: false,
    readingWordWiseIncludeUnhighlightedCollocations: false,
    collocationDisplayLevel: "core" as "basic" | "core" | "full",
    focusListeningQuickMarkEnabled: false,
    focusListeningTranscriptRevealOnDemand: false,
    unclearMarkAutoReplayCount: 2,
    unclearMarkRevealContextOnFinalReplay: true,
    activeWordbookWords: [] as string[],
    backendOverrideEnabled: false,
    backendBaseUrl: "",
    enabledDictionarySourceIds: [] as string[],
    contextualLookupMaxTurns: 10,
  },
}));

const notifySettingsListeners = () => {
  for (const listener of storeMockState.listeners) listener();
};

const flushMicrotasks = async () => {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
};

vi.mock("expo-router", () => ({
  useFocusEffect: (callback: () => void | (() => void)) => {
    focusEffects.callbacks.push(callback);
  },
  useRouter: () => ({
    back: vi.fn(),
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
  Camera: () => null,
  Check: () => null,
  ChevronLeft: () => null,
  ChevronRight: () => null,
  Clock: () => null,
  Cloud: () => null,
  Database: () => null,
  Gauge: () => null,
  Key: () => null,
  ListChecks: () => null,
  LogOut: () => null,
  Languages: () => null,
  Plus: () => null,
  Palette: () => null,
  RefreshCw: () => null,
  Trash2: () => null,
  Upload: () => null,
  User: () => null,
  FlaskConical: () => null,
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
    label,
    disabled,
    modifiers,
    onValueChange,
    value,
    testID,
  }: {
    label?: string;
    disabled?: boolean;
    modifiers?: unknown[];
    onValueChange?: (value: boolean) => void;
    value: boolean;
    testID?: string;
  }) => {
    expoUiMockState.switchProps.push({
      label,
      disabled,
      modifiers,
      onValueChange,
      value,
    });
    return (
      <Text
        testID={testID}
        accessibilityRole="switch"
        accessibilityLabel={label}
        onPress={() => onValueChange?.(!value)}
      >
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
    expoUiMockState.checkboxProps.push({
      disabled,
      label,
      modifiers,
      onValueChange,
      value,
    });
    return (
      <Text
        accessibilityRole="checkbox"
        onPress={() => onValueChange?.(!value)}
      >
        {label ?? (value ? "Checked" : "Unchecked")}
      </Text>
    );
  };

  return { Checkbox, Host, Switch };
});

vi.mock("@expo/ui/jetpack-compose", async () => {
  const { Text, View } = await import("react-native");

  const Host = ({ children }: { children?: React.ReactNode }) => (
    <View>{children}</View>
  );

  const ExposedDropdownMenuBox = ({
    children,
  }: {
    children?: React.ReactNode;
  }) => <View>{children}</View>;

  const ExposedDropdownMenu = ({
    children,
    containerColor,
    expanded,
    modifiers,
  }: {
    children?: React.ReactNode;
    containerColor?: unknown;
    expanded?: boolean;
    modifiers?: unknown[];
  }) => {
    expoUiMockState.composeDropdownMenuProps.push({
      containerColor,
      expanded,
      modifiers,
    });
    return <View>{children}</View>;
  };

  const TextField = ({
    colors,
    enabled,
    modifiers,
  }: {
    colors?: Record<string, unknown>;
    enabled?: boolean;
    modifiers?: unknown[];
  }) => {
    expoUiMockState.composeTextFieldProps.push({ colors, enabled, modifiers });
    return <Text>Compose TextField</Text>;
  };

  const ComposeText = ({
    children,
    color,
  }: {
    children?: React.ReactNode;
    color?: string;
  }) => <Text style={{ color }}>{children}</Text>;

  const DropdownMenuItem = ({
    children,
    elementColors,
    onClick,
  }: {
    children?: React.ReactNode;
    elementColors?: Record<string, unknown>;
    onClick?: () => void;
  }) => (
    <Text accessibilityRole="button" onPress={onClick}>
      {elementColors?.textColor ? null : null}
      {children}
    </Text>
  );

  DropdownMenuItem.Text = ({ children }: { children?: React.ReactNode }) => (
    <>{children}</>
  );

  const useNativeState = <T,>(initialValue: T) => ({
    set: vi.fn(),
    value: initialValue,
  });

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
    expoUiMockState.composeCheckboxProps.push({
      colors,
      enabled,
      modifiers,
      onCheckedChange,
      value,
    });
    return (
      <Text
        accessibilityRole="checkbox"
        onPress={() => onCheckedChange?.(!value)}
      >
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
    expoUiMockState.composeSwitchProps.push({
      colors,
      enabled,
      modifiers,
      onCheckedChange,
      value,
    });
    return (
      <Text
        accessibilityRole="switch"
        onPress={() => onCheckedChange?.(!value)}
      >
        {value ? "Compose On" : "Compose Off"}
      </Text>
    );
  };

  return {
    Checkbox,
    DropdownMenuItem,
    ExposedDropdownMenu,
    ExposedDropdownMenuBox,
    Host,
    Switch,
    Text: ComposeText,
    TextField,
    useNativeState,
  };
});

vi.mock("@expo/ui/jetpack-compose/modifiers", () => ({
  menuAnchor: () => ({ type: "menuAnchor" }),
  testID: (value: string) => ({ type: "testID", value }),
  width: (value: number) => ({ type: "width", value }),
}));

vi.mock("expo-image-picker", () => ({
  requestMediaLibraryPermissionsAsync:
    settingsMocks.requestMediaLibraryPermissionsAsync,
  launchImageLibraryAsync: settingsMocks.launchImageLibraryAsync,
}));

vi.mock("expo-file-system/legacy", () => ({
  getInfoAsync: vi.fn(),
}));

vi.mock("expo-file-system", () => ({
  File: class MockExpoFile {
    readonly name = "avatar.jpg";
    readonly type = "image/jpeg";

    constructor(readonly uri: string) {
      settingsMocks.expoFileUris.push(uri);
    }

    async bytes() {
      return new Uint8Array([255, 216, 255]);
    }
  },
}));

vi.mock("@expo/ui/swift-ui/modifiers", () => ({
  accessibilityLabel: (label: string) => ({
    label,
    type: "accessibilityLabel",
  }),
  disabled: (value: boolean) => ({ value, type: "disabled" }),
  labelsHidden: () => ({ type: "labelsHidden" }),
  font: (value: unknown) => ({ value, type: "font" }),
  frame: (value: unknown) => ({ value, type: "frame" }),
  lineLimit: (limit: number) => ({ limit, type: "lineLimit" }),
  pickerStyle: (style: string) => ({ style, type: "pickerStyle" }),
  tag: (value: string | number) => ({ tag: value, type: "tag" }),
  tint: (color: string) => ({ color, type: "tint" }),
}));

vi.mock("@expo/ui/swift-ui", async () => {
  const ReactModule = await import("react");
  const { Text, View } = await import("react-native");
  type OptionProps = {
    children?: React.ReactNode;
    modifiers?: { type: string; tag?: string | number }[];
    onSelect?: () => void;
  };
  const Picker = ({
    children,
    label,
    selection,
    modifiers,
    onSelectionChange,
    testID,
  }: {
    children?: React.ReactNode;
    label?: string;
    selection?: string | number;
    modifiers?: { type: string; value?: boolean }[];
    onSelectionChange?: (value: string | number) => void;
    testID?: string;
  }) => {
    expoUiMockState.swiftUIPickerProps.push({ label, selection, modifiers });
    const disabled = modifiers?.some(
      (modifier) => modifier.type === "disabled" && modifier.value,
    );
    return (
      <View testID={testID}>
        <Text
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ disabled }}
        />
        {ReactModule.Children.map(children, (child) => {
          if (!ReactModule.isValidElement<OptionProps>(child)) return child;
          const value = child.props.modifiers?.find(
            (modifier) => modifier.type === "tag",
          )?.tag;
          return ReactModule.cloneElement(child, {
            onSelect: () => {
              if (!disabled && value !== undefined) onSelectionChange?.(value);
            },
          });
        })}
      </View>
    );
  };
  const SwiftUIText = ({ children, onSelect }: OptionProps) => {
    const label = String(children);
    ReactModule.useEffect(() => {
      expoUiMockState.pickerItemMounts.set(
        label,
        (expoUiMockState.pickerItemMounts.get(label) || 0) + 1,
      );
    }, [label]);
    return (
      <Text accessibilityRole="button" onPress={onSelect}>
        {children}
      </Text>
    );
  };
  const Menu = ({
    label,
    modifiers,
    children,
    testID,
  }: {
    label?: React.ReactElement;
    modifiers?: unknown[];
    children?: React.ReactNode;
    testID?: string;
  }) => {
    expoUiMockState.swiftUIMenuProps.push({ label, modifiers });
    return <View testID={testID}>{children}</View>;
  };
  return { Menu, Picker, Text: SwiftUIText };
});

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
    testID,
  }: {
    children?: React.ReactNode;
    onValueChange?: (value: string | number) => void;
    style?: unknown;
    testID?: string;
  }) => (
    <View testID={testID}>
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
    style,
  }: {
    label: string;
    onSelect?: () => void;
    style?: unknown;
    value: string | number;
  }) => {
    expoUiMockState.pickerItemStyles.push(style);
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

vi.mock("@expo/ui/community/menu", async () => {
  const ReactModule = await import("react");
  const { Text, TouchableOpacity, View } = await import("react-native");

  type MenuAction = {
    id?: string;
    title: string;
    subactions?: MenuAction[];
  };

  const renderAction = (
    action: MenuAction,
    onPressAction?: (event: { nativeEvent: { event: string } }) => void,
  ): React.ReactNode => (
    <ReactModule.Fragment key={action.id ?? action.title}>
      <Text
        accessibilityRole="button"
        onPress={() =>
          onPressAction?.({ nativeEvent: { event: action.id ?? action.title } })
        }
      >
        {action.title}
      </Text>
      {action.subactions?.map((subaction) =>
        renderAction(subaction, onPressAction),
      )}
    </ReactModule.Fragment>
  );

  const MenuView = ({
    actions,
    children,
    onPressAction,
    testID,
  }: {
    actions: MenuAction[];
    children?: React.ReactNode;
    onPressAction?: (event: { nativeEvent: { event: string } }) => void;
    testID?: string;
  }) => {
    const [open, setOpen] = ReactModule.useState(false);
    expoUiMockState.menuActions.push(actions);
    return (
      <View>
        <TouchableOpacity
          accessibilityLabel={testID}
          onPress={() => setOpen(true)}
          testID={testID}
        >
          {children}
        </TouchableOpacity>
        {open ? (
          <View>
            {actions.map((action) => renderAction(action, onPressAction))}
          </View>
        ) : null}
      </View>
    );
  };

  return { default: MenuView, MenuView };
});

vi.mock("@lumoralingo/api", () => ({
  authService: {
    uploadAvatar: settingsMocks.uploadAvatar,
  },
  dictionaryApi: {
    listSources: settingsMocks.listSources,
  },
  userSettingsApi: {
    deleteWordbook: settingsMocks.deleteWordbook,
    getActiveWordbookEntries: settingsMocks.getActiveWordbookEntries,
    getWordbooks: settingsMocks.getWordbooks,
    importWordbook: vi.fn(),
    setWordbookActive: settingsMocks.setWordbookActive,
  },
  MAX_AVATAR_FILE_BYTES: 5 * 1024 * 1024,
}));

vi.mock("../../lib/activeWordbookSnapshot", () => ({
  detachActiveWordbookSnapshot: settingsMocks.detachActiveWordbookSnapshot,
  refreshActiveWordbookSnapshot: () => settingsMocks.getActiveWordbookEntries(),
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
    setTheme: (theme: "system" | "light" | "dark") => {
      settingsMocks.setTheme(theme);
      storeMockState.settings.theme = theme;
      notifySettingsListeners();
    },
    setUiLocalePreference: (uiLocalePreference: UiLocalePreference) => {
      settingsMocks.setUiLocalePreference(uiLocalePreference);
      storeMockState.settings.uiLocalePreference = uiLocalePreference;
      notifySettingsListeners();
    },
    setExplanationLocale: (explanationLocale: ExplanationLocale) => {
      settingsMocks.setExplanationLocale(explanationLocale);
      storeMockState.settings.explanationLocale = explanationLocale;
      notifySettingsListeners();
    },
    setTtsRate: settingsMocks.setTtsRate,
    setPodcastSpeed: vi.fn(),
    setPodcastProxyPlaybackEnabled: vi.fn(),
    setPodcastKeymapMode: settingsMocks.setPodcastKeymapMode,
    setNotificationsEnabled: vi.fn(),
    setReminderTime: vi.fn(),
    setBetaFeaturesEnabled: (betaFeaturesEnabled: boolean) => {
      storeMockState.settings = {
        ...storeMockState.settings,
        betaFeaturesEnabled,
      };
      notifySettingsListeners();
    },
    setAutoPronounce: (autoPronounce: boolean) => {
      settingsMocks.setAutoPronounce(autoPronounce);
      storeMockState.settings.autoPronounce = autoPronounce;
      notifySettingsListeners();
    },
    setMarkerModePrefetchExplanation: vi.fn(),
    setReadingWordWiseEnabled: vi.fn(),
    setReadingWordWiseIncludeUnhighlightedCollocations: (value: boolean) => {
      settingsMocks.setReadingWordWiseIncludeUnhighlightedCollocations(value);
      storeMockState.settings = {
        ...storeMockState.settings,
        readingWordWiseIncludeUnhighlightedCollocations: value,
      };
      notifySettingsListeners();
    },
    setCollocationDisplayLevel: (
      collocationDisplayLevel: "basic" | "core" | "full",
    ) => {
      settingsMocks.setCollocationDisplayLevel(collocationDisplayLevel);
      storeMockState.settings.collocationDisplayLevel = collocationDisplayLevel;
      notifySettingsListeners();
    },
    setFocusListeningQuickMarkEnabled: vi.fn(),
    setFocusListeningTranscriptRevealOnDemand: vi.fn(),
    setUnclearMarkAutoReplayCount: vi.fn(),
    setUnclearMarkRevealContextOnFinalReplay: vi.fn(),
    setActiveWordbookWords: settingsMocks.setActiveWordbookWords,
    setActiveWordbookPhrases: settingsMocks.setActiveWordbookPhrases,
    setBackendOverrideEnabled: vi.fn(),
    setBackendBaseUrl: vi.fn(),
    setEnabledDictionarySourceIds: (enabledDictionarySourceIds: string[]) => {
      settingsMocks.setEnabledDictionarySourceIds(enabledDictionarySourceIds);
      storeMockState.settings.enabledDictionarySourceIds =
        enabledDictionarySourceIds;
      notifySettingsListeners();
    },
    setContextualLookupMaxTurns: (contextualLookupMaxTurns: number) => {
      settingsMocks.setContextualLookupMaxTurns(contextualLookupMaxTurns);
      storeMockState.settings.contextualLookupMaxTurns =
        contextualLookupMaxTurns;
      notifySettingsListeners();
    },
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

vi.mock("../../../src/services/NotificationService", () => ({
  notificationService: {
    syncDailyReminder: vi.fn(() => Promise.resolve(true)),
  },
}));

vi.mock(
  "../../../src/features/settings/DictionarySourceSettingsSection",
  () => ({
    DictionarySourceSettingsSection: (props: {
      enabledDictionarySourceIds: string[];
      onSetEnabledDictionarySourceIds: (
        sourceIds: string[],
      ) => Promise<void> | void;
    }) => {
      settingsMocks.dictionarySectionProps = props;
      return null;
    },
  }),
);

vi.mock("../../../src/features/settings/DesignSystemSettingsRow", () => ({
  DesignSystemSettingsRow: () => null,
}));

import SettingsScreen, {
  AccountSettingsScreen,
  BackendSettingsScreen,
  DictionariesSettingsScreen,
  PreferencesSettingsScreen,
  LearningSettingsScreen,
  PodcastSettingsScreen,
  WordbooksSettingsScreen,
} from "./SettingsScreens";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function settleAsyncStateUpdates() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await flushMicrotasks();
  });
}

describe("SettingsScreen saved accounts", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    settingsMocks.dictionarySectionProps = null;
    settingsMocks.expoFileUris = [];
    expoUiMockState.hostStyles = [];
    expoUiMockState.pickerStyles = [];
    expoUiMockState.pickerItemStyles = [];
    expoUiMockState.swiftUIPickerProps = [];
    expoUiMockState.swiftUIMenuProps = [];
    expoUiMockState.pickerItemMounts.clear();
    expoUiMockState.segmentedControlProps = [];
    expoUiMockState.checkboxProps = [];
    expoUiMockState.composeCheckboxProps = [];
    expoUiMockState.composeSwitchProps = [];
    expoUiMockState.composeDropdownMenuProps = [];
    expoUiMockState.composeTextFieldProps = [];
    expoUiMockState.switchProps = [];
    expoUiMockState.menuActions = [];
    focusEffects.callbacks = [];
    storeMockState.listeners.clear();
    storeMockState.settings.theme = "system";
    storeMockState.settings.uiLocalePreference = "system";
    storeMockState.settings.explanationLocale = "en-US";
    storeMockState.settings.ttsRate = 1;
    storeMockState.settings.podcastSpeed = 1;
    storeMockState.settings.podcastKeymapMode = "default";
    storeMockState.settings.autoPronounce = false;
    storeMockState.settings.readingWordWiseEnabled = false;
    storeMockState.settings.readingWordWiseIncludeUnhighlightedCollocations = false;
    storeMockState.settings.collocationDisplayLevel = "core";
    storeMockState.settings.enabledDictionarySourceIds = [];
    storeMockState.settings.contextualLookupMaxTurns = 10;
    settingsMocks.getWordbooks.mockResolvedValue({ items: [] });
    settingsMocks.getActiveWordbookEntries.mockResolvedValue({
      notModified: false,
      etag: null,
      snapshot: { words: [], phrases: [], total: 0 },
    });
    settingsMocks.listSources.mockResolvedValue({ items: [] });
    settingsMocks.getMedia3PodcastPlaybackCacheInfo.mockResolvedValue({
      available: false,
      maxSizeBytes: 0,
      sizeBytes: 0,
    });
    settingsMocks.confirmNativeDialog.mockResolvedValue(false);
    settingsMocks.refreshUser.mockResolvedValue(undefined);
  });

  it("uploads a cropped JPEG as an Expo file-backed form part", async () => {
    class ExpoLikeFormData {
      private readonly parts: [string, unknown][] = [];

      append(name: string, value: unknown) {
        this.parts.push([name, value]);
      }

      entries() {
        return this.parts[Symbol.iterator]();
      }
    }

    vi.stubGlobal("FormData", ExpoLikeFormData);
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
    settingsMocks.requestMediaLibraryPermissionsAsync.mockResolvedValue({
      granted: true,
    });
    settingsMocks.launchImageLibraryAsync.mockResolvedValue({
      canceled: false,
      assets: [
        {
          fileName: "cropped-avatar.jpg",
          fileSize: 1024,
          mimeType: "image/jpeg",
          uri: "file:///cache/cropped-avatar.jpg",
        },
      ],
    });
    settingsMocks.uploadAvatar.mockImplementationOnce(
      async (formData: FormData) => {
        for (const [, part] of formData.entries()) {
          if (
            typeof part !== "string" &&
            !(typeof part === "object" && part !== null && "bytes" in part)
          ) {
            throw new Error("Unsupported FormDataPart implementation");
          }
        }
        return {};
      },
    );

    renderWithProviders(<AccountSettingsScreen />);
    fireEvent.press(await screen.findByLabelText("Choose profile picture"));

    await waitFor(() => {
      expect(settingsMocks.refreshUser).toHaveBeenCalledTimes(1);
    });
    expect(settingsMocks.expoFileUris).toEqual([
      "file:///cache/cropped-avatar.jpg",
    ]);
    expect(settingsMocks.showNativeAlert).not.toHaveBeenCalled();
  });

  it("shows only settings categories on the first layer", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    renderWithProviders(<SettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("Account")).toBeTruthy();
    });

    expect(screen.getAllByText("Account")).toHaveLength(1);
    expect(screen.getByText("App & UI")).toBeTruthy();
    expect(screen.getByText("Learning")).toBeTruthy();
    expect(screen.getByText("Content & Playback")).toBeTruthy();
    expect(screen.getByText("System")).toBeTruthy();
    expect(screen.getByText("Preferences")).toBeTruthy();
    expect(screen.getByText("Learning & Intensive Player")).toBeTruthy();
    expect(screen.getByText("Shared Wordbooks")).toBeTruthy();
    expect(screen.queryByText("Categories")).toBeNull();
    expect(screen.queryByText("Auto-Pronounce")).toBeNull();
    expect(screen.queryByText("Speech Speed")).toBeNull();

    fireEvent.press(screen.getByText("Preferences"));

    expect(settingsMocks.push).toHaveBeenCalledWith("/settings/preferences");
  });

  it("exposes locale-independent settings category identifiers", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    renderWithProviders(<SettingsScreen />);
    await waitFor(() => {
      expect(screen.getByTestId("settings-screen-index")).toBeTruthy();
    });
    for (const category of [
      "account",
      "preferences",
      "learning",
      "wordbooks",
      "dictionaries",
      "podcast",
      "backend",
    ]) {
      expect(screen.getByTestId(`settings-category-${category}`)).toBeTruthy();
    }
  });

  it("exposes a locale-independent app language control", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    renderWithProviders(<PreferencesSettingsScreen />);
    await waitFor(() => {
      expect(screen.getByTestId("settings-screen-preferences")).toBeTruthy();
    });
    expect(screen.getByTestId("settings-ui-locale-picker")).toBeTruthy();
    expect(screen.getByTestId("settings-ui-locale-row").props.accessible).toBe(
      false,
    );
    expect(screen.getByRole("button", { name: "App language" })).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "Auto-Pronunciation" }),
    ).toBeTruthy();
    fireEvent.press(screen.getByText("English (United States)"));
    expect(settingsMocks.setUiLocalePreference).toHaveBeenCalledWith("en-US");
  });

  it("preserves Android settings row accessibility while fixing native iOS grouping", async () => {
    const originalPlatform = Platform.OS;
    Object.defineProperty(Platform, "OS", {
      configurable: true,
      value: "android",
    });
    try {
      renderWithProviders(<PreferencesSettingsScreen />);
      await waitFor(() => {
        expect(screen.getByTestId("settings-ui-locale-row")).toBeTruthy();
      });
      expect(
        screen.getByTestId("settings-ui-locale-row").props.accessible,
      ).toBeUndefined();
    } finally {
      Object.defineProperty(Platform, "OS", {
        configurable: true,
        value: originalPlatform,
      });
    }
  });

  it("summarizes the default ready dictionary selection when no explicit mobile preference is stored", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
    settingsMocks.listSources.mockResolvedValue({
      items: [
        {
          source_id: "local_collins",
          display_name: "Local Collins",
          kind: "local",
          format: "legacy-sqlite-structured",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: false },
        },
        {
          source_id: "free_ecdict",
          display_name: "Free ECDICT",
          kind: "free",
          format: "ecdict",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: true },
        },
        {
          source_id: "free_wiktextract_en",
          display_name: "Free Wiktextract EN",
          kind: "free",
          format: "wiktextract",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: true },
        },
      ],
    });

    renderWithProviders(<SettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("2 enabled")).toBeTruthy();
    });
  });

  it("saves dictionary source choices through account settings", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
    storeMockState.settings.enabledDictionarySourceIds = ["free_ecdict"];

    renderWithProviders(<DictionariesSettingsScreen />);

    await waitFor(() => {
      expect(settingsMocks.dictionarySectionProps).not.toBeNull();
    });

    await act(async () => {
      await settingsMocks.dictionarySectionProps?.onSetEnabledDictionarySourceIds(
        ["free_wiktextract_en", "free_ecdict"],
      );
    });

    expect(settingsMocks.setEnabledDictionarySourceIds).toHaveBeenCalledWith([
      "free_wiktextract_en",
      "free_ecdict",
    ]);
    expect(storeMockState.settings.enabledDictionarySourceIds).toEqual([
      "free_wiktextract_en",
      "free_ecdict",
    ]);
  });

  it.each([
    ["Preferences", <PreferencesSettingsScreen />],
    ["Shared Wordbooks", <WordbooksSettingsScreen />],
    ["Dictionaries", <DictionariesSettingsScreen />],
    ["Podcast", <PodcastSettingsScreen />],
  ])(
    "does not duplicate the %s second-level menu title",
    async (title, element) => {
      settingsMocks.readMobileAccountRegistry.mockResolvedValue({
        version: 1,
        activeAccountId: null,
        migratedLegacy: true,
        accounts: [],
        tokensByAccountId: {},
      });

      renderWithProviders(element);
      await waitFor(() => {
        expect(settingsMocks.readMobileAccountRegistry).toHaveBeenCalled();
      });

      expect(screen.getAllByText(title)).toHaveLength(1);
    },
  );

  it("keeps non-duplicate second-level section headings", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    renderWithProviders(<LearningSettingsScreen />);
    await waitFor(() => {
      expect(settingsMocks.readMobileAccountRegistry).toHaveBeenCalled();
    });
    expect(screen.getAllByText("Learning")).toHaveLength(1);
    expect(screen.getAllByText("Learning & Intensive Player")).toHaveLength(1);
  });

  it("lets the user enable and disable Beta features in preferences", async () => {
    storeMockState.settings.betaFeaturesEnabled = false;
    renderWithProviders(<PreferencesSettingsScreen />);
    await act(async () => {});
    const control = screen.getByRole("switch", { name: "Try Beta features" });
    fireEvent.press(control);
    await waitFor(() =>
      expect(storeMockState.settings.betaFeaturesEnabled).toBe(true),
    );
    fireEvent.press(screen.getByRole("switch", { name: "Try Beta features" }));
    await waitFor(() =>
      expect(storeMockState.settings.betaFeaturesEnabled).toBe(false),
    );
  });

  it("updates the app to follow the system theme from preferences", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
    storeMockState.settings.theme = "light";

    renderWithProviders(<PreferencesSettingsScreen />);
    await waitFor(() => {
      expect(screen.getByText("Appearance")).toBeTruthy();
    });

    fireEvent.press(screen.getByText("System"));

    expect(settingsMocks.setTheme).toHaveBeenCalledWith("system");
    expect(storeMockState.settings.theme).toBe("system");
    expect(
      expoUiMockState.segmentedControlProps.find((props) =>
        props.values?.includes("System"),
      )?.values,
    ).toEqual(["System", "Light", "Dark"]);
  });

  it("updates the app language preference", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    renderWithProviders(<PreferencesSettingsScreen />);
    await waitFor(() => {
      expect(screen.getByText("App language")).toBeTruthy();
    });
    fireEvent.press(screen.getByText("简体中文"));

    expect(settingsMocks.setUiLocalePreference).toHaveBeenCalledWith("zh-CN");
    expect(storeMockState.settings.uiLocalePreference).toBe("zh-CN");
  });

  it("updates the explanation language independently", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    renderWithProviders(<LearningSettingsScreen />);
    await waitFor(() => {
      expect(screen.getByText("Explanation language")).toBeTruthy();
    });
    fireEvent.press(screen.getByText("简体中文"));

    expect(settingsMocks.setExplanationLocale).toHaveBeenCalledWith("zh-CN");
    expect(storeMockState.settings.explanationLocale).toBe("zh-CN");
  });

  it("defaults WordWise to highlights and lets the user opt in and out of all collocations", async () => {
    const originalPlatform = Platform.OS;
    Platform.OS = "ios";
    try {
      renderWithProviders(<LearningSettingsScreen />);
      const toggle = await screen.findByTestId(
        "wordwise-unhighlighted-collocations-switch",
      );
      expect(toggle.props.children).toBe("Off");
      fireEvent.press(toggle);
      expect(
        settingsMocks.setReadingWordWiseIncludeUnhighlightedCollocations,
      ).toHaveBeenLastCalledWith(true);
      expect(
        screen.getByTestId("wordwise-unhighlighted-collocations-switch").props
          .children,
      ).toBe("On");
      fireEvent.press(
        screen.getByTestId("wordwise-unhighlighted-collocations-switch"),
      );
      expect(
        settingsMocks.setReadingWordWiseIncludeUnhighlightedCollocations,
      ).toHaveBeenLastCalledWith(false);
      expect(storeMockState.settings.readingWordWiseEnabled).toBe(false);
      expect(storeMockState.settings.collocationDisplayLevel).toBe("core");
    } finally {
      Platform.OS = originalPlatform;
    }
  });

  it("updates the global collocation display level", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    renderWithProviders(<LearningSettingsScreen />);
    await waitFor(() => {
      expect(screen.getByText("Collocation Display Level")).toBeTruthy();
    });

    fireEvent.press(screen.getByText("Basic"));

    expect(settingsMocks.setCollocationDisplayLevel).toHaveBeenCalledWith(
      "basic",
    );
    expect(storeMockState.settings.collocationDisplayLevel).toBe("basic");
    expect(
      expoUiMockState.segmentedControlProps.find((props) =>
        props.values?.includes("Basic"),
      )?.values,
    ).toEqual(["Basic", "Core", "Full"]);
  });

  it("updates the synced contextual lookup follow-up limit", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    renderWithProviders(<LearningSettingsScreen />);
    await waitFor(() => {
      expect(screen.getByText("Lookup Follow-up Limit")).toBeTruthy();
    });

    fireEvent.press(screen.getByText("10 questions"));
    fireEvent.press(screen.getByText("4 questions"));

    expect(settingsMocks.setContextualLookupMaxTurns).toHaveBeenCalledWith(4);
    expect(storeMockState.settings.contextualLookupMaxTurns).toBe(4);
  });

  it("keeps backend detail and section headings distinct", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    renderWithProviders(<BackendSettingsScreen />);
    await waitFor(() => {
      expect(settingsMocks.readMobileAccountRegistry).toHaveBeenCalled();
    });
    expect(screen.getAllByText("Server Connection")).toHaveLength(1);
    expect(screen.getAllByText("Server")).toHaveLength(1);
  });

  it("shows a current podcast speed that is outside the presets", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
    storeMockState.settings.podcastSpeed = 1.2;

    renderWithProviders(<PodcastSettingsScreen />);

    expect(await screen.findByText("1.2x")).toBeTruthy();
  });

  it("aligns podcast playback cache with the other podcast rows", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    const rendered = renderWithProviders(<PodcastSettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("Playback Cache")).toBeTruthy();
    });

    expect(
      rendered.getByTestId("podcast-playback-cache-row").props.className,
    ).toBe("py-4");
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

    renderWithProviders(<AccountSettingsScreen />);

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
    settingsMocks.getActiveWordbookEntries.mockReturnValue(activeWords.promise);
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

    renderWithProviders(<AccountSettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("reader@test.com")).toBeTruthy();
    });

    expect(screen.getByText("127.0.0.1")).toBeTruthy();
    expect(screen.getByText("Change Password")).toBeTruthy();

    expect(screen.queryByText("Loading saved accounts...")).toBeNull();

    await act(async () => {
      wordbooks.resolve({ items: [] });
      activeWords.resolve({ words: [] });
      sources.resolve({ items: [] });
      await Promise.all([
        wordbooks.promise,
        activeWords.promise,
        sources.promise,
      ]);
      await flushMicrotasks();
    });
  });

  it("keeps the active account out of the saved accounts list", async () => {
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
        {
          id: "acct_2",
          email: "second@test.com",
          backendBaseUrl: "http://127.0.0.1:8000",
          status: "active",
          createdAt: "2026-06-30T00:00:00.000Z",
          lastUsedAt: "2026-06-30T00:00:00.000Z",
        },
      ],
      tokensByAccountId: {},
    });

    renderWithProviders(<AccountSettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("second@test.com")).toBeTruthy();
    });

    expect(screen.queryByLabelText("Switch to reader@test.com")).toBeNull();
    expect(
      screen.queryByLabelText("Remove reader@test.com from this device"),
    ).toBeNull();
    expect(screen.getByText("second@test.com")).toBeTruthy();
    expect(screen.getByLabelText("Switch to second@test.com")).toBeTruthy();
    expect(
      StyleSheet.flatten(
        screen.getByLabelText("Remove second@test.com from this device").props
          .style,
      ),
    ).toMatchObject({
      backgroundColor: "transparent",
      borderColor: "transparent",
    });
  });

  it("confirms inactive account removal and updates locally without refreshing the offline active account", async () => {
    const removal = deferred<{
      version: number;
      activeAccountId: string | null;
      migratedLegacy: boolean;
      accounts: unknown[];
      tokensByAccountId: Record<string, unknown>;
    }>();
    settingsMocks.readMobileAccountRegistry.mockResolvedValueOnce({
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
        {
          id: "acct_2",
          email: "second@test.com",
          backendBaseUrl: "http://127.0.0.1:8000",
          status: "active",
          createdAt: "2026-06-30T00:00:00.000Z",
          lastUsedAt: "2026-06-30T00:00:00.000Z",
        },
      ],
      tokensByAccountId: {},
    });
    settingsMocks.removeMobileAccountById.mockReturnValue(removal.promise);
    settingsMocks.refreshUser.mockRejectedValue(
      new TypeError("Network request failed"),
    );

    renderWithProviders(<AccountSettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("second@test.com")).toBeTruthy();
    });
    await settleAsyncStateUpdates();
    settingsMocks.confirmNativeDialog.mockResolvedValueOnce(true);
    fireEvent.press(
      screen.getByLabelText("Remove second@test.com from this device"),
    );

    await act(async () => {
      await flushMicrotasks();
    });
    expect(settingsMocks.confirmNativeDialog).toHaveBeenCalledWith({
      title: { id: "auth:account.remove.title" },
      message: {
        id: "auth:account.remove.message",
        values: { email: "second@test.com" },
      },
      confirmLabel: { id: "auth:account.actions.remove" },
      role: "destructive",
    });

    await act(async () => {
      removal.resolve({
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
      await removal.promise;
      await flushMicrotasks();
    });

    await waitFor(() => {
      expect(settingsMocks.removeMobileAccountById).toHaveBeenCalledWith(
        "acct_2",
      );
    });
    expect(screen.queryByText("second@test.com")).toBeNull();
    expect(screen.getByText("reader@test.com")).toBeTruthy();
    expect(settingsMocks.readMobileAccountRegistry).toHaveBeenCalledTimes(1);
    expect(settingsMocks.refreshUser).not.toHaveBeenCalled();
    expect(settingsMocks.detachActiveWordbookSnapshot).not.toHaveBeenCalled();
    expect(settingsMocks.setActiveWordbookWords).not.toHaveBeenCalled();
    expect(settingsMocks.setActiveWordbookPhrases).not.toHaveBeenCalled();
    expect(settingsMocks.getWordbooks).toHaveBeenCalledTimes(1);
    expect(settingsMocks.getActiveWordbookEntries).toHaveBeenCalledTimes(1);
    expect(settingsMocks.showNativeAlert).not.toHaveBeenCalled();
    expect(settingsMocks.replace).not.toHaveBeenCalled();
  });

  it("shows password validation inside the password form", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    renderWithProviders(<AccountSettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("Change Password")).toBeTruthy();
    });

    fireEvent.press(screen.getByText("Change Password"));

    expect(screen.getByText("Current Password")).toBeTruthy();
    expect(screen.getByText("New Password")).toBeTruthy();

    fireEvent.press(screen.getByText("Update"));

    expect(screen.getByTestId("password-form-error").props.children).toBe(
      "Enter both current and new password.",
    );
  });

  it("refreshes shared wordbooks after switching accounts", async () => {
    const activation = deferred<{
      version: number;
      activeAccountId: string | null;
      migratedLegacy: boolean;
      accounts: unknown[];
      tokensByAccountId: Record<string, unknown>;
    }>();
    const refreshedRegistry = deferred<{
      version: number;
      activeAccountId: string | null;
      migratedLegacy: boolean;
      accounts: unknown[];
      tokensByAccountId: Record<string, unknown>;
    }>();
    const refreshedWordbooks = deferred<{ items: unknown[] }>();
    const refreshedActiveWords = deferred<{ words: string[] }>();

    settingsMocks.readMobileAccountRegistry
      .mockResolvedValueOnce({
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
          {
            id: "acct_2",
            email: "second@test.com",
            backendBaseUrl: "http://127.0.0.1:8000",
            status: "active",
            createdAt: "2026-06-30T00:00:00.000Z",
            lastUsedAt: "2026-06-30T00:00:00.000Z",
          },
        ],
        tokensByAccountId: {},
      })
      .mockReturnValueOnce(refreshedRegistry.promise);
    settingsMocks.activateMobileAccountById.mockReturnValue(activation.promise);
    settingsMocks.getWordbooks
      .mockResolvedValueOnce({
        items: [
          { id: 1, name: "Old Account Words", word_count: 3, is_active: true },
        ],
      })
      .mockReturnValueOnce(refreshedWordbooks.promise);
    settingsMocks.getActiveWordbookEntries
      .mockResolvedValueOnce({ words: [] })
      .mockReturnValueOnce(refreshedActiveWords.promise);

    renderWithProviders(<AccountSettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("second@test.com")).toBeTruthy();
    });
    await settleAsyncStateUpdates();
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Switch to second@test.com"));
      await flushMicrotasks();
    });

    await act(async () => {
      activation.resolve({
        version: 1,
        activeAccountId: "acct_2",
        migratedLegacy: true,
        accounts: [],
        tokensByAccountId: {},
      });
      await activation.promise;
      await flushMicrotasks();
      refreshedRegistry.resolve({
        version: 1,
        activeAccountId: "acct_2",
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
          {
            id: "acct_2",
            email: "second@test.com",
            backendBaseUrl: "http://127.0.0.1:8000",
            status: "active",
            createdAt: "2026-06-30T00:00:00.000Z",
            lastUsedAt: "2026-06-30T00:00:00.000Z",
          },
        ],
        tokensByAccountId: {},
      });
      await refreshedRegistry.promise;
      await flushMicrotasks();
      refreshedWordbooks.resolve({
        items: [
          { id: 2, name: "New Account Words", word_count: 7, is_active: true },
        ],
      });
      refreshedActiveWords.resolve({ words: [] });
      await Promise.all([
        refreshedWordbooks.promise,
        refreshedActiveWords.promise,
      ]);
      await flushMicrotasks();
    });

    await waitFor(() => {
      expect(settingsMocks.getWordbooks).toHaveBeenCalledTimes(2);
    });
    expect(settingsMocks.getActiveWordbookEntries).toHaveBeenCalledTimes(2);
  });

  it("updates TTS speed from the native picker options", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    renderWithProviders(<PreferencesSettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("Speech Speed")).toBeTruthy();
    });

    fireEvent.press(screen.getAllByText("1x")[0]);
    fireEvent.press(screen.getAllByText("1.25x")[0]);

    expect(settingsMocks.setTtsRate).toHaveBeenCalledWith(1.25);
  });

  it("uses a themed iOS menu with typed numeric selection", () => {
    render(
      <ExpoSettingsPicker
        accessibilityLabel="Speech Speed"
        onValueChange={settingsMocks.setTtsRate}
        options={[
          { label: "1x", value: 1 },
          { label: "1.25x", value: 1.25 },
        ]}
        value={1}
      />,
    );

    expect(expoUiMockState.hostStyles).toContainEqual(
      expect.arrayContaining([
        expect.objectContaining({ maxWidth: "100%" }),
        expect.objectContaining({
          backgroundColor: colorTokensByTheme.light.surface.subtle,
        }),
      ]),
    );
    expect(expoUiMockState.swiftUIPickerProps.at(-1)).toEqual(
      expect.objectContaining({
        label: "Speech Speed",
        selection: 1,
        modifiers: expect.arrayContaining([
          { type: "pickerStyle", style: "inline" },
        ]),
      }),
    );
    expect(expoUiMockState.swiftUIMenuProps.at(-1)).toEqual(
      expect.objectContaining({
        label: expect.objectContaining({
          props: expect.objectContaining({
            children: "1x",
            modifiers: expect.arrayContaining([
              { type: "lineLimit", limit: 1 },
              { type: "frame", value: { minWidth: 44, minHeight: 44 } },
            ]),
          }),
        }),
        modifiers: expect.arrayContaining([
          { type: "frame", value: { minWidth: 44, minHeight: 44 } },
          { type: "tint", color: colorTokensByTheme.light.text.primary },
          { type: "accessibilityLabel", label: "Speech Speed, 1x" },
        ]),
      }),
    );
    fireEvent.press(screen.getByText("1.25x"));
    expect(settingsMocks.setTtsRate).toHaveBeenCalledWith(1.25);
  });

  it("themes android picker dropdown container backgrounds", () => {
    const originalPlatform = Platform.OS;
    Object.defineProperty(Platform, "OS", {
      configurable: true,
      value: "android",
    });

    try {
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
      fireEvent(screen.getByText("Compose TextField"), "layout", {
        nativeEvent: { layout: { width: 156 } },
      });

      expect(expoUiMockState.composeTextFieldProps.at(-1)?.colors).toEqual(
        expect.objectContaining({
          focusedContainerColor: colorTokensByTheme.light.surface.subtle,
          unfocusedContainerColor: colorTokensByTheme.light.surface.subtle,
        }),
      );
      expect(expoUiMockState.composeDropdownMenuProps.at(-1)).toEqual(
        expect.objectContaining({
          containerColor: colorTokensByTheme.light.surface.subtle,
        }),
      );
      expect(
        expoUiMockState.composeTextFieldProps.at(-1)?.modifiers,
      ).toContainEqual({
        type: "width",
        value: 156,
      });
      expect(
        expoUiMockState.composeDropdownMenuProps.at(-1)?.modifiers,
      ).toContainEqual({
        type: "width",
        value: 156,
      });
    } finally {
      Object.defineProperty(Platform, "OS", {
        configurable: true,
        value: originalPlatform,
      });
    }
  });

  it("uses neutral active colors for settings native controls", () => {
    render(
      <>
        <ExpoSettingsSwitch value={true} onValueChange={vi.fn()} />
        <ExpoSettingsCheckbox value={true} onValueChange={vi.fn()} />
      </>,
    );

    expect(expoUiMockState.switchProps.at(-1)?.modifiers).toContainEqual(
      expect.objectContaining({
        color: colorTokensByTheme.light.action.primaryBg,
        type: "tint",
      }),
    );
    expect(expoUiMockState.checkboxProps.at(-1)?.modifiers).toContainEqual(
      expect.objectContaining({
        color: colorTokensByTheme.light.action.primaryBg,
        type: "tint",
      }),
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
          checkedTrackColor: colorTokensByTheme.light.action.primaryBg,
          checkedThumbColor: colorTokensByTheme.light.action.primaryFg,
        }),
      );
      expect(expoUiMockState.composeCheckboxProps.at(-1)?.colors).toEqual(
        expect.objectContaining({
          checkedColor: colorTokensByTheme.light.action.primaryBg,
          checkmarkColor: colorTokensByTheme.light.action.primaryFg,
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

    renderWithProviders(<PreferencesSettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("Speech Speed")).toBeTruthy();
    });

    const initialMounts = expoUiMockState.pickerItemMounts.get("1.25x");

    fireEvent.press(screen.getByRole("switch", { name: "Auto-Pronunciation" }));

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

    renderWithProviders(<LearningSettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("Podcast Shortcut Mode")).toBeTruthy();
    });

    fireEvent.press(screen.getByText("Vim"));

    expect(settingsMocks.setPodcastKeymapMode).toHaveBeenCalledWith("vim");
    const shortcutControl = expoUiMockState.segmentedControlProps.find(
      (props) => props.values?.includes("Standard"),
    );
    expect(shortcutControl?.values).toEqual(["Standard", "Vim"]);
    expect(shortcutControl?.style).toEqual(
      expect.objectContaining({ width: "100%" }),
    );
  });

  it("toggles a wordbook from the native checkbox without waiting for refresh", async () => {
    const activeWordbooks = deferred<unknown>();
    const refreshedActiveWords = deferred<{ words: string[] }>();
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
    settingsMocks.getActiveWordbookEntries
      .mockResolvedValueOnce({ words: [] })
      .mockReturnValueOnce(refreshedActiveWords.promise);
    settingsMocks.setWordbookActive.mockReturnValue(activeWordbooks.promise);

    renderWithProviders(<WordbooksSettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("Travel")).toBeTruthy();
    });
    await settleAsyncStateUpdates();

    await act(async () => {
      const onValueChange = expoUiMockState.checkboxProps.at(-1)
        ?.onValueChange as
        ((value: boolean) => Promise<void> | void) | undefined;
      const togglePromise = onValueChange?.(true);
      activeWordbooks.resolve({});
      await activeWordbooks.promise;
      await flushMicrotasks();
      refreshedActiveWords.resolve({ words: [] });
      await refreshedActiveWords.promise;
      await togglePromise;
      await flushMicrotasks();
    });

    expect(settingsMocks.setWordbookActive).toHaveBeenCalledWith(1, true);
    expect(expoUiMockState.checkboxProps.at(-1)?.value).toBe(true);
    expect(expoUiMockState.checkboxProps.at(-1)?.disabled).toBeFalsy();
    expect(screen.queryByText(/Import a txt\/csv word list/)).toBeNull();
    expect(screen.queryByText(/active wordbook/i)).toBeNull();
    expect(screen.queryByText(/active in highlights/i)).toBeNull();

    await settleAsyncStateUpdates();

    expect(expoUiMockState.checkboxProps.at(-1)?.disabled).toBeFalsy();
    expect(screen.queryByText("Active wordbooks updated.")).toBeNull();
  });

  it("does not leave a success message after deleting a wordbook", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
    settingsMocks.getWordbooks
      .mockResolvedValueOnce({
        items: [
          {
            id: 1,
            name: "Common Words",
            entry_count: 12,
            is_active: true,
          },
        ],
      })
      .mockResolvedValue({ items: [] });
    settingsMocks.confirmNativeDialog.mockResolvedValueOnce(true);
    settingsMocks.deleteWordbook.mockResolvedValueOnce(undefined);

    renderWithProviders(<WordbooksSettingsScreen />);

    fireEvent.press(await screen.findByLabelText("Delete Common Words"));

    expect(
      await screen.findByText("No wordbooks yet. Import a file to create one."),
    ).toBeTruthy();
    expect(screen.queryByText('Deleted "Common Words".')).toBeNull();
  });

  it("refreshes the wordbook count when the settings index regains focus", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
    settingsMocks.getWordbooks
      .mockResolvedValueOnce({
        items: [
          {
            id: 1,
            name: "Common Words",
            entry_count: 12,
            is_active: true,
          },
        ],
      })
      .mockResolvedValue({ items: [] });

    renderWithProviders(<SettingsScreen />);

    expect(await screen.findByText("1 wordbook")).toBeTruthy();

    const onFocus = focusEffects.callbacks.at(-1);
    await act(async () => {
      onFocus?.();
      onFocus?.();
      await flushMicrotasks();
    });

    await waitFor(() => {
      expect(screen.getByText("0 wordbooks")).toBeTruthy();
    });
    expect(screen.queryByText("1 wordbook")).toBeNull();
  });
});
