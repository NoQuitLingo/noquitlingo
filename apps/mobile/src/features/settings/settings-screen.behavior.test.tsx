import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanupAsync,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native/pure";
import { Linking, Platform, StyleSheet } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { createI18nRuntime, type UiLocalePreference } from "@noquitlingo/i18n";
import type { ExplanationLocale } from "@noquitlingo/shared";
import {
  bindClientPolicyAdmission,
  refreshClientCapabilities,
  useBetaOptInAvailable,
} from "@noquitlingo/shared/client-policy";
import type {
  DeviceCatalog,
  DeviceSource,
} from "@noquitlingo/shared/local-dictionaries";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
  dictionarySourcesResource,
} from "@noquitlingo/shared/client-cache";
import {
  authFetch,
  authService,
  userSettingsApi,
  type DictionaryRuntimeState,
  type DictionarySourceSummary,
  type WordbookSummary,
} from "@noquitlingo/api";
import {
  registerVocabulary,
  wordbooksLocalResource,
  snapshotLocalResource,
  type PreparationRecipe,
} from "@noquitlingo/shared/local-data";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../test/localDataFixture";

import { renderWithProviders as renderWithSafeArea } from "../../test/renderWithProviders";
import {
  ExpoSettingsCheckbox,
  ExpoSettingsPicker,
  ExpoSettingsSwitch,
} from "./ExpoSettingsControls";
import { colorTokensByTheme } from "../../styles/tokens";
import { getMobileTheme } from "../../theme/mobileTheme";
import { MobileThemeContext } from "../../theme/mobileThemeContext";
import { getDocumentAsync } from "expo-document-picker";
import { nativeMultipartFetch } from "../../lib/nativeMultipartFetch";
import * as assistantEntry from "../voice/mobileLiveAssistantEntry";

vi.mock("@noquitlingo/shared/client-policy", async (load) => ({
  ...(await load<typeof import("@noquitlingo/shared/client-policy")>()),
  useBetaOptInAvailable: vi.fn(),
  useClientPolicyReady: () => true,
  usePodcastAudioRelayAllowed: () => false,
}));

const permissions = vi.hoisted(() => ({ clip: false }));
vi.mock("../ai-consent/useAiPermissions", () => ({
  useAiFeaturePermission: () => ({
    allowed: permissions.clip,
    canUse: () => permissions.clip,
  }),
}));

const settingsMocks = vi.hoisted(() => ({
  expoFileUris: [] as string[],
  cache: null as ClientReadCache | null,
  runtimeEpoch: 0,
  tokenListeners: new Set<(token: string | null) => void>(),
  getAccessToken: vi.fn(),
  capabilities: vi.fn(),
  setLiveAssistantModel: vi.fn(),
  isTokenExpired: vi.fn(),
  refreshAccessToken: vi.fn(),
  avatarFetch: vi.fn(),
  avatarDecode: vi.fn(),
  getInfoAsync: vi.fn(),
  user: { email: "reader@test.com", avatar_url: null as string | null },
  logout: vi.fn(),
  refreshUser: vi.fn(),
  detachActiveWordbookSnapshot: vi.fn(),
  setActiveWordbookWords: vi.fn(),
  setActiveWordbookPhrases: vi.fn(),
  requestMediaLibraryPermissionsAsync: vi.fn(),
  launchImageLibraryAsync: vi.fn(),
  uploadAvatar: vi.fn(),
  changePassword: vi.fn(),
  deleteAccount: vi.fn(),
  copyVersion: vi.fn(),
  back: vi.fn(),
  canGoBack: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  readMobileAccountRegistry: vi.fn(),
  activateMobileAccountById: vi.fn(),
  removeMobileAccountById: vi.fn(),
  apiPost: vi.fn(),
  getWordbookPage: vi.fn(),
  getWordbooks: vi.fn(),
  getActiveWordbookEntries: vi.fn(),
  listSources: vi.fn(),
  deviceDictionaryAvailable: vi.fn(),
  readDeviceDictionaryCatalog: vi.fn(),
  deviceCatalogListeners: new Set<() => void>(),
  getPodcastPlaybackCacheInfo: vi.fn(),
  clearPodcastPlaybackCache: vi.fn(),
  setTheme: vi.fn(),
  setUiLocalePreference: vi.fn(),
  setExplanationLocale: vi.fn(),
  setTtsRate: vi.fn(),
  setAutoPronounce: vi.fn(),
  setLookupPronunciationSource: vi.fn(),
  setLookupPronunciationServerProvider: vi.fn(),
  setReadingWordWiseIncludeUnhighlightedCollocations: vi.fn(),
  setEnabledDictionarySourceIds: vi.fn(),
  setContextualLookupMaxTurns: vi.fn(),
  setCollocationDisplayLevel: vi.fn(),
  dictionarySectionProps: null as null | {
    dictionarySources: DictionarySourceSummary[];
    dictionaryRuntimeState?: DictionaryRuntimeState;
    enabledDictionarySourceIds: string[];
    onSetEnabledDictionarySourceIds: (
      sourceIds: string[],
    ) => Promise<void> | void;
  },
  confirmNativeDialog: vi.fn(),
  showNativeAlert: vi.fn(),
  showNativeNotice: vi.fn(),
}));

vi.mock("react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native")>()),
  Clipboard: { setString: settingsMocks.copyVersion },
}));
vi.mock("expo-constants", () => ({
  default: {
    expoConfig: { version: "2.4.6" },
    platform: { ios: { buildNumber: "314" } },
  },
}));
vi.mock("expo-linking", () => ({ clearInitialURL: vi.fn() }));
vi.mock("expo/fetch", () => ({ fetch: settingsMocks.avatarFetch }));
vi.mock("@shopify/react-native-skia", () => ({
  Canvas: "SkiaCanvas",
  Image: "SkiaImage",
  Skia: {
    Data: { fromBytes: (bytes: Uint8Array) => bytes },
    Image: { MakeImageFromEncoded: settingsMocks.avatarDecode },
  },
}));

// The cache panel has real cache-owner/confirmation coverage in its Jest suite.
// Settings composition below uses actual file-backed SQL business records.
vi.mock("./ClientCacheSettingsPanel", () => ({
  ClientCacheSettingsPanel: () => null,
}));

// Retain the real preparation controller/row without native speech I/O in
// these Settings composition checks. Download/integrity behavior has shared tests.
vi.mock("../../services/NanoSpeechService", async () => {
  const { NanoPreparationController } =
    await import("@noquitlingo/shared/speech/nano/preparation");
  return {
    nativeNanoPreparation: new NanoPreparationController(0, async () => ({
      persistent: true,
    })),
  };
});

// Avatars use real admission epochs without opening a native SQLite database.
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => settingsMocks.cache,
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
  hostSafeAreaModes: [] as Array<string | undefined>,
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
    podcastClipShakeEnabled: true,
    podcastProxyPlaybackEnabled: false,
    notificationsEnabled: false,
    reminderTime: "09:00",
    betaFeaturesEnabled: false,
    liveAssistantModel: null,
    autoPronounce: false,
    lookupPronunciationSource: "client" as "client" | "server",
    lookupPronunciationServerProvider: "default",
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
  useIsFocused: () => true,
  useNavigation: () => ({ isFocused: () => true }),
  usePathname: () => "/settings",
  useFocusEffect: (callback: () => void | (() => void)) => {
    focusEffects.callbacks.push(callback);
  },
  useRouter: () => ({
    back: settingsMocks.back,
    canGoBack: settingsMocks.canGoBack,
    push: settingsMocks.push,
    replace: settingsMocks.replace,
  }),
}));

vi.mock("expo-document-picker", () => ({
  getDocumentAsync: vi.fn(),
}));

vi.mock("lucide-react-native", () => ({
  AudioLines: () => null,
  ArrowLeftRight: () => null,
  Bell: () => null,
  BookOpen: () => null,
  Camera: () => null,
  Check: () => null,
  ChevronLeft: () => null,
  ChevronRight: () => null,
  Clock: () => null,
  Clock3: () => null,
  CircleCheck: () => null,
  CircleHelp: () => null,
  Cloud: () => null,
  Copy: () => null,
  Database: () => null,
  Download: () => null,
  Gauge: () => null,
  ShieldCheck: () => null,
  Vibrate: () => null,
  SlidersHorizontal: () => null,
  Info: () => null,
  Key: () => null,
  ListChecks: () => null,
  LogOut: () => null,
  Languages: () => null,
  Mic: () => null,
  Plus: () => null,
  Palette: () => null,
  RefreshCw: () => null,
  RotateCw: () => null,
  Trash2: () => null,
  Upload: () => null,
  User: () => null,
  FlaskConical: () => null,
  Volume2: () => null,
  WholeWord: () => null,
  Highlighter: () => null,
  Zap: () => null,
  Link2: () => null,
  MessagesSquare: () => null,
  NotebookText: () => null,
  ScrollText: () => null,
  Tag: () => null,
  Repeat2: () => null,
  Eye: () => null,
  X: () => null,
}));

vi.mock("../../components/ui/DirectionalIcons", async (original) => {
  const { View } = await import("react-native");
  return {
    ...(await original<
      typeof import("../../components/ui/DirectionalIcons")
    >()),
    ForwardChevronIcon: () => <View testID="forward-chevron" />,
  };
});

vi.mock("@expo/ui", async () => {
  const { Text, View } = await import("react-native");

  const Host = ({
    children,
    ignoreSafeArea,
    style,
  }: {
    children?: React.ReactNode;
    ignoreSafeArea?: string;
    style?: unknown;
  }) => {
    expoUiMockState.hostStyles.push(style);
    expoUiMockState.hostSafeAreaModes.push(ignoreSafeArea);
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
    const accessibilityLabel = (
      modifiers as { type: string; label?: string }[] | undefined
    )?.find((modifier) => modifier.type === "accessibilityLabel")?.label;
    return (
      <Text
        accessibilityRole="checkbox"
        accessibilityLabel={accessibilityLabel}
        onPress={() => !disabled && onValueChange?.(!value)}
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
  semantics: (value: unknown) => ({ type: "semantics", value }),
  testID: (value: string) => ({ type: "testID", value }),
  width: (value: number) => ({ type: "width", value }),
}));

vi.mock("expo-image-picker", () => ({
  requestMediaLibraryPermissionsAsync:
    settingsMocks.requestMediaLibraryPermissionsAsync,
  launchImageLibraryAsync: settingsMocks.launchImageLibraryAsync,
}));

vi.mock("expo-file-system/legacy", () => ({
  getInfoAsync: settingsMocks.getInfoAsync,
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
    onChange,
    selectedIndex,
    style,
    values,
  }: {
    onChange?: (event: {
      nativeEvent: { selectedSegmentIndex: number };
    }) => void;
    selectedIndex?: number;
    style?: unknown;
    values?: string[];
  }) => {
    expoUiMockState.segmentedControlProps.push({
      selectedIndex,
      style,
      values,
    });
    return (
      <View>
        {values?.map((value, selectedSegmentIndex) => (
          <Text
            accessibilityRole="button"
            key={value}
            onPress={() =>
              onChange?.({ nativeEvent: { selectedSegmentIndex } })
            }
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

vi.mock("@noquitlingo/api", async (original) => {
  const actual = await original<typeof import("@noquitlingo/api")>();
  return {
    ...actual,
    apiGet: vi.fn(async (path: string, options?: { signal?: AbortSignal }) => {
      if (path === "/api/settings/wordbooks?learning_language=en")
        return {
          learning_language: "en",
          ...(await settingsMocks.getWordbooks(options)),
        };
      if (/^\/api\/settings\/wordbooks\/\d+\/entries\?/.test(path))
        return settingsMocks.getWordbookPage(path, options);
      throw new Error(`Unexpected settings acquisition: ${path}`);
    }),
    apiPost: settingsMocks.apiPost,
    readClientCapabilities: async () => ({
      schema_version: 1,
      backend_version: null,
      features: await settingsMocks.capabilities(),
    }),
    authFetch: vi.fn(async (path: string) => {
      if (path !== "/api/dictionary/sources") {
        throw new Error(`Unexpected settings snapshot: ${path}`);
      }
      const response = await settingsMocks.listSources();
      if (response instanceof Response) return response;
      return new Response(
        JSON.stringify({
          ...response,
          runtime: {
            state: response.items.length ? "ready" : "unconfigured",
            source_count: response.items.length,
            queryable_source_count: response.items.filter(
              (item: DictionarySourceSummary) =>
                item.status === "ready" && item.capabilities.includes("entry"),
            ).length,
            issues: [],
            ...response.runtime,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }),
    authService: Object.assign(Object.create(actual.authService), {
      getBaseUrl: () => "https://backend.test",
      uploadAvatar: settingsMocks.uploadAvatar,
      deleteAccount: settingsMocks.deleteAccount,
      getSessionScope: () => settingsMocks.cache?.getScope() ?? null,
      getAccessToken: settingsMocks.getAccessToken,
      isTokenExpired: settingsMocks.isTokenExpired,
      refreshAccessToken: settingsMocks.refreshAccessToken,
      captureRuntimeGuard: () => {
        const epoch = settingsMocks.runtimeEpoch;
        return () => epoch === settingsMocks.runtimeEpoch;
      },
      captureLocalAdmissionGuard: () => {
        const epoch = settingsMocks.runtimeEpoch;
        const admission = settingsMocks.cache?.getAdmission();
        return () =>
          epoch === settingsMocks.runtimeEpoch &&
          !!admission &&
          admission === settingsMocks.cache?.getAdmission();
      },
      subscribeAccessToken: (listener: (token: string | null) => void) => {
        settingsMocks.tokenListeners.add(listener);
        return () => settingsMocks.tokenListeners.delete(listener);
      },
    }),
    dictionaryApi: {
      ...actual.dictionaryApi,
      listSources: settingsMocks.listSources,
    },
  };
});

vi.mock("../../lib/activeWordbookSnapshot", () => ({
  detachActiveWordbookSnapshot: settingsMocks.detachActiveWordbookSnapshot,
  refreshActiveWordbookSnapshot: () => settingsMocks.getActiveWordbookEntries(),
}));

vi.mock("@noquitlingo/store", async () => {
  const ReactModule = await import("react");

  const authState = {
    logout: settingsMocks.logout,
    get user() {
      return settingsMocks.user;
    },
    get sessionScope() {
      return settingsMocks.cache?.getScope() ?? null;
    },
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
    setLiveAssistantModel: settingsMocks.setLiveAssistantModel,
    setPodcastSpeed: vi.fn(),
    setPodcastClipShakeEnabled: (podcastClipShakeEnabled: boolean) => {
      storeMockState.settings = {
        ...storeMockState.settings,
        podcastClipShakeEnabled,
      };
      notifySettingsListeners();
    },
    setPodcastProxyPlaybackEnabled: vi.fn(),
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
    setLookupPronunciationSource: (
      lookupPronunciationSource: "client" | "server",
    ) => {
      settingsMocks.setLookupPronunciationSource(lookupPronunciationSource);
      storeMockState.settings = {
        ...storeMockState.settings,
        lookupPronunciationSource,
      };
      notifySettingsListeners();
    },
    setLookupPronunciationServerProvider: (
      lookupPronunciationServerProvider: string,
    ) => {
      settingsMocks.setLookupPronunciationServerProvider(
        lookupPronunciationServerProvider,
      );
      storeMockState.settings = {
        ...storeMockState.settings,
        lookupPronunciationServerProvider,
      };
      notifySettingsListeners();
    },
    setMarkerModePrefetchExplanation: vi.fn(),
    setReadingWordWiseEnabled: (readingWordWiseEnabled: boolean) => {
      storeMockState.settings = {
        ...storeMockState.settings,
        readingWordWiseEnabled,
      };
      notifySettingsListeners();
    },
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
      storeMockState.settings = {
        ...storeMockState.settings,
        collocationDisplayLevel,
      };
      notifySettingsListeners();
    },
    setFocusListeningQuickMarkEnabled: vi.fn(),
    setFocusListeningTranscriptRevealOnDemand: vi.fn(),
    setUnclearMarkAutoReplayCount: (unclearMarkAutoReplayCount: number) => {
      storeMockState.settings = {
        ...storeMockState.settings,
        unclearMarkAutoReplayCount,
      };
      notifySettingsListeners();
    },
    setUnclearMarkRevealContextOnFinalReplay: (value: boolean) => {
      storeMockState.settings = {
        ...storeMockState.settings,
        unclearMarkRevealContextOnFinalReplay: value,
      };
      notifySettingsListeners();
    },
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
    useAuthStore: (select?: (state: typeof authState) => unknown) =>
      select ? select(authState) : authState,
    useSettingsStore: (
      select?: (
        state: typeof storeMockState.settings & typeof settingsActions,
      ) => unknown,
    ) => {
      ReactModule.useSyncExternalStore(
        (listener) => {
          storeMockState.listeners.add(listener);
          return () => storeMockState.listeners.delete(listener);
        },
        () => storeMockState.settings,
        () => storeMockState.settings,
      );
      const state = { ...storeMockState.settings, ...settingsActions };
      return select ? select(state) : state;
    },
  };
});

vi.mock("../../../src/lib/platform-init", () => ({
  getApiBaseUrl: () => "https://backend.test",
  activateMobileAccountById: settingsMocks.activateMobileAccountById,
  readMobileAccountRegistry: settingsMocks.readMobileAccountRegistry,
  removeMobileAccountById: settingsMocks.removeMobileAccountById,
}));

vi.mock("../../../src/features/podcast/podcastPlaybackCache", () => ({
  clearPodcastPlaybackCache: settingsMocks.clearPodcastPlaybackCache,
  getPodcastPlaybackCacheInfo: settingsMocks.getPodcastPlaybackCacheInfo,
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
      dictionarySources: DictionarySourceSummary[];
      dictionaryRuntimeState?: DictionaryRuntimeState;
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

vi.mock("../../../modules/local-dictionaries", () => ({
  isLocalDictionaryAvailable: settingsMocks.deviceDictionaryAvailable,
  localDictionaryPort: {
    available: true,
    request: settingsMocks.readDeviceDictionaryCatalog,
    subscribe: (listener: () => void) => {
      settingsMocks.deviceCatalogListeners.add(listener);
      return () => settingsMocks.deviceCatalogListeners.delete(listener);
    },
  },
}));

// Native interactions have dedicated Jest coverage; keep the unified surface's
// title and account-owned source slot in these Settings composition checks.
vi.mock("./DeviceDictionarySettings", async () => {
  const { Text } = await import("react-native");
  const { useI18n } = await import("@noquitlingo/i18n/react");
  return {
    DeviceDictionarySettings: ({
      onlineSources,
    }: {
      onlineSources?: {
        content: (controls: {
          allowed: boolean;
          ready: boolean;
          enable: (save: () => Promise<void> | void) => Promise<boolean>;
          disable: () => Promise<boolean>;
        }) => React.ReactNode;
      };
    }) => {
      const { t } = useI18n();
      return (
        <>
          <Text>{t("settings:dictionaries.title")}</Text>
          {onlineSources?.content({
            allowed: true,
            ready: true,
            enable: async (save) => {
              await save();
              return true;
            },
            disable: async () => true,
          })}
        </>
      );
    },
  };
});

vi.mock("../../../src/features/settings/DesignSystemSettingsRow", () => ({
  DesignSystemSettingsRow: () => null,
}));

import SettingsScreen, {
  AccountSettingsScreen,
  BackendSettingsScreen,
  BetaFeaturesSettingsScreen,
  DictionariesSettingsScreen,
  PreferencesSettingsScreen,
  LearningSettingsScreen,
  PodcastSettingsScreen,
  WordbooksSettingsScreen,
} from "./SettingsScreens";
import ChangePasswordScreen from "./ChangePasswordScreen";
import { DeleteOnlineAccount } from "./DeleteOnlineAccount";
import AboutSettingsScreen from "../../../app/settings/about";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const managedAvatarPath =
  "/api/auth/avatars/1d4bf992-a10a-4564-970a-f32ef023b13a";
const selectedAvatar = {
  canceled: false,
  assets: [{ fileSize: 1024, uri: "file:///cache/cropped-avatar.jpg" }],
};
class ExpoLikeFormData {
  private readonly parts: [string, unknown][] = [];
  append(name: string, value: unknown) {
    this.parts.push([name, value]);
  }
  entries() {
    return this.parts[Symbol.iterator]();
  }
}
const accountScope = (account: string) =>
  createCacheScope("https://backend.test", account);
let local: MobileLocalFixture;
let removeVocabulary: () => void;
const recipes = new Map<string, PreparationRecipe>();
function renderWithProviders(element: React.ReactElement) {
  return renderWithSafeArea(element, { wrapper: local.wrapper });
}

function mockFeedbackCapability(enabled: boolean) {
  return settingsMocks.capabilities.mockResolvedValue({
    feedback: enabled
      ? {
          state: "available",
          max_message_chars: 5_000,
          max_screenshots: 3,
          max_screenshot_bytes: 5 * 1024 * 1024,
          retention_days: 30,
        }
      : null,
  });
}

const book = (
  id: number,
  name: string,
  count: number,
  active: boolean,
): WordbookSummary => ({
  learning_language: "en",
  id,
  lifetime_id: `11111111-1111-4111-8111-${String(id).padStart(12, "0")}`,
  name,
  word_count: count,
  phrase_count: 0,
  entry_count: count,
  is_active: active,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});
async function prepareWordbookEntries() {
  await recipes.get("wordbooks:entries:en")!.run(await local.runtime.context());
}
async function reopenWordbooks() {
  await cleanupAsync();
  removeVocabulary();
  const scope = settingsMocks.cache!.getScope();
  settingsMocks.cache!.dispose();
  const nextCache = new ClientReadCache(createMemoryCacheStorage());
  nextCache.setScope(scope);
  settingsMocks.cache = nextCache;
  await local.reopen(nextCache);
  removeVocabulary = registerVocabulary(local.runtime);
  return wordbooksLocalResource().read(await local.runtime.context());
}
function switchAvatarAccount(scope: string | null) {
  settingsMocks.runtimeEpoch += 1;
  settingsMocks.cache!.setScope(scope === null ? null : accountScope(scope));
}

async function settleAsyncStateUpdates() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await flushMicrotasks();
  });
}

describe("SettingsScreen saved accounts", () => {
  let unbindCapabilities: () => void;
  afterEach(async () => {
    await cleanupAsync();
    unbindCapabilities();
    removeVocabulary?.();
    local?.dispose();
    settingsMocks.cache?.dispose();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(useBetaOptInAvailable).mockReturnValue(false);
    settingsMocks.canGoBack.mockReturnValue(true);
    settingsMocks.dictionarySectionProps = null;
    settingsMocks.expoFileUris = [];
    settingsMocks.cache = new ClientReadCache(createMemoryCacheStorage());
    settingsMocks.cache.setScope(accountScope("account-a"));
    settingsMocks.runtimeEpoch = 0;
    settingsMocks.tokenListeners.clear();
    unbindCapabilities = bindClientPolicyAdmission(settingsMocks.cache);
    settingsMocks.user = { email: "reader@test.com", avatar_url: null };
    settingsMocks.getAccessToken.mockReset().mockResolvedValue("avatar-token");
    settingsMocks.capabilities.mockReset().mockResolvedValue({});
    settingsMocks.isTokenExpired.mockReset().mockResolvedValue(false);
    settingsMocks.refreshAccessToken.mockReset().mockResolvedValue(undefined);
    settingsMocks.avatarFetch.mockReset().mockImplementation(
      async () =>
        new Response(new Uint8Array([1, 2, 3]), {
          headers: { "content-type": "image/webp", "content-length": "3" },
        }),
    );
    settingsMocks.avatarDecode.mockReset().mockImplementation(() => ({
      width: () => 512,
      height: () => 512,
      dispose: vi.fn(),
    }));
    settingsMocks.getInfoAsync
      .mockReset()
      .mockResolvedValue({ exists: true, size: 1024 });
    settingsMocks.requestMediaLibraryPermissionsAsync
      .mockReset()
      .mockResolvedValue({ granted: true });
    settingsMocks.launchImageLibraryAsync
      .mockReset()
      .mockResolvedValue(selectedAvatar);
    settingsMocks.uploadAvatar.mockReset().mockResolvedValue({});
    settingsMocks.showNativeAlert.mockResolvedValue(undefined);
    vi.stubGlobal("FormData", ExpoLikeFormData);
    expoUiMockState.hostStyles = [];
    expoUiMockState.hostSafeAreaModes = [];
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
    storeMockState.settings.backendOverrideEnabled = false;
    storeMockState.settings.backendBaseUrl = "";
    storeMockState.settings.ttsRate = 1;
    storeMockState.settings.podcastSpeed = 1;
    storeMockState.settings.podcastClipShakeEnabled = true;
    storeMockState.settings.autoPronounce = false;
    storeMockState.settings.lookupPronunciationSource = "client";
    storeMockState.settings.lookupPronunciationServerProvider = "default";
    storeMockState.settings.readingWordWiseEnabled = false;
    storeMockState.settings.readingWordWiseIncludeUnhighlightedCollocations = false;
    storeMockState.settings.collocationDisplayLevel = "core";
    storeMockState.settings.unclearMarkAutoReplayCount = 2;
    storeMockState.settings.unclearMarkRevealContextOnFinalReplay = true;
    storeMockState.settings.enabledDictionarySourceIds = [];
    storeMockState.settings.contextualLookupMaxTurns = 10;
    settingsMocks.getWordbooks.mockResolvedValue({ items: [] });
    settingsMocks.getActiveWordbookEntries.mockResolvedValue({
      notModified: false,
      etag: null,
      snapshot: { words: [], phrases: [], total: 0 },
    });
    settingsMocks.listSources.mockResolvedValue({ items: [] });
    settingsMocks.deviceDictionaryAvailable.mockReturnValue(false);
    settingsMocks.readDeviceDictionaryCatalog.mockReset();
    settingsMocks.getPodcastPlaybackCacheInfo.mockResolvedValue({
      available: false,
      maxSizeBytes: 0,
      sizeBytes: 0,
    });
    settingsMocks.confirmNativeDialog.mockResolvedValue(false);
    settingsMocks.refreshUser.mockResolvedValue(undefined);
    settingsMocks.apiPost
      .mockReset()
      .mockRejectedValue(new TypeError("offline"));
    settingsMocks.getWordbookPage
      .mockReset()
      .mockImplementation(async (path: string) => {
        const { searchParams } = new URL(path, "https://backend.test");
        return {
          learning_language: searchParams.get("learning_language"),
          book_id: Number(path.split("/")[4]),
          book_lifetime_id: searchParams.get("book_lifetime_id"),
          revision: "wordbook-revision-1",
          next_offset: null,
          words: Array.from({ length: 12 }, (_, index) => `word-${index}`),
          phrases: [],
        };
      });
    local = await createMobileLocalFixture(settingsMocks.cache);
    // Exercise foreground synchronization explicitly without starting recurring
    // preparation timers or any native storage/service owner.
    vi.spyOn(local.runtime, "wake").mockImplementation(() => undefined);
    recipes.clear();
    const register = local.runtime.registerRecipe.bind(local.runtime);
    vi.spyOn(local.runtime, "registerRecipe").mockImplementation((recipe) => {
      recipes.set(recipe.id, recipe);
      return register(recipe);
    });
    removeVocabulary = registerVocabulary(local.runtime);
    local.runtime.setAvailable(true);
    vi.spyOn(userSettingsApi, "setWordbookActive");
    vi.spyOn(userSettingsApi, "deleteWordbook");
  });

  it("uploads a cropped JPEG as an Expo file-backed form part", async () => {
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
    expect(settingsMocks.uploadAvatar.mock.calls[0][1].signal).toBeInstanceOf(
      AbortSignal,
    );
  });

  it.each([
    { element: <SettingsScreen />, size: 48 },
    { element: <AccountSettingsScreen />, size: 80 },
  ])(
    "renders the Settings and Account avatars through the admitted private leaf",
    async ({ element, size }) => {
      settingsMocks.user.avatar_url = managedAvatarPath;
      renderWithProviders(element);
      const image = await screen.findByTestId("settings-profile-picture");
      expect(settingsMocks.avatarFetch).toHaveBeenCalledWith(
        `https://backend.test${managedAvatarPath}`,
        expect.objectContaining({
          headers: {
            Authorization: "Bearer avatar-token",
            Accept: "image/webp",
            "Cache-Control": "no-store",
          },
          credentials: "omit",
          redirect: "error",
        }),
      );
      expect(StyleSheet.flatten(image.props.style)).toMatchObject({
        width: size,
        height: size,
      });
      expect(screen.queryByText("R")).toBeNull();
      await act(async () => switchAvatarAccount(null));
      expect(screen.queryByTestId("settings-profile-picture")).toBeNull();
      expect(screen.getByText("R")).toBeTruthy();
    },
  );

  it("keeps the stored avatar intact across Account entry, return, and a fresh screen mount", async () => {
    settingsMocks.user.avatar_url = managedAvatarPath;
    const view = renderWithProviders(<SettingsScreen />);
    const initial = await screen.findByTestId("settings-profile-picture");
    const pixels = initial.findByType("SkiaImage" as never).props.image;

    fireEvent.press(screen.getByTestId("settings-category-account"));
    expect(settingsMocks.push).toHaveBeenCalledWith("/settings/account");

    for (const element of [
      <AccountSettingsScreen />,
      <SettingsScreen />,
      <SettingsScreen key="reopened" />,
    ]) {
      view.rerender(element);
      const image = screen.getByTestId("settings-profile-picture");
      expect(image.findByType("SkiaImage" as never).props.image).toBe(pixels);
      expect(screen.queryByText("R")).toBeNull();
    }

    expect(settingsMocks.avatarFetch).toHaveBeenCalledTimes(1);
    expect(settingsMocks.user.avatar_url).toBe(managedAvatarPath);
    expect(settingsMocks.uploadAvatar).not.toHaveBeenCalled();
    expect(
      settingsMocks.requestMediaLibraryPermissionsAsync,
    ).not.toHaveBeenCalled();
    expect(settingsMocks.refreshUser).not.toHaveBeenCalled();
  });

  it("requires admission before opening a native permission prompt", async () => {
    settingsMocks.cache!.setScope(null);
    renderWithProviders(<AccountSettingsScreen />);
    fireEvent.press(await screen.findByLabelText("Choose profile picture"));
    expect(
      settingsMocks.requestMediaLibraryPermissionsAsync,
    ).not.toHaveBeenCalled();
  });

  it("claims the attempt before permission and blocks duplicate same-tick callbacks", async () => {
    const permission = deferred<{ granted: boolean }>();
    settingsMocks.requestMediaLibraryPermissionsAsync.mockReturnValueOnce(
      permission.promise,
    );
    renderWithProviders(<AccountSettingsScreen />);
    const press = (await screen.findByLabelText("Choose profile picture")).props
      .onPress;
    act(() => {
      press();
      press();
    });
    expect(
      settingsMocks.requestMediaLibraryPermissionsAsync,
    ).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Choose profile picture").props.disabled).toBe(
      true,
    );
    await act(async () => permission.resolve({ granted: true }));
    await waitFor(() =>
      expect(settingsMocks.refreshUser).toHaveBeenCalledTimes(1),
    );
    expect(settingsMocks.uploadAvatar).toHaveBeenCalledTimes(1);
  });

  const avatarStages = [
    "permission",
    "dialog",
    "picker",
    "file-info",
    "upload",
    "refresh",
  ] as const;
  describe.each(["account round trip", "runtime", "unmount"])(
    "avatar retirement on %s",
    (retirement) => {
      it.each(avatarStages)(
        "discards the late %s result and all subsequent effects",
        async (stage) => {
          const waiting = deferred<unknown>();
          const openSettings = vi.spyOn(Linking, "openSettings");
          const stageMock = {
            permission: settingsMocks.requestMediaLibraryPermissionsAsync,
            dialog: settingsMocks.confirmNativeDialog,
            picker: settingsMocks.launchImageLibraryAsync,
            "file-info": settingsMocks.getInfoAsync,
            upload: settingsMocks.uploadAvatar,
            refresh: settingsMocks.refreshUser,
          }[stage];
          stageMock.mockReturnValueOnce(waiting.promise);
          if (stage === "dialog")
            settingsMocks.requestMediaLibraryPermissionsAsync.mockResolvedValue(
              { granted: false },
            );
          if (stage === "file-info")
            settingsMocks.launchImageLibraryAsync.mockResolvedValue({
              canceled: false,
              assets: [{ uri: "file:///private/late-avatar.jpg" }],
            });
          const view = renderWithProviders(<AccountSettingsScreen />);
          fireEvent.press(
            await screen.findByLabelText("Choose profile picture"),
          );
          await waitFor(() => expect(stageMock).toHaveBeenCalledTimes(1));
          const signal: AbortSignal | undefined =
            stage === "dialog"
              ? stageMock.mock.calls[0][0].signal
              : settingsMocks.uploadAvatar.mock.calls[0]?.[1].signal;

          if (retirement === "unmount") view.unmount();
          else
            act(() => {
              if (retirement === "runtime") {
                settingsMocks.runtimeEpoch += 1;
                // No cache event: guards must still reject the asynchronous result.
              } else {
                switchAvatarAccount("account-b");
                switchAvatarAccount("account-a");
              }
            });
          if (retirement !== "runtime" && signal)
            expect(signal.aborted).toBe(true);
          const result = {
            permission: { granted: false },
            dialog: true,
            picker: selectedAvatar,
            "file-info": { exists: true, size: 100 * 1024 * 1024 },
            upload: {},
            refresh: undefined,
          }[stage];
          await act(async () => {
            waiting.resolve(result);
            await flushMicrotasks();
          });
          expect(settingsMocks.uploadAvatar).toHaveBeenCalledTimes(
            stage === "upload" || stage === "refresh" ? 1 : 0,
          );
          expect(settingsMocks.refreshUser).toHaveBeenCalledTimes(
            stage === "refresh" ? 1 : 0,
          );
          expect(settingsMocks.confirmNativeDialog).toHaveBeenCalledTimes(
            stage === "dialog" ? 1 : 0,
          );
          expect(settingsMocks.launchImageLibraryAsync).toHaveBeenCalledTimes(
            stage === "permission" || stage === "dialog" ? 0 : 1,
          );
          expect(settingsMocks.showNativeAlert).not.toHaveBeenCalled();
          expect(settingsMocks.showNativeNotice).not.toHaveBeenCalled();
          expect(openSettings).not.toHaveBeenCalled();
          if (signal) expect(signal.aborted).toBe(true);
        },
      );
    },
  );

  it.each(["resolve", "reject"])(
    "does not let an old upload %s clear a newer attempt or publish an error",
    async (settlement) => {
      const old = deferred<unknown>();
      const newer = deferred<unknown>();
      settingsMocks.uploadAvatar
        .mockReturnValueOnce(old.promise)
        .mockReturnValueOnce(newer.promise);
      renderWithProviders(<AccountSettingsScreen />);
      const oldPress = (await screen.findByLabelText("Choose profile picture"))
        .props.onPress;
      act(() => oldPress());
      await waitFor(() =>
        expect(settingsMocks.uploadAvatar).toHaveBeenCalledTimes(1),
      );
      const oldSignal = settingsMocks.uploadAvatar.mock.calls[0][1].signal;
      await act(async () => {
        switchAvatarAccount("account-b");
        switchAvatarAccount("account-a");
      });
      expect(oldSignal.aborted).toBe(true);
      act(() => oldPress());
      expect(
        settingsMocks.requestMediaLibraryPermissionsAsync,
      ).toHaveBeenCalledTimes(1);
      fireEvent.press(screen.getByLabelText("Choose profile picture"));
      await waitFor(() =>
        expect(settingsMocks.uploadAvatar).toHaveBeenCalledTimes(2),
      );
      await act(async () => {
        if (settlement === "resolve") old.resolve({});
        else old.reject(new Error("account A /private/secret failed"));
        await flushMicrotasks();
      });
      expect(settingsMocks.showNativeAlert).not.toHaveBeenCalled();
      expect(settingsMocks.refreshUser).not.toHaveBeenCalled();
      expect(
        screen.getByLabelText("Choose profile picture").props.disabled,
      ).toBe(true);
      expect(settingsMocks.uploadAvatar.mock.calls[1][1].signal.aborted).toBe(
        false,
      );
      await act(async () => {
        newer.resolve({});
        await flushMicrotasks();
      });
      expect(settingsMocks.refreshUser).toHaveBeenCalledTimes(1);
      expect(
        screen.getByLabelText("Choose profile picture").props.disabled,
      ).toBe(false);
    },
  );

  it("does not let a retired profile refresh release a newer upload", async () => {
    const oldRefresh = deferred<void>();
    const newer = deferred<unknown>();
    settingsMocks.uploadAvatar
      .mockResolvedValueOnce({})
      .mockReturnValueOnce(newer.promise);
    settingsMocks.refreshUser.mockReturnValueOnce(oldRefresh.promise);
    renderWithProviders(<AccountSettingsScreen />);
    fireEvent.press(await screen.findByLabelText("Choose profile picture"));
    await waitFor(() =>
      expect(settingsMocks.refreshUser).toHaveBeenCalledTimes(1),
    );
    await act(async () => {
      switchAvatarAccount("account-b");
      switchAvatarAccount("account-a");
    });
    fireEvent.press(screen.getByLabelText("Choose profile picture"));
    await waitFor(() =>
      expect(settingsMocks.uploadAvatar).toHaveBeenCalledTimes(2),
    );
    await act(async () => oldRefresh.resolve());
    expect(screen.getByLabelText("Choose profile picture").props.disabled).toBe(
      true,
    );
    expect(settingsMocks.showNativeAlert).not.toHaveBeenCalled();
    expect(settingsMocks.uploadAvatar.mock.calls[1][1].signal.aborted).toBe(
      false,
    );
    await act(async () => {
      newer.resolve({});
      await flushMicrotasks();
    });
    expect(settingsMocks.refreshUser).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText("Choose profile picture").props.disabled).toBe(
      false,
    );
  });

  it("offers settings for admitted permission denial and releases a cancelled picker", async () => {
    const openSettings = vi.spyOn(Linking, "openSettings");
    settingsMocks.requestMediaLibraryPermissionsAsync.mockResolvedValueOnce({
      granted: false,
    });
    settingsMocks.confirmNativeDialog.mockResolvedValueOnce(true);
    settingsMocks.launchImageLibraryAsync.mockResolvedValueOnce({
      canceled: true,
      assets: null,
    });
    renderWithProviders(<AccountSettingsScreen />);
    fireEvent.press(await screen.findByLabelText("Choose profile picture"));
    await waitFor(() => expect(openSettings).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        screen.getByLabelText("Choose profile picture").props.disabled,
      ).toBe(false),
    );
    fireEvent.press(screen.getByLabelText("Choose profile picture"));
    await waitFor(() =>
      expect(settingsMocks.launchImageLibraryAsync).toHaveBeenCalledTimes(1),
    );
    expect(settingsMocks.uploadAvatar).not.toHaveBeenCalled();
    expect(settingsMocks.showNativeAlert).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Choose profile picture").props.disabled).toBe(
      false,
    );
  });

  it("retires an upload signal on a runtime token notification before admission catches up", async () => {
    const upload = deferred<unknown>();
    settingsMocks.uploadAvatar.mockReturnValueOnce(upload.promise);
    renderWithProviders(<AccountSettingsScreen />);
    fireEvent.press(await screen.findByLabelText("Choose profile picture"));
    await waitFor(() =>
      expect(settingsMocks.uploadAvatar).toHaveBeenCalledTimes(1),
    );
    const signal = settingsMocks.uploadAvatar.mock.calls[0][1].signal;
    act(() => {
      settingsMocks.runtimeEpoch += 1;
      for (const listener of settingsMocks.tokenListeners) listener(null);
    });
    expect(signal.aborted).toBe(true);
    await act(async () => upload.resolve({}));
    expect(settingsMocks.refreshUser).not.toHaveBeenCalled();
  });

  it("keeps safe localized upload errors and allows another attempt", async () => {
    settingsMocks.uploadAvatar.mockRejectedValueOnce(
      new Error("private/token/file"),
    );
    renderWithProviders(<AccountSettingsScreen />);
    fireEvent.press(await screen.findByLabelText("Choose profile picture"));
    await waitFor(() =>
      expect(settingsMocks.showNativeAlert).toHaveBeenCalledTimes(1),
    );
    expect(settingsMocks.showNativeAlert.mock.calls[0][0]).toMatchObject({
      title: { id: "auth:account.errors.avatarTitle" },
      message: { id: "auth:account.errors.avatarMessage" },
    });
    expect(
      JSON.stringify(settingsMocks.showNativeAlert.mock.calls),
    ).not.toContain("private/token/file");
    await waitFor(() =>
      expect(
        screen.getByLabelText("Choose profile picture").props.disabled,
      ).toBe(false),
    );
    fireEvent.press(screen.getByLabelText("Choose profile picture"));
    await waitFor(() =>
      expect(settingsMocks.refreshUser).toHaveBeenCalledTimes(1),
    );
  });

  it("shows file-size guidance only for the admitted selection", async () => {
    settingsMocks.launchImageLibraryAsync.mockResolvedValue({
      canceled: false,
      assets: [{ uri: "file:///cache/large.jpg" }],
    });
    settingsMocks.getInfoAsync.mockResolvedValue({
      exists: true,
      size: 100 * 1024 * 1024,
    });
    renderWithProviders(<AccountSettingsScreen />);
    fireEvent.press(await screen.findByLabelText("Choose profile picture"));
    await waitFor(() =>
      expect(settingsMocks.showNativeNotice).toHaveBeenCalledWith({
        message: { id: "auth:account.avatar.tooLargeNotice" },
        tone: "warning",
      }),
    );
    expect(settingsMocks.uploadAvatar).not.toHaveBeenCalled();
  });

  it("returns from standalone settings to the previous screen", async () => {
    renderWithProviders(<SettingsScreen backToPrevious />);

    fireEvent.press(await screen.findByLabelText("Back"));

    expect(settingsMocks.back).toHaveBeenCalledTimes(1);
    expect(settingsMocks.replace).not.toHaveBeenCalled();
  });

  it("returns to Home when settings has no navigation history", async () => {
    settingsMocks.canGoBack.mockReturnValue(false);
    renderWithProviders(<SettingsScreen />);

    fireEvent.press(await screen.findByLabelText("Back"));

    expect(settingsMocks.replace).toHaveBeenCalledWith("/(tabs)/nav");
    expect(settingsMocks.back).not.toHaveBeenCalled();
  });

  it("shows only settings categories on the first layer", async () => {
    const feedbackCapability = mockFeedbackCapability(true);
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    renderWithProviders(<SettingsScreen />);

    const accountCard = await screen.findByLabelText(
      "Account, reader@test.com, No server selected",
    );
    expect(within(accountCard).getByText("reader@test.com")).toBeTruthy();
    expect(screen.queryByText("Account")).toBeNull();
    expect(screen.getByText("App & UI")).toBeTruthy();
    expect(screen.getByText("Learning")).toBeTruthy();
    expect(screen.getByText("Content & Playback")).toBeTruthy();
    expect(screen.getByText("System")).toBeTruthy();
    expect(screen.getByText("Preferences")).toBeTruthy();
    expect(screen.getByText("Learning & intensive listening")).toBeTruthy();
    expect(screen.getByText("Shared Wordbooks")).toBeTruthy();
    expect(screen.queryByText("Settings")).toBeNull();
    expect(screen.queryByText("Categories")).toBeNull();
    expect(screen.queryByText("Play pronunciation on lookup")).toBeNull();
    expect(screen.queryByText("Speech Speed")).toBeNull();
    expect(screen.queryByText("Send feedback")).toBeNull();
    expect(feedbackCapability).not.toHaveBeenCalled();

    fireEvent.press(screen.getByText("Preferences"));
    expect(settingsMocks.push).toHaveBeenCalledWith("/settings/preferences");

    fireEvent.press(screen.getByTestId("settings-category-about"));
    expect(settingsMocks.push).toHaveBeenCalledWith("/settings/about");
  });

  it("hides the official server hostname in the active account summary and profile", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: "acct_1",
      migratedLegacy: true,
      accounts: [
        {
          id: "acct_1",
          email: "reader@test.com",
          backendBaseUrl: "https://api.noquitlingo.net",
          status: "active",
          createdAt: "2026-06-30T00:00:00.000Z",
          lastUsedAt: "2026-06-30T00:00:00.000Z",
        },
      ],
      tokensByAccountId: {},
    });

    const view = renderWithProviders(<SettingsScreen />);
    const accountCard = await screen.findByLabelText(
      "Account, reader@test.com",
    );
    expect(within(accountCard).queryByText("api.noquitlingo.net")).toBeNull();

    await view.rerender(<AccountSettingsScreen />);
    await screen.findByText("Delete account");
    expect(screen.getByText("reader@test.com")).toBeTruthy();
    expect(screen.queryByText("api.noquitlingo.net")).toBeNull();
  });

  it.each([true, false])(
    "shows About and gates its feedback action (enabled: %s)",
    async (enabled) => {
      const capability = mockFeedbackCapability(enabled);
      renderWithProviders(<AboutSettingsScreen />);

      expect(await screen.findByText("About")).toBeTruthy();
      await waitFor(() => expect(capability).toHaveBeenCalled());

      if (enabled) {
        fireEvent.press(await screen.findByLabelText("Send feedback"));
        expect(settingsMocks.push).toHaveBeenCalledWith("/settings/feedback");
      } else {
        expect(screen.queryByLabelText("Send feedback")).toBeNull();
        settingsMocks.canGoBack.mockReturnValue(false);
        fireEvent.press(screen.getByLabelText("Back to Settings"));
        expect(settingsMocks.replace).toHaveBeenCalledWith("/settings/home");
      }
    },
  );

  it("copies app metadata with an icon, hides Help Center, and keeps other About resources", () => {
    mockFeedbackCapability(false);
    settingsMocks.copyVersion.mockReset();
    renderWithProviders(<AboutSettingsScreen />);

    expect(screen.getByText("Version 2.4.6")).toBeTruthy();
    expect(screen.getByText("Build 314")).toBeTruthy();
    expect(screen.queryByText("NoQuitLingo", { exact: true })).toBeNull();
    expect(screen.queryByText("Copy version")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Copy version" }));

    expect(settingsMocks.copyVersion).toHaveBeenCalledExactlyOnceWith(
      "NoQuitLingo (iOS)\nVersion 2.4.6\nBuild 314",
    );
    expect(settingsMocks.showNativeNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        message: { id: "settings:about.copied" },
        tone: "success",
      }),
    );
    expect(screen.queryByText("Help Center")).toBeNull();
    expect(screen.queryByText("Coming soon")).toBeNull();
    expect(screen.queryByText("Updates & support")).toBeNull();
    expect(screen.queryByText("Legal & credits")).toBeNull();
    const openURL = vi.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    try {
      fireEvent.press(screen.getByRole("link", { name: "Terms of Use" }));
      fireEvent.press(screen.getByRole("link", { name: "Privacy Policy" }));
      expect(openURL.mock.calls).toEqual([
        ["https://noquitlingo.com/terms"],
        ["https://noquitlingo.com/privacy"],
      ]);
    } finally {
      openURL.mockRestore();
    }
    fireEvent.press(screen.getByLabelText("What's New"));
    expect(settingsMocks.push).toHaveBeenCalledWith("/settings/whats-new");
    fireEvent.press(screen.getByLabelText("Open-source licenses"));
    expect(settingsMocks.push).toHaveBeenCalledWith(
      "/settings/open-source-licenses",
    );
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
      "about",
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
      screen.getByRole("switch", { name: "Play pronunciation on lookup" }),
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

  it("counts ready device and managed dictionaries and follows native changes", async () => {
    const onlineSource: DictionarySourceSummary = {
      source_id: "managed",
      display_name: "Managed dictionary",
      kind: "free",
      format: "sqlite",
      capabilities: ["entry"],
      status: "ready",
      artifact_version: 1,
    };
    settingsMocks.listSources.mockResolvedValue({ items: [onlineSource] });
    storeMockState.settings.enabledDictionarySourceIds = [
      "managed",
      "managed",
      "no-longer-available",
    ];
    const source: DeviceSource = {
      installationId: "linked",
      folderId: "fixture",
      title: "Linked dictionary",
      enabled: true,
      order: 0,
      revision: "1",
      status: "ready",
      warnings: [],
      contentBytes: "1",
      indexBytes: "1",
      themeMode: "app",
    };
    const catalog: DeviceCatalog = {
      supported: true,
      qualified: false,
      folders: [{ folderId: "fixture", label: "Fixture", status: "ready" }],
      sources: [
        source,
        { ...source, installationId: "missing", status: "missing" },
      ],
    };
    let publishCatalog!: (response: {
      status: "ok";
      data: DeviceCatalog;
    }) => void;
    settingsMocks.deviceDictionaryAvailable.mockReturnValue(true);
    settingsMocks.readDeviceDictionaryCatalog.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          publishCatalog = resolve;
        }),
    );
    renderWithProviders(<SettingsScreen />);
    await waitFor(() => expect(settingsMocks.listSources).toHaveBeenCalled());
    expect(
      within(screen.getByTestId("settings-category-dictionaries")).queryByText(
        /enabled$/,
      ),
    ).toBeNull();

    await act(async () => publishCatalog({ status: "ok", data: catalog }));
    await waitFor(() => expect(screen.getByText("2 enabled")).toBeTruthy());

    settingsMocks.readDeviceDictionaryCatalog.mockResolvedValue({
      status: "ok",
      data: {
        ...catalog,
        sources: [{ ...source, enabled: false }, catalog.sources[1]],
      },
    });
    await act(async () => {
      for (const listener of settingsMocks.deviceCatalogListeners) listener();
    });
    await waitFor(() => expect(screen.getByText("1 enabled")).toBeTruthy());
  });

  it("retains the dictionary catalog after failed refresh and SQL reopen, but withdraws a denial", async () => {
    const source: DictionarySourceSummary = {
      source_id: "free_dictionary",
      display_name: "Free Dictionary",
      kind: "free",
      format: "sqlite",
      capabilities: ["entry"],
      status: "ready",
      artifact_version: 1,
    };
    settingsMocks.listSources.mockResolvedValue({ items: [source] });
    storeMockState.settings.enabledDictionarySourceIds = [source.source_id];
    const resource = snapshotLocalResource(
      "saved-results",
      dictionarySourcesResource(authFetch),
    );
    renderWithProviders(<DictionariesSettingsScreen />);
    await waitFor(() =>
      expect(settingsMocks.dictionarySectionProps).toMatchObject({
        dictionarySources: [source],
        dictionaryRuntimeState: "ready",
      }),
    );
    settingsMocks.listSources.mockRejectedValue(new TypeError("offline"));
    await act(async () => {
      await local.runtime.synchronize(resource, true).catch(() => undefined);
    });
    expect(settingsMocks.dictionarySectionProps).toMatchObject({
      dictionarySources: [source],
      dictionaryRuntimeState: "ready",
    });

    await reopenWordbooks();
    local.runtime.setAvailable(true);
    renderWithProviders(<DictionariesSettingsScreen />);
    await waitFor(() => {
      expect(local.runtime.refreshState(resource.id)).toBe("failed");
      expect(settingsMocks.dictionarySectionProps).toMatchObject({
        dictionarySources: [source],
        dictionaryRuntimeState: "ready",
      });
    });
    settingsMocks.listSources.mockResolvedValue(
      new Response(null, { status: 403 }),
    );
    await act(async () => {
      await local.runtime.synchronize(resource, true).catch(() => undefined);
    });
    await waitFor(() =>
      expect(settingsMocks.dictionarySectionProps).toMatchObject({
        dictionarySources: [],
        dictionaryRuntimeState: "unavailable",
      }),
    );
  });

  it("does not publish an old account's dictionary catalog into a new account", async () => {
    const pending = deferred<{ items: DictionarySourceSummary[] }>();
    settingsMocks.listSources
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValue(new TypeError("offline"));
    renderWithProviders(<DictionariesSettingsScreen />);
    await waitFor(() => expect(settingsMocks.listSources).toHaveBeenCalled());
    await act(async () => {
      switchAvatarAccount("account-b");
      pending.resolve({
        items: [
          {
            source_id: "local_account_a",
            display_name: "Account A dictionary",
            kind: "local",
            format: "sqlite",
            capabilities: ["entry"],
            status: "ready",
            artifact_version: 1,
          },
        ],
      });
    });
    await waitFor(() =>
      expect(settingsMocks.dictionarySectionProps).toMatchObject({
        dictionarySources: [],
        dictionaryRuntimeState: "unavailable",
      }),
    );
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

  it("shows one Learning heading and omits the keyboard shortcut setting", async () => {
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
    expect(screen.queryByText("Learning & intensive listening")).toBeNull();
    expect(screen.queryByText("Intensive listening shortcuts")).toBeNull();
    expect(screen.getByText("Pronunciation source")).toBeTruthy();
  });

  it("does not expose a haptic feedback preference", async () => {
    renderWithProviders(<PreferencesSettingsScreen />);
    await act(async () => {});
    expect(screen.queryByText("Haptic feedback")).toBeNull();
    expect(screen.queryByTestId("settings-haptic-feedback-switch")).toBeNull();
    expect(
      screen.getByRole("switch", { name: "Play pronunciation on lookup" }),
    ).toBeTruthy();
  });

  it("keeps Comics available in Beta settings when the server offers no Assistant", async () => {
    vi.mocked(useBetaOptInAvailable).mockReturnValue(true);
    storeMockState.settings.betaFeaturesEnabled = false;
    const view = renderWithProviders(<PreferencesSettingsScreen />);
    fireEvent.press(
      await screen.findByRole("button", { name: "Beta features" }),
    );
    expect(settingsMocks.push).toHaveBeenCalledWith("/settings/beta");

    await view.rerender(<BetaFeaturesSettingsScreen />);
    expect(screen.getByText("Beta features")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Live Assistant" })).toBeNull();
    fireEvent.press(screen.getByRole("switch", { name: "Comics" }));
    await waitFor(() =>
      expect(storeMockState.settings.betaFeaturesEnabled).toBe(true),
    );
    vi.mocked(useBetaOptInAvailable).mockImplementation(
      (key) => key === "beta-settings",
    );
    await view.rerender(<BetaFeaturesSettingsScreen />);
    fireEvent.press(screen.getByRole("switch", { name: "Comics" }));
    await waitFor(() =>
      expect(storeMockState.settings.betaFeaturesEnabled).toBe(false),
    );
    await view.rerender(<BetaFeaturesSettingsScreen />);
    expect(screen.queryByRole("switch", { name: "Comics" })).toBeNull();
  });

  it("offers a sole model on a remote HTTPS server and only saves it on explicit selection", async () => {
    vi.mocked(useBetaOptInAvailable).mockReturnValue(true);
    vi.spyOn(authService, "getBaseUrl").mockReturnValue(
      "https://learning.example",
    );
    vi.spyOn(assistantEntry, "useMobileAssistantEnabled").mockReturnValue([
      false,
      vi.fn(),
    ]);
    settingsMocks.capabilities.mockResolvedValue({
      live_assistant: {
        state: "available",
        surface: "api",
        models: [
          { id: "gemini-4-live", provider: "gemini", name: "Gemini 4 Live" },
        ],
      },
    });
    renderWithProviders(<BetaFeaturesSettingsScreen />);
    const option = await screen.findByText("Gemini 4 Live");
    expect(settingsMocks.setLiveAssistantModel).not.toHaveBeenCalled();
    fireEvent.press(option);
    expect(settingsMocks.setLiveAssistantModel).toHaveBeenCalledWith(
      "gemini-4-live",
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

    const selector = within(screen.getByTestId("settings-theme-control"));
    expect(
      selector.getByRole("button", { name: "Light", selected: true }),
    ).toBeTruthy();
    fireEvent.press(
      selector.getByRole("button", { name: "System", selected: false }),
    );

    expect(settingsMocks.setTheme).toHaveBeenCalledWith("system");
    expect(storeMockState.settings.theme).toBe("system");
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

  it("resolves the backend default and saves Kitten only when selected", async () => {
    const originalPlatform = Platform.OS;
    Platform.OS = "ios";
    settingsMocks.capabilities.mockResolvedValueOnce({
      speech_synthesis: {
        state: "available",
        default_provider: "edge",
        providers: ["edge", "deepgram", "kitten"],
      },
    });
    try {
      renderWithProviders(<LearningSettingsScreen />);
      expect(screen.queryByText("Server speech provider")).toBeNull();
      expect(settingsMocks.capabilities).not.toHaveBeenCalled();
      fireEvent.press(await screen.findByText("On the server"));
      expect(settingsMocks.setLookupPronunciationSource).toHaveBeenCalledWith(
        "server",
      );
      await screen.findByText("Deepgram");
      expect(
        expoUiMockState.swiftUIPickerProps.findLast(
          (props) => props.label === "Server speech provider",
        )?.selection,
      ).toBe("edge");
      expect(screen.queryByText("Server default")).toBeNull();
      expect(screen.queryByText("Configured worker")).toBeNull();
      expect(
        settingsMocks.setLookupPronunciationServerProvider,
      ).not.toHaveBeenCalled();
      fireEvent.press(screen.getByText("Kitten"));
      expect(
        settingsMocks.setLookupPronunciationServerProvider,
      ).toHaveBeenCalledWith("kitten");
    } finally {
      Platform.OS = originalPlatform;
    }
  });

  it("asks for a valid provider instead of replacing an unavailable synced choice", async () => {
    const originalPlatform = Platform.OS;
    Platform.OS = "ios";
    storeMockState.settings.lookupPronunciationSource = "server";
    storeMockState.settings.lookupPronunciationServerProvider = "worker";
    settingsMocks.capabilities.mockResolvedValue({
      speech_synthesis: {
        state: "available",
        default_provider: "edge",
        providers: ["edge"],
      },
    });
    try {
      renderWithProviders(<LearningSettingsScreen />);
      expect(
        await screen.findByText(
          "The selected provider isn\'t available on this server. Choose an available provider.",
        ),
      ).toBeTruthy();
      // The SwiftUI menu mock renders options only; verify the native trigger label.
      expect(expoUiMockState.swiftUIMenuProps).toContainEqual(
        expect.objectContaining({
          label: expect.objectContaining({
            props: expect.objectContaining({ children: "Choose a provider" }),
          }),
        }),
      );
      expect(
        settingsMocks.setLookupPronunciationServerProvider,
      ).not.toHaveBeenCalled();
      fireEvent.press(screen.getByText("Edge"));
      expect(
        settingsMocks.setLookupPronunciationServerProvider,
      ).toHaveBeenCalledWith("edge");
    } finally {
      Platform.OS = originalPlatform;
    }
  });

  it("silently recovers provider discovery without inventing a provider choice", async () => {
    storeMockState.settings.lookupPronunciationSource = "server";
    settingsMocks.capabilities.mockRejectedValueOnce(
      new Error("private provider detail"),
    );
    renderWithProviders(<LearningSettingsScreen />);
    await waitFor(() => expect(settingsMocks.capabilities).toHaveBeenCalled());
    expect(screen.queryByText("private provider detail")).toBeNull();
    expect(screen.queryByText("Try again")).toBeNull();
    await act(async () => {
      await refreshClientCapabilities();
    });
    expect(
      await screen.findByText(
        "No speech providers are available on this server.",
      ),
    ).toBeTruthy();
    expect(
      settingsMocks.setLookupPronunciationServerProvider,
    ).not.toHaveBeenCalled();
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
      expect(screen.getByText("AI explanation language")).toBeTruthy();
    });
    fireEvent.press(screen.getByText("简体中文"));

    expect(settingsMocks.setExplanationLocale).toHaveBeenCalledWith("zh-CN");
    expect(storeMockState.settings.explanationLocale).toBe("zh-CN");
  });

  it("hides the phrase option without clearing it when WordWise is off", async () => {
    const originalPlatform = Platform.OS;
    Platform.OS = "ios";
    try {
      renderWithProviders(<LearningSettingsScreen />);
      const parent = await screen.findByTestId("wordwise-switch");
      const child = "wordwise-unhighlighted-collocations-switch";
      expect(screen.queryByTestId(child)).toBeNull();
      fireEvent.press(parent);
      expect(screen.getByTestId(child).props.children).toBe("Off");
      fireEvent.press(screen.getByTestId(child));
      expect(
        settingsMocks.setReadingWordWiseIncludeUnhighlightedCollocations,
      ).toHaveBeenLastCalledWith(true);
      fireEvent.press(parent);
      expect(screen.queryByTestId(child)).toBeNull();
      fireEvent.press(parent);
      expect(screen.getByTestId(child).props.children).toBe("On");
      fireEvent.press(screen.getByTestId(child));
      expect(
        settingsMocks.setReadingWordWiseIncludeUnhighlightedCollocations,
      ).toHaveBeenLastCalledWith(false);
      expect(storeMockState.settings.readingWordWiseEnabled).toBe(true);
      expect(storeMockState.settings.collocationDisplayLevel).toBe("core");
    } finally {
      Platform.OS = originalPlatform;
    }
  });

  it("restores the saved subtitle switch when replay is enabled again", async () => {
    renderWithProviders(<LearningSettingsScreen />);
    const name = /on the last play/;
    fireEvent.press(await screen.findByRole("switch", { name }));
    fireEvent.press(screen.getByText("Mark only, no replay"));
    expect(screen.queryByRole("switch", { name })).toBeNull();
    fireEvent.press(screen.getByText("1 total play"));
    expect(storeMockState.settings.unclearMarkAutoReplayCount).toBe(1);
    expect(screen.getByRole("switch", { name }).props.children).toBe("Off");
  });

  it("maps phrase difficulty labels to the existing highlight levels", async () => {
    renderWithProviders(<LearningSettingsScreen />);
    expect(await screen.findByText("Phrases to highlight")).toBeTruthy();
    fireEvent.press(screen.getByText("Hard only"));
    expect(settingsMocks.setCollocationDisplayLevel).toHaveBeenLastCalledWith(
      "basic",
    );
    fireEvent.press(screen.getByText("All"));
    expect(settingsMocks.setCollocationDisplayLevel).toHaveBeenLastCalledWith(
      "full",
    );
    fireEvent.press(screen.getByText("Medium + hard"));
    expect(settingsMocks.setCollocationDisplayLevel).toHaveBeenLastCalledWith(
      "core",
    );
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
      expect(
        screen.getByText("Max follow-up questions per lookup"),
      ).toBeTruthy();
    });

    fireEvent.press(screen.getByText("10 questions"));
    fireEvent.press(screen.getByText("4 questions"));

    expect(settingsMocks.setContextualLookupMaxTurns).toHaveBeenCalledWith(4);
    expect(storeMockState.settings.contextualLookupMaxTurns).toBe(4);
  });

  it("shows the switched account's server without a Server Connection category", async () => {
    const firstServer = "https://first.example.com";
    const secondServer = "https://second.example.com:8443";
    const runtimeServer = vi
      .spyOn(authService, "getBaseUrl")
      .mockReturnValue(firstServer);
    storeMockState.settings.backendOverrideEnabled = true;
    storeMockState.settings.backendBaseUrl = firstServer;
    const registry = {
      version: 1,
      migratedLegacy: true,
      accounts: [
        { id: "a", email: "a@example.com", backendBaseUrl: firstServer },
        { id: "b", email: "b@example.com", backendBaseUrl: secondServer },
      ],
      tokensByAccountId: {},
    };
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      ...registry,
      activeAccountId: "a",
    });
    settingsMocks.cache!.setScope(createCacheScope(firstServer, "a"));
    const view = renderWithProviders(<SettingsScreen />);
    expect(await screen.findByText("first.example.com")).toBeTruthy();
    expect(screen.queryByText("Server Connection")).toBeNull();

    await act(async () => {
      runtimeServer.mockReturnValue(secondServer);
      settingsMocks.readMobileAccountRegistry.mockResolvedValue({
        ...registry,
        activeAccountId: "b",
      });
      settingsMocks.cache!.setScope(createCacheScope(secondServer, "b"));
    });
    const accountCard = screen.getByTestId("settings-category-account");
    expect(
      await within(accountCard).findByText("second.example.com"),
    ).toBeTruthy();

    await view.rerender(<BackendSettingsScreen />);
    expect(screen.getByText("Server Connection")).toBeTruthy();
    expect(screen.getByText("Server Address")).toBeTruthy();
    expect(screen.getByText(secondServer)).toBeTruthy();
    expect(screen.queryByDisplayValue(firstServer)).toBeNull();
    expect(
      screen.queryByRole("switch", { name: "Use a Custom Server" }),
    ).toBeNull();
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

  it("offers the shake preference only with Clip permission, without changing the saved gesture preference", async () => {
    const name = "Shake to Clip";
    const view = renderWithProviders(<PodcastSettingsScreen />);
    expect(screen.queryByRole("switch", { name })).toBeNull();
    expect(screen.queryByRole("button", { name: "Shake Strength" })).toBeNull();
    expect(storeMockState.settings.podcastClipShakeEnabled).toBe(true);
    permissions.clip = true;
    try {
      await view.rerender(<PodcastSettingsScreen />);
      fireEvent.press(await screen.findByRole("switch", { name }));
      expect(storeMockState.settings.podcastClipShakeEnabled).toBe(false);
      expect(
        screen.getByRole("button", { name: "Shake Strength" }),
      ).toBeTruthy();
      fireEvent.press(screen.getByRole("switch", { name }));
      expect(storeMockState.settings.podcastClipShakeEnabled).toBe(true);
    } finally {
      permissions.clip = false;
    }
  });

  it("shows a compact playback cache summary and keeps its actions", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });

    settingsMocks.getPodcastPlaybackCacheInfo.mockResolvedValue({
      available: true,
      sizeBytes: 88.5 * 1024 * 1024,
      maxSizeBytes: 512 * 1024 * 1024,
    });

    const rendered = renderWithProviders(<PodcastSettingsScreen />);

    expect(await screen.findByText("88.5 MB / 512 MB")).toBeTruthy();
    expect(screen.getByText("Playback Cache")).toBeTruthy();
    expect(screen.queryByText(/Podcast audio kept temporarily/)).toBeNull();
    expect(screen.getByLabelText("Refresh")).toBeTruthy();
    expect(screen.getByLabelText("Clear")).toBeTruthy();
    expect(
      rendered.getByTestId("podcast-playback-cache-row").props.className,
    ).toBe("py-4");
  });

  it("refreshes the Podcast cache size and clears it only after confirmation", async () => {
    const info = { available: true, maxSizeBytes: 512 * 1024 * 1024 };
    settingsMocks.getPodcastPlaybackCacheInfo.mockResolvedValue({
      ...info,
      sizeBytes: 2 * 1024 * 1024,
    });
    renderWithProviders(<PodcastSettingsScreen />);
    await screen.findByText("2 MB / 512 MB");

    settingsMocks.getPodcastPlaybackCacheInfo.mockResolvedValue({
      ...info,
      sizeBytes: 4 * 1024 * 1024,
    });
    fireEvent.press(screen.getByLabelText("Refresh"));
    await screen.findByText("4 MB / 512 MB");

    settingsMocks.confirmNativeDialog.mockResolvedValueOnce(false);
    fireEvent.press(screen.getByLabelText("Clear"));
    await screen.findByText("4 MB / 512 MB");
    expect(settingsMocks.clearPodcastPlaybackCache).not.toHaveBeenCalled();

    settingsMocks.confirmNativeDialog.mockResolvedValueOnce(true);
    settingsMocks.clearPodcastPlaybackCache.mockResolvedValueOnce({
      ...info,
      cleared: true,
      sizeBytes: 0,
    });
    fireEvent.press(screen.getByLabelText("Clear"));
    expect(await screen.findByText("0 B / 512 MB")).toBeTruthy();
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

  it("confirms permanent account deletion separately from device removal and sends the captured owner", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: "account-a",
      migratedLegacy: true,
      tokensByAccountId: {},
      accounts: [
        {
          id: "account-a",
          email: "reader@test.com",
          backendBaseUrl: "https://backend.test",
          status: "active",
          createdAt: "2026-01-01T00:00:00Z",
          lastUsedAt: "2026-01-01T00:00:00Z",
        },
      ],
    });
    settingsMocks.deleteAccount.mockResolvedValue({
      user_id: "17",
      request_id: "request",
      status: "complete",
    });
    renderWithProviders(<AccountSettingsScreen />);
    const action = await screen.findByText("Delete account");
    fireEvent.press(action);
    expect(
      screen.getByRole("header", { name: "Delete this account?" }),
    ).toBeTruthy();
    const getConfirmAction = () =>
      within(screen.getByTestId("settings-password-sheet")).getByLabelText(
        "Delete account",
      );
    expect(getConfirmAction().props.accessibilityState.disabled).toBe(true);
    const identity = screen.getByLabelText(
      "Account: reader@test.com\nServer: https://backend.test",
    );
    expect(within(identity).getByText("reader@test.com")).toBeTruthy();
    expect(within(identity).getByText("https://backend.test")).toBeTruthy();
    expect(
      screen.getByText(
        "This account’s learning data, unsynced changes, and offline copies on this device will be deleted. This can’t be undone.",
      ),
    ).toBeTruthy();
    const retention = /Shared content may remain/;
    expect(screen.queryByText(retention)).toBeNull();
    fireEvent.press(
      screen.getByRole("button", {
        name: "View deletion details",
        expanded: false,
      }),
    );
    expect(
      screen.getByText(/Other accounts and original files stay/),
    ).toBeTruthy();
    expect(screen.getByText(retention)).toBeTruthy();
    expect(settingsMocks.deleteAccount).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText("Cancel"));
    expect(
      screen.queryByRole("header", { name: "Delete this account?" }),
    ).toBeNull();
    fireEvent.press(action);
    expect(screen.queryByText(retention)).toBeNull();
    fireEvent.changeText(
      screen.getByLabelText("Current password"),
      "CurrentPass123",
    );
    fireEvent.press(getConfirmAction());
    await waitFor(() =>
      expect(settingsMocks.deleteAccount).toHaveBeenCalledWith(
        "CurrentPass123",
        accountScope("account-a"),
        expect.any(Function),
      ),
    );
    expect(settingsMocks.removeMobileAccountById).not.toHaveBeenCalled();
    expect(settingsMocks.logout).not.toHaveBeenCalled();
  });

  it("labels provider sign-in and deletion with one action", () => {
    renderWithProviders(
      <DeleteOnlineAccount
        email="reader@test.com"
        server="https://backend.test"
        provider="apple"
      />,
    );
    fireEvent.press(screen.getByText("Delete account"));
    const confirm = screen.getByLabelText("Sign in and delete");
    expect(confirm.props.accessibilityState.disabled).toBe(false);
    expect(screen.queryByText("Sign in again to confirm.")).toBeNull();
    expect(screen.queryByLabelText("Current password")).toBeNull();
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

    const savedAccount = await screen.findByLabelText(
      "Switch to second@test.com",
    );

    expect(screen.queryByLabelText("Switch to reader@test.com")).toBeNull();
    expect(
      screen.queryByLabelText("Remove reader@test.com from this device"),
    ).toBeNull();
    expect(within(savedAccount).getByText("second@test.com")).toBeTruthy();
    expect(screen.getByText("Saved Accounts")).toBeTruthy();
    expect(screen.getByText("Account Actions")).toBeTruthy();
    expect(screen.queryByText("Account security")).toBeNull();
    const addAccount = screen.getByRole("button", { name: "Add Account" });
    expect(within(addAccount).getByTestId("forward-chevron")).toBeTruthy();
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

  it("opens Change Password from Account", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
    renderWithProviders(<AccountSettingsScreen />);

    fireEvent.press(await screen.findByText("Change Password"));

    expect(settingsMocks.push).toHaveBeenCalledWith(
      "/settings/change-password",
    );
    expect(screen.queryByLabelText("New Password")).toBeNull();
  });

  it("closes Change Password without submitting a draft", () => {
    renderWithProviders(<ChangePasswordScreen />);
    fireEvent.changeText(screen.getByLabelText("New Password"), "FixtureDraft");

    fireEvent.press(screen.getByRole("button", { name: "Close" }));

    expect(settingsMocks.back).toHaveBeenCalledTimes(1);
    expect(settingsMocks.changePassword).not.toHaveBeenCalled();
  });

  it("validates the two secure password fields before submitting", async () => {
    renderWithProviders(<ChangePasswordScreen />);
    const currentPassword = screen.getByLabelText("Current Password");
    const newPassword = screen.getByLabelText("New Password");
    expect(currentPassword.props.secureTextEntry).toBe(true);
    expect(newPassword.props.secureTextEntry).toBe(true);

    fireEvent.press(screen.getByText("Update"));
    expect(screen.getByRole("alert").props.children).toBe(
      "Enter both current and new password.",
    );
    expect(settingsMocks.changePassword).not.toHaveBeenCalled();

    fireEvent.changeText(currentPassword, "FixturePrevious");
    fireEvent.changeText(newPassword, "FixtureReplacement");
    fireEvent.press(screen.getByText("Update"));
    await waitFor(() => expect(settingsMocks.back).toHaveBeenCalledTimes(1));
    expect(settingsMocks.changePassword).toHaveBeenCalledExactlyOnceWith(
      "FixturePrevious",
      "FixtureReplacement",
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
    settingsMocks.activateMobileAccountById.mockImplementation(async () => {
      const registry = await activation.promise;
      switchAvatarAccount("acct_2");
      await local.runtime.context();
      return registry;
    });
    settingsMocks.getWordbooks
      .mockResolvedValueOnce({
        items: [book(1, "Old Account Words", 3, true)],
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
        items: [book(2, "New Account Words", 7, true)],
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
    const current = await wordbooksLocalResource().read(
      await local.runtime.context(),
    );
    expect(current.data?.items).toEqual([
      book(2, "New Account Words", 7, true),
    ]);
    expect(
      (
        await local.storage.query(accountScope("account-a"), {
          collection: "wordbooks",
          parent: "books:en",
          limit: 10,
        })
      ).records,
    ).toEqual([
      expect.objectContaining({
        value: { item: book(1, "Old Account Words", 3, true), deleted: false },
      }),
    ]);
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

  it("lets the RN screen own safe areas for inline iOS controls", () => {
    render(
      <>
        <ExpoSettingsPicker
          onValueChange={settingsMocks.setTtsRate}
          options={[{ label: "1x", value: 1 }]}
          value={1}
        />
        <ExpoSettingsSwitch onValueChange={() => {}} value={false} />
        <ExpoSettingsCheckbox onValueChange={() => {}} value={false} />
      </>,
    );

    expect(expoUiMockState.hostSafeAreaModes).toEqual(["all", "all", "all"]);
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
              { type: "lineLimit", limit: 3 },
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

  it("keeps the iOS wordbook switch intrinsically sized and independently named", () => {
    const onValueChange = vi.fn();
    render(
      <ExpoSettingsCheckbox
        accessibilityLabel="Travel wordbook"
        onValueChange={onValueChange}
        value={true}
      />,
    );

    const hostStyle = StyleSheet.flatten(
      expoUiMockState.hostStyles.at(-1) as StyleProp<ViewStyle>,
    );
    expect(hostStyle).toEqual(
      expect.objectContaining({ minWidth: 44, minHeight: 44, flexShrink: 0 }),
    );
    expect(hostStyle.width).toBeUndefined();
    expect(expoUiMockState.checkboxProps.at(-1)?.modifiers).toEqual(
      expect.arrayContaining([
        { type: "labelsHidden" },
        { type: "frame", value: { minWidth: 44, minHeight: 44 } },
        { type: "accessibilityLabel", label: "Travel wordbook" },
      ]),
    );
    fireEvent.press(screen.getByRole("checkbox", { name: "Travel wordbook" }));
    expect(onValueChange).toHaveBeenCalledWith(false);
  });

  it("names the Android wordbook checkbox without changing its square host", () => {
    const originalPlatform = Platform.OS;
    Object.defineProperty(Platform, "OS", {
      configurable: true,
      value: "android",
    });
    try {
      render(
        <ExpoSettingsCheckbox
          accessibilityLabel="Travel wordbook"
          onValueChange={vi.fn()}
          testID="wordbook-toggle"
          value={true}
        />,
      );
      expect(expoUiMockState.composeCheckboxProps.at(-1)?.modifiers).toEqual([
        { type: "semantics", value: { contentDescription: "Travel wordbook" } },
        { type: "testID", value: "wordbook-toggle" },
      ]);
      expect(
        StyleSheet.flatten(
          expoUiMockState.hostStyles.at(-1) as StyleProp<ViewStyle>,
        ),
      ).toEqual(expect.objectContaining({ width: 44, height: 44 }));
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

  it.each(["light", "dark"] as const)(
    "preserves labels and uses the %s palette for Android settings native controls",
    (theme) => {
      const originalPlatform = Platform.OS;
      const colors = colorTokensByTheme[theme];
      Object.defineProperty(Platform, "OS", {
        configurable: true,
        value: "android",
      });

      try {
        render(
          <MobileThemeContext.Provider value={getMobileTheme(theme)}>
            <ExpoSettingsSwitch
              label="Share usage data"
              value={true}
              onValueChange={vi.fn()}
            />
            <ExpoSettingsCheckbox value={true} onValueChange={vi.fn()} />
          </MobileThemeContext.Provider>,
        );

        const switchProps = expoUiMockState.composeSwitchProps.at(-1);
        expect(switchProps?.modifiers).toContainEqual({
          type: "semantics",
          value: { contentDescription: "Share usage data" },
        });
        expect(switchProps?.colors).toEqual(
          expect.objectContaining({
            checkedTrackColor: colors.action.primaryBg,
            checkedThumbColor: colors.action.primaryFg,
            checkedBorderColor: colors.action.primaryBorder,
            uncheckedTrackColor: colors.surface.subtle,
            uncheckedThumbColor: colors.text.muted,
            uncheckedBorderColor: colors.border.strong,
            disabledCheckedTrackColor: colors.text.disabled,
            disabledCheckedThumbColor: colors.surface.raised,
            disabledCheckedBorderColor: colors.text.disabled,
            disabledUncheckedTrackColor: colors.surface.subtle,
            disabledUncheckedThumbColor: colors.text.disabled,
            disabledUncheckedBorderColor: colors.border.subtle,
          }),
        );
        expect(expoUiMockState.composeCheckboxProps.at(-1)?.colors).toEqual(
          expect.objectContaining({
            checkedColor: colors.action.primaryBg,
            checkmarkColor: colors.action.primaryFg,
          }),
        );
      } finally {
        Object.defineProperty(Platform, "OS", {
          configurable: true,
          value: originalPlatform,
        });
      }
    },
  );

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

    fireEvent.press(
      screen.getByRole("switch", { name: "Play pronunciation on lookup" }),
    );

    await waitFor(() => {
      expect(settingsMocks.setAutoPronounce).toHaveBeenCalledWith(true);
    });

    expect(expoUiMockState.pickerItemMounts.get("1.25x")).toBe(initialMounts);
  });

  it.each([
    ["empty", []],
    ["populated", [book(1, "Travel", 12, false)]],
  ] as const)(
    "waits for the first wordbook result before showing the %s list",
    async (_state, items) => {
      settingsMocks.readMobileAccountRegistry.mockResolvedValue({
        version: 1,
        activeAccountId: null,
        migratedLegacy: true,
        accounts: [],
        tokensByAccountId: {},
      });
      const result = deferred<{ items: readonly WordbookSummary[] }>();
      settingsMocks.getWordbooks.mockReturnValue(result.promise);

      renderWithProviders(<WordbooksSettingsScreen />);

      expect(screen.queryByText("No wordbooks yet")).toBeNull();
      await waitFor(() => {
        expect(settingsMocks.getWordbooks).toHaveBeenCalledTimes(1);
      });
      await settleAsyncStateUpdates();
      expect(
        screen.getByRole("progressbar", { name: "Loading…" }),
      ).toBeTruthy();
      expect(
        screen.getByLabelText("Refresh wordbooks").props.accessibilityState
          .busy,
      ).toBe(false);
      expect(screen.queryByText("No wordbooks yet")).toBeNull();

      await act(async () => {
        result.resolve({ items });
        await result.promise;
      });
      expect(
        await screen.findByText(
          items.length > 0 ? "Travel" : "No wordbooks yet",
        ),
      ).toBeTruthy();
      expect(screen.queryByRole("progressbar")).toBeNull();
    },
  );

  it("shows a load failure instead of an empty wordbook list and recovers with refresh", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
    settingsMocks.getWordbooks.mockRejectedValueOnce(new TypeError("offline"));

    renderWithProviders(<WordbooksSettingsScreen />);

    expect(await screen.findByText("Couldn't load wordbooks.")).toBeTruthy();
    expect(screen.queryByText("No wordbooks yet")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();

    const refresh = deferred<{ items: WordbookSummary[] }>();
    settingsMocks.getWordbooks.mockReturnValueOnce(refresh.promise);
    fireEvent.press(screen.getByLabelText("Refresh wordbooks"));
    await waitFor(() =>
      expect(settingsMocks.getWordbooks).toHaveBeenCalledTimes(2),
    );
    expect(
      screen.getByLabelText("Refresh wordbooks").props.accessibilityState.busy,
    ).toBe(true);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByText("Working…")).toBeNull();

    await act(async () => {
      refresh.resolve({ items: [] });
      await refresh.promise;
    });
    expect(await screen.findByText("No wordbooks yet")).toBeTruthy();
    expect(screen.queryByText("Couldn't load wordbooks.")).toBeNull();
  });

  it.each([
    {
      importedCount: 1,
      duplicateCount: 0,
      invalidCount: 0,
      expectedNotice: "1 entry imported",
    },
    {
      importedCount: 12,
      duplicateCount: 2,
      invalidCount: 1,
      expectedNotice: "12 added, 3 skipped",
    },
  ])(
    "imports a native wordbook file, refreshes the list and reports $expectedNotice",
    async ({ importedCount, duplicateCount, invalidCount, expectedNotice }) => {
      settingsMocks.readMobileAccountRegistry.mockResolvedValue({
        version: 1,
        activeAccountId: null,
        migratedLegacy: true,
        accounts: [],
        tokensByAccountId: {},
      });
      const imported = book(3, "Practice", importedCount, true);
      vi.mocked(getDocumentAsync).mockResolvedValueOnce({
        canceled: false,
        assets: [
          {
            uri: "content://documents/42",
            name: "Practice.csv",
            mimeType: "text/csv",
            lastModified: 0,
          },
        ],
      });
      const importWordbook = vi
        .spyOn(userSettingsApi, "importWordbook")
        .mockImplementationOnce(async () => {
          settingsMocks.getWordbooks.mockResolvedValue({ items: [imported] });
          return {
            item: imported,
            created: true,
            total_count: importedCount,
            imported_count: importedCount,
            duplicate_count: duplicateCount,
            skipped_count: invalidCount,
          };
        });
      renderWithProviders(<WordbooksSettingsScreen />);
      await screen.findByText("No wordbooks yet");
      fireEvent.press(screen.getByText("Import File"));
      expect(await screen.findByText("Practice")).toBeTruthy();
      expect(importWordbook).toHaveBeenCalledWith(
        {
          uri: "content://documents/42",
          name: "Practice.csv",
          type: "text/csv",
        },
        undefined,
        { fetchImplementation: nativeMultipartFetch },
      );
      const notice = settingsMocks.showNativeNotice.mock.lastCall?.[0];
      expect(notice).toMatchObject({ tone: "success" });
      const runtime = await createI18nRuntime({ locale: "en-US" });
      expect(runtime.formatMessage(notice.message)).toBe(expectedNotice);
    },
  );

  it("reports a successful Wordbook import after its refresh settles, even if the refresh fails", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
    settingsMocks.getWordbooks.mockResolvedValue({ items: [] });
    vi.mocked(getDocumentAsync).mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          uri: "file:///cache/DocumentPicker/copy.txt",
          name: "Harbor Words.txt",
          mimeType: "text/plain",
          lastModified: 0,
        },
      ],
    });
    const refresh = deferred<{ items: WordbookSummary[] }>();
    vi.spyOn(userSettingsApi, "importWordbook").mockImplementationOnce(
      async () => {
        settingsMocks.getWordbooks.mockReturnValueOnce(refresh.promise);
        return {
          item: book(3, "Harbor Words", 3, true),
          created: true,
          total_count: 3,
          imported_count: 3,
          duplicate_count: 0,
          skipped_count: 0,
        };
      },
    );
    renderWithProviders(<WordbooksSettingsScreen />);
    await screen.findByText("No wordbooks yet");
    const loadCount = settingsMocks.getWordbooks.mock.calls.length;

    fireEvent.press(screen.getByText("Import File"));
    await waitFor(() =>
      expect(settingsMocks.getWordbooks.mock.calls.length).toBeGreaterThan(
        loadCount,
      ),
    );
    expect(
      screen.getByLabelText("Working…").props.accessibilityState.busy,
    ).toBe(true);
    expect(
      screen.getByLabelText("Refresh wordbooks").props.accessibilityState.busy,
    ).toBe(false);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(settingsMocks.showNativeNotice).not.toHaveBeenCalled();

    await act(async () => {
      refresh.reject(new TypeError("offline"));
      await refresh.promise.catch(() => undefined);
    });
    await screen.findByText("Import File");
    expect(
      screen.getByLabelText("Refresh wordbooks").props.accessibilityState.busy,
    ).toBe(false);
    expect(settingsMocks.showNativeNotice).toHaveBeenCalledTimes(1);
    expect(settingsMocks.showNativeNotice).toHaveBeenCalledWith({
      message: {
        id: "settings:wordbooks.importedNotice",
        values: { count: 3, formattedCount: "3" },
      },
      tone: "success",
    });
  });

  it("toggles a wordbook from the native checkbox without waiting for refresh", async () => {
    const refreshedActiveWords = deferred<{ words: string[] }>();
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
    settingsMocks.getWordbooks.mockResolvedValue({
      items: [book(1, "Travel", 12, false)],
    });
    settingsMocks.getActiveWordbookEntries
      .mockResolvedValueOnce({ words: [] })
      .mockReturnValueOnce(refreshedActiveWords.promise);

    renderWithProviders(<WordbooksSettingsScreen />);

    await waitFor(() => {
      expect(screen.getByText("Travel")).toBeTruthy();
    });
    await act(async () => prepareWordbookEntries());
    local.runtime.setAvailable(false);
    await settleAsyncStateUpdates();

    expect(expoUiMockState.checkboxProps.at(-1)?.modifiers).toContainEqual({
      type: "accessibilityLabel",
      label: "Travel wordbook",
    });
    const onValueChange = expoUiMockState.checkboxProps.at(-1)?.onValueChange;
    act(() => {
      onValueChange?.(true);
      onValueChange?.(true);
    });
    await waitFor(() => {
      expect(expoUiMockState.checkboxProps.at(-1)?.value).toBe(true);
      expect(settingsMocks.getActiveWordbookEntries).toHaveBeenCalledTimes(2);
    });
    // Native highlight refresh is still held. SQL commit, row paint and the
    // durable outgoing intent do not depend on it or an HTTP mutation ACK.
    expect(userSettingsApi.setWordbookActive).toHaveBeenCalledTimes(1);
    expect(userSettingsApi.setWordbookActive).toHaveBeenCalledWith(
      1,
      "11111111-1111-4111-8111-000000000001",
      true,
    );
    expect(
      await local.storage.operations(accountScope("account-a"), 10),
    ).toEqual([
      expect.objectContaining({
        command: "wordbooks.edit",
        payload: {
          learning_language: "en",
          book_id: 1,
          book_lifetime_id: "11111111-1111-4111-8111-000000000001",
          action: "active",
          is_active: true,
        },
      }),
    ]);
    expect(expoUiMockState.checkboxProps.at(-1)?.value).toBe(true);
    expect(expoUiMockState.checkboxProps.at(-1)?.disabled).toBeFalsy();
    expect(screen.queryByText(/Import a txt\/csv word list/)).toBeNull();
    expect(screen.queryByText(/active wordbook/i)).toBeNull();
    expect(screen.queryByText(/active in highlights/i)).toBeNull();

    await settleAsyncStateUpdates();

    expect(expoUiMockState.checkboxProps.at(-1)?.disabled).toBeFalsy();
    expect(screen.queryByText("Active wordbooks updated.")).toBeNull();
    await act(async () => {
      refreshedActiveWords.resolve({ words: [] });
      await refreshedActiveWords.promise;
    });
    expect((await reopenWordbooks()).data?.items).toEqual([
      book(1, "Travel", 12, true),
    ]);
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
      .mockResolvedValueOnce({ items: [book(1, "Common Words", 12, true)] })
      .mockResolvedValue({ items: [] });
    settingsMocks.confirmNativeDialog.mockResolvedValueOnce(true);

    renderWithProviders(<WordbooksSettingsScreen />);

    const remove = await screen.findByLabelText("Delete Common Words");
    await act(async () => prepareWordbookEntries());
    local.runtime.setAvailable(false);
    fireEvent.press(remove);

    expect(await screen.findByText("No wordbooks yet")).toBeTruthy();
    expect(screen.queryByText('Deleted "Common Words".')).toBeNull();
    expect(userSettingsApi.deleteWordbook).toHaveBeenCalledTimes(1);
    expect(settingsMocks.confirmNativeDialog).toHaveBeenCalledWith({
      title: {
        id: "settings:wordbooks.deleteTitle",
        values: { name: "Common Words" },
      },
      message: { id: "settings:wordbooks.deleteMessage" },
      confirmLabel: { id: "common:actions.delete" },
      role: "destructive",
    });
    expect(
      await local.storage.operations(accountScope("account-a"), 10),
    ).toEqual([
      expect.objectContaining({
        command: "wordbooks.edit",
        payload: {
          learning_language: "en",
          book_id: 1,
          book_lifetime_id: "11111111-1111-4111-8111-000000000001",
          action: "delete",
          is_active: false,
        },
      }),
    ]);
    expect((await reopenWordbooks()).data?.items).toEqual([]);
  });

  it("retains committed wordbooks after an explicit refresh failure and retries without exposing unknown errors", async () => {
    settingsMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
    settingsMocks.getWordbooks.mockResolvedValue({
      items: [book(1, "Travel", 12, false)],
    });
    renderWithProviders(<WordbooksSettingsScreen />);
    expect(await screen.findByText("Travel")).toBeTruthy();
    const refresh = deferred<{ items: WordbookSummary[] }>();
    settingsMocks.getWordbooks.mockReturnValueOnce(refresh.promise);
    fireEvent.press(screen.getByLabelText("Refresh wordbooks"));
    expect(screen.getByText("Travel")).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.getByLabelText("Refresh wordbooks").props.accessibilityState,
      ).toMatchObject({ busy: true, disabled: true }),
    );
    expect(screen.queryByText("No wordbooks yet")).toBeNull();
    await act(async () => {
      refresh.reject(new TypeError("private/account/token/offline"));
      await refresh.promise.catch(() => undefined);
    });
    expect(await screen.findByText("Couldn't refresh wordbooks.")).toBeTruthy();
    expect(screen.getByText("Travel")).toBeTruthy();
    expect(screen.queryByText(/private\/account\/token/)).toBeNull();
    expect(settingsMocks.getWordbooks).toHaveBeenCalledTimes(2);
    expect(
      (await wordbooksLocalResource().read(await local.runtime.context())).data
        ?.items,
    ).toEqual([book(1, "Travel", 12, false)]);
    settingsMocks.getWordbooks.mockResolvedValue({
      items: [book(2, "Updated", 4, false)],
    });
    fireEvent.press(screen.getByLabelText("Refresh wordbooks"));
    expect(await screen.findByText("Updated")).toBeTruthy();
    expect(screen.queryByText("Travel")).toBeNull();
    expect(screen.queryByText("Couldn't refresh wordbooks.")).toBeNull();
    expect(settingsMocks.getWordbooks).toHaveBeenCalledTimes(3);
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
      .mockResolvedValueOnce({ items: [book(1, "Common Words", 12, true)] })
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
    expect(settingsMocks.getWordbooks).toHaveBeenCalledTimes(2);
    expect(
      (await wordbooksLocalResource().read(await local.runtime.context())).data
        ?.items,
    ).toEqual([]);
  });
});
