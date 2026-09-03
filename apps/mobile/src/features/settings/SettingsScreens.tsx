import {
  ActivityIndicator,
  Linking,
  Pressable,
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  InteractionManager,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { File } from "expo-file-system";
import { getInfoAsync } from "expo-file-system/legacy";
import { Image } from "expo-image";
import {
  authService,
  dictionaryApi,
  MAX_AVATAR_FILE_BYTES,
  userSettingsApi,
  type DictionaryRuntimeState,
  type DictionarySourceSummary,
  type WordbookSummary,
} from "@lumoralingo/api";
import { useAuthStore, useSettingsStore } from "@lumoralingo/store";
import { notificationService } from "../../services/NotificationService";
import {
  ChevronRight,
  ChevronLeft,
  Bell,
  Volume2,
  Clock,
  Gauge,
  Cloud,
  Upload,
  BookOpen,
  Trash2,
  RefreshCw,
  User,
  Key,
  Plus,
  LogOut,
  ListChecks,
  Database,
  Camera,
  Palette,
} from "lucide-react-native";
import { useRouter } from "expo-router";
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  getDefaultDictionarySourceIds,
  getServerHostLabel,
  normalizeDictionaryRuntimeState,
  type AccountProfile,
  type CollocationDisplayLevel,
  type ThemePreference,
} from "@lumoralingo/shared";
import {
  activateMobileAccountById,
  readMobileAccountRegistry,
  removeMobileAccountById,
} from "../../lib/platform-init";
import {
  clearMedia3PodcastPlaybackCache,
  getMedia3PodcastPlaybackCacheInfo,
  type Media3PodcastPlaybackCacheInfo,
} from "../podcast/media3Audio";
import { mobileRoutes } from "../../navigation/routes";
import {
  confirmNativeDialog,
  showNativeAlert,
} from "../../components/ui/nativeDialog";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { DesignSystemSettingsRow } from "./DesignSystemSettingsRow";
import { DictionarySourceSettingsSection } from "./DictionarySourceSettingsSection";
import {
  ExpoSettingsCheckbox,
  ExpoSettingsPicker,
  ExpoSettingsSegmentedControl,
  type ExpoSettingsPickerOption,
  ExpoSettingsSwitch,
  SettingsActionButton,
  SettingsPasswordDialog,
  SettingsTextField,
} from "./ExpoSettingsControls";
import {
  detachActiveWordbookSnapshot,
  refreshActiveWordbookSnapshot,
} from "../../lib/activeWordbookSnapshot";
import { resolveAssetUrl } from "../../utils/navHelpers";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../utils/mobileActionFailure";
import { useRefreshDashboardOnFocus } from "../nav/useRefreshDashboardOnFocus";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

const styles = createThemedStyles(({ colors }) => ({
  sectionShell: {
    backgroundColor: "transparent",
  },
  rowShell: {
    backgroundColor: "transparent",
    borderBottomWidth: 1,
    borderBottomColor: colors.border.subtle,
  },
  categoryGroup: {
    marginBottom: 22,
  },
  categoryRowShell: {
    backgroundColor: "transparent",
  },
  accountRow: {
    width: "100%",
  },
  accountHero: {
    alignItems: "center",
    flexDirection: "row",
    marginBottom: 24,
  },
  accountHeroAvatar: {
    alignItems: "center",
    backgroundColor: colors.text.primary,
    borderRadius: 24,
    height: 48,
    justifyContent: "center",
    marginRight: 12,
    width: 48,
    overflow: "hidden",
  },
  avatarLarge: {
    alignItems: "center",
    alignSelf: "center",
    backgroundColor: colors.text.primary,
    borderRadius: 40,
    height: 80,
    justifyContent: "center",
    width: 80,
    overflow: "hidden",
  },
  avatarImage: {
    height: "100%",
    width: "100%",
  },
  avatarEditBadge: {
    alignItems: "center",
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.subtle,
    borderRadius: 15,
    borderWidth: 1,
    bottom: -2,
    height: 30,
    justifyContent: "center",
    position: "absolute",
    right: -4,
    width: 30,
  },
  avatarPicker: {
    position: "relative",
  },
  cacheProgressFill: {
    backgroundColor: colors.text.primary,
    borderRadius: 999,
    height: "100%",
  },
  cacheProgressTrack: {
    backgroundColor: colors.border.subtle,
    borderRadius: 999,
    height: 8,
    overflow: "hidden",
  },
  controlSlot: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 0,
    justifyContent: "flex-end",
  },
  pickerControlSlot: {
    maxWidth: 156,
    minWidth: 116,
    width: "42%",
  },
  segmentedControlSlot: {
    alignSelf: "stretch",
    marginTop: 12,
  },
  valueControlSlot: {
    maxWidth: "52%",
  },
  iconOnlyButton: {
    width: 44,
  },
}));

type SettingsRouteScreen =
  | "index"
  | "account"
  | "preferences"
  | "learning"
  | "wordbooks"
  | "dictionaries"
  | "backend"
  | "podcast";

let cachedDictionarySources: DictionarySourceSummary[] = [];
let cachedDictionaryRuntimeState: DictionaryRuntimeState | undefined;

const themeOptions: ExpoSettingsPickerOption<ThemePreference>[] = [
  { label: "System", value: "system" },
  { label: "Light", value: "light" },
  { label: "Dark", value: "dark" },
];

const ttsSpeedOptions: ExpoSettingsPickerOption<number>[] = [
  0.5, 0.75, 1, 1.25, 1.5, 2,
].map((value) => ({ label: `${value}x`, value }));

const podcastSpeedPresets = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

const buildPodcastSpeedOptions = (
  currentSpeed: number,
): ExpoSettingsPickerOption<number>[] => {
  const speeds = podcastSpeedPresets.includes(currentSpeed)
    ? podcastSpeedPresets
    : [...podcastSpeedPresets, currentSpeed].sort(
        (left, right) => left - right,
      );

  return speeds.map((value) => ({
    label: `${Number(value.toFixed(2))}x`,
    value,
  }));
};

const podcastKeymapModeOptions: ExpoSettingsPickerOption<"standard" | "vim">[] =
  [
    { label: "Standard", value: "standard" },
    { label: "Vim", value: "vim" },
  ];

const collocationDisplayLevelOptions: ExpoSettingsPickerOption<CollocationDisplayLevel>[] =
  [
    { label: "Basic", value: "basic" },
    { label: "Core", value: "core" },
    { label: "Full", value: "full" },
  ];

const contextualLookupTurnOptions: ExpoSettingsPickerOption<number>[] =
  Array.from({ length: 10 }, (_, index) => index + 1).map((value) => ({
    label: `${value} question${value === 1 ? "" : "s"}`,
    value,
  }));

const unclearReplayCountOptions: ExpoSettingsPickerOption<number>[] = [
  { label: "Off", value: 0 },
  ...Array.from({ length: 5 }, (_, index) => index + 1).map((value) => ({
    label: `${value} total ${value === 1 ? "play" : "plays"}`,
    value,
  })),
];

const formatCacheBytes = (bytes: number | null | undefined) => {
  const safeBytes = Math.max(0, Number(bytes) || 0);
  if (safeBytes === 0) return "0 B";

  const units = ["B", "KB", "MB", "GB"];
  const unitIndex = Math.min(
    units.length - 1,
    Math.floor(Math.log(safeBytes) / Math.log(1024)),
  );
  const value = safeBytes / 1024 ** unitIndex;
  const fractionDigits = unitIndex === 0 || value >= 10 ? 0 : 1;
  return `${value.toFixed(fractionDigits)} ${units[unitIndex]}`;
};

const getPlaybackCacheUsagePercent = (
  info: Media3PodcastPlaybackCacheInfo | null,
) => {
  if (!info?.available || info.maxSizeBytes <= 0) return 0;
  return Math.min(100, Math.max(0, (info.sizeBytes / info.maxSizeBytes) * 100));
};

const getPlaybackCacheSummary = (
  info: Media3PodcastPlaybackCacheInfo | null,
) => {
  if (!info) return "Checking...";
  if (!info.available) return "Unavailable";
  return `${formatCacheBytes(info.sizeBytes)} / ${formatCacheBytes(info.maxSizeBytes)}`;
};

const Section = ({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) => {
  const themedStyles = useThemedStyles(styles);
  return (
    <View className="mb-8">
      <Text className="text-text-primary text-lg font-serif font-bold mb-4">
        {title}
      </Text>
      <View style={themedStyles.sectionShell}>{children}</View>
    </View>
  );
};

const Item = memo(function SettingsItem({
  icon: Icon,
  label,
  value,
  onPress,
  isSwitch,
  switchValue,
  onSwitch,
  pickerValue,
  pickerOptions,
  onPickerChange,
  segmentedValue,
  segmentedOptions,
  onSegmentedChange,
}: any) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const hasNativeControl = Boolean(
    pickerOptions || segmentedOptions || isSwitch,
  );
  if (segmentedOptions) {
    return (
      <View className="py-4" style={themedStyles.rowShell}>
        <View className="flex-row items-center pr-3">
          <Icon size={20} color={colors.text.muted} />
          <Text
            className="text-text-primary ml-3 font-medium"
            numberOfLines={1}
          >
            {label}
          </Text>
        </View>
        <View style={themedStyles.segmentedControlSlot}>
          <ExpoSettingsSegmentedControl
            onValueChange={onSegmentedChange}
            options={segmentedOptions}
            value={segmentedValue}
          />
        </View>
      </View>
    );
  }

  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={hasNativeControl}
      className="flex-row items-center justify-between py-4"
      style={themedStyles.rowShell}
    >
      <View className="flex-1 flex-row items-center pr-3">
        <Icon size={20} color={colors.text.muted} />
        <Text className="text-text-primary ml-3 font-medium" numberOfLines={1}>
          {label}
        </Text>
      </View>
      <View
        style={[
          themedStyles.controlSlot,
          pickerOptions || segmentedOptions
            ? themedStyles.pickerControlSlot
            : themedStyles.valueControlSlot,
        ]}
      >
        {isSwitch ? (
          <ExpoSettingsSwitch
            onValueChange={onSwitch}
            value={Boolean(switchValue)}
          />
        ) : pickerOptions ? (
          <ExpoSettingsPicker
            onValueChange={onPickerChange}
            options={pickerOptions}
            value={pickerValue}
          />
        ) : (
          <>
            {value && (
              <Text
                className="text-text-secondary text-sm mr-2"
                numberOfLines={1}
              >
                {value}
              </Text>
            )}
            <ChevronRight size={16} color={colors.text.muted} />
          </>
        )}
      </View>
    </TouchableOpacity>
  );
});

const CategoryRow = memo(function CategoryRow({
  icon: Icon,
  label,
  summary,
  onPress,
}: {
  icon: any;
  label: string;
  summary?: string;
  onPress: () => void;
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  return (
    <TouchableOpacity
      accessibilityRole="button"
      onPress={onPress}
      className="flex-row items-center justify-between py-4"
      style={themedStyles.categoryRowShell}
    >
      <View className="flex-1 flex-row items-center pr-3">
        <Icon size={20} color={colors.text.muted} />
        <View className="flex-1 ml-3">
          <Text className="text-text-primary font-medium" numberOfLines={1}>
            {label}
          </Text>
          {summary ? (
            <Text className="text-text-muted text-xs mt-0.5" numberOfLines={1}>
              {summary}
            </Text>
          ) : null}
        </View>
      </View>
      <ChevronRight size={16} color={colors.text.muted} />
    </TouchableOpacity>
  );
});

const CategoryGroup = ({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) => {
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={themedStyles.categoryGroup}>
      <Text className="text-text-muted text-xs font-semibold uppercase mb-1">
        {title}
      </Text>
      {children}
    </View>
  );
};

const UntitledSection = ({ children }: { children: ReactNode }) => {
  const themedStyles = useThemedStyles(styles);
  return (
    <View className="mb-8" style={themedStyles.sectionShell}>
      {children}
    </View>
  );
};

const WordbookRow = memo(function WordbookRow({
  book,
  disabled,
  isLast,
  onDelete,
  onToggle,
}: {
  book: WordbookSummary;
  disabled: boolean;
  isLast: boolean;
  onDelete: (book: WordbookSummary) => void;
  onToggle: (bookId: number) => void;
}) {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  return (
    <View
      className={`px-3 py-3 ${!isLast ? "border-b border-border-subtle" : ""}`}
      style={!isLast ? nativeWindFallbacks.borderBottomSubtle : undefined}
    >
      <View className="flex-row items-start justify-between gap-3">
        <View className="flex-1">
          <View className="flex-row items-center">
            <BookOpen
              size={14}
              color={book.is_active ? colors.text.primary : colors.text.muted}
            />
            <Text className="ml-2 text-text-primary font-medium">
              {book.name}
            </Text>
          </View>
          <Text className="text-text-muted text-xs mt-1">
            {book.entry_count} entries
          </Text>
        </View>
        <View className="flex-row items-center gap-2">
          <ExpoSettingsCheckbox
            disabled={disabled}
            onValueChange={() => onToggle(book.id)}
            value={book.is_active}
          />
          <SettingsActionButton
            accessibilityLabel={`Delete ${book.name}`}
            disabled={disabled}
            icon={<Trash2 size={12} color={colors.text.muted} />}
            onPress={() => onDelete(book)}
            size="sm"
            variant="secondary"
          />
        </View>
      </View>
    </View>
  );
});

function SettingsScreen({
  screen = "index",
}: {
  screen?: SettingsRouteScreen;
}) {
  const { colors, nativeWindFallbacks, surfaces } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const { logout, user, changePassword, isLoading, refreshUser } =
    useAuthStore();
  const {
    theme,
    ttsRate,
    podcastSpeed,
    podcastProxyPlaybackEnabled,
    podcastKeymapMode,
    notificationsEnabled,
    reminderTime,
    autoPronounce,
    markerModePrefetchExplanation,
    collocationDisplayLevel,
    unclearMarkAutoReplayCount,
    unclearMarkRevealContextOnFinalReplay,
    backendOverrideEnabled,
    backendBaseUrl,
    enabledDictionarySourceIds,
    contextualLookupMaxTurns,
    setTheme,
    setTtsRate,
    setPodcastSpeed,
    setPodcastProxyPlaybackEnabled,
    setPodcastKeymapMode,
    setNotificationsEnabled,
    setReminderTime,
    setAutoPronounce,
    setMarkerModePrefetchExplanation,
    setCollocationDisplayLevel,
    setUnclearMarkAutoReplayCount,
    setUnclearMarkRevealContextOnFinalReplay,
    setActiveWordbookWords,
    setActiveWordbookPhrases,
    setBackendOverrideEnabled,
    setBackendBaseUrl,
    setEnabledDictionarySourceIds,
    setContextualLookupMaxTurns,
  } = useSettingsStore();
  const router = useRouter();
  const podcastSpeedOptions = useMemo(
    () => buildPodcastSpeedOptions(podcastSpeed),
    [podcastSpeed],
  );

  const [passwordFormVisible, setPasswordFormVisible] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [wordbooks, setWordbooks] = useState<WordbookSummary[]>([]);
  const [wordbookBusy, setWordbookBusy] = useState(false);
  const [wordbookMessage, setWordbookMessage] = useState("");
  const updatingWordbookIdsRef = useRef(new Set<number>());
  const [accounts, setAccounts] = useState<AccountProfile[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  const [switchingAccountId, setSwitchingAccountId] = useState<string | null>(
    null,
  );
  const [removingAccountId, setRemovingAccountId] = useState<string | null>(
    null,
  );
  const [playbackCacheInfo, setPlaybackCacheInfo] =
    useState<Media3PodcastPlaybackCacheInfo | null>(null);
  const [playbackCacheBusy, setPlaybackCacheBusy] = useState(false);
  const [playbackCacheMessage, setPlaybackCacheMessage] = useState("");
  const [dictionarySources, setDictionarySources] = useState<
    DictionarySourceSummary[]
  >(cachedDictionarySources);
  const [dictionaryRuntimeState, setDictionaryRuntimeState] = useState<
    DictionaryRuntimeState | undefined
  >(cachedDictionaryRuntimeState);
  const [dictionaryMessage, setDictionaryMessage] = useState("");
  const settingsScrollViewRef = useRef<ScrollView>(null);
  const pendingScrollUnlockFrameRef = useRef<number | null>(null);

  const cancelPendingScrollUnlock = useCallback(() => {
    if (pendingScrollUnlockFrameRef.current !== null) {
      cancelAnimationFrame(pendingScrollUnlockFrameRef.current);
      pendingScrollUnlockFrameRef.current = null;
    }
  }, []);

  const setSettingsScrollEnabledNative = useCallback((enabled: boolean) => {
    settingsScrollViewRef.current?.setNativeProps({ scrollEnabled: enabled });
  }, []);

  const handleDictionaryDragActiveChange = useCallback(
    (active: boolean) => {
      cancelPendingScrollUnlock();

      if (active) {
        setSettingsScrollEnabledNative(false);
        return;
      }

      pendingScrollUnlockFrameRef.current = requestAnimationFrame(() => {
        pendingScrollUnlockFrameRef.current = requestAnimationFrame(() => {
          setSettingsScrollEnabledNative(true);
          pendingScrollUnlockFrameRef.current = null;
        });
      });
    },
    [cancelPendingScrollUnlock, setSettingsScrollEnabledNative],
  );

  const activeAccount =
    accounts.find((account) => account.id === activeAccountId) || null;
  const otherSavedAccounts = activeAccountId
    ? accounts.filter((account) => account.id !== activeAccountId)
    : accounts;
  const playbackCacheAvailable = playbackCacheInfo?.available === true;
  const playbackCacheUsagePercent =
    getPlaybackCacheUsagePercent(playbackCacheInfo);
  const defaultDictionarySourceIds = useMemo(
    () => getDefaultDictionarySourceIds(dictionarySources),
    [dictionarySources],
  );
  const selectedDictionarySourceIds =
    enabledDictionarySourceIds.length > 0
      ? enabledDictionarySourceIds
      : defaultDictionarySourceIds;
  const avatarUri = resolveAssetUrl(user?.avatar_url);

  const renderAvatar = (size: "small" | "large") => {
    const containerStyle =
      size === "large"
        ? themedStyles.avatarLarge
        : themedStyles.accountHeroAvatar;
    if (avatarUri) {
      return (
        <View style={containerStyle}>
          <Image
            contentFit="cover"
            source={{ uri: avatarUri }}
            style={themedStyles.avatarImage}
          />
        </View>
      );
    }
    return (
      <View style={containerStyle}>
        <Text
          className={
            size === "large"
              ? "text-text-inverse font-bold text-2xl"
              : "text-text-inverse font-bold text-lg"
          }
        >
          {(user?.username ||
            user?.email ||
            activeAccount?.email ||
            "U")[0]?.toUpperCase() || "U"}
        </Text>
      </View>
    );
  };

  const handleChooseAvatar = async () => {
    if (avatarBusy) return;
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      const openSettings = await confirmNativeDialog({
        title: "Photo access required",
        message:
          "Allow photo access in system settings to choose a profile picture.",
        confirmLabel: "Open Settings",
        cancelLabel: "Not now",
      });
      if (openSettings) void Linking.openSettings();
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      allowsEditing: true,
      aspect: [1, 1],
      exif: false,
      mediaTypes: ["images"],
      quality: 1,
    });
    if (result.canceled || !result.assets[0]) return;

    const asset = result.assets[0];
    const fileInfo =
      asset.fileSize == null ? await getInfoAsync(asset.uri) : null;
    const fileSize =
      asset.fileSize ?? (fileInfo?.exists ? fileInfo.size : undefined);
    if (fileSize != null && fileSize > MAX_AVATAR_FILE_BYTES) {
      showNativeNotice({
        message: "Choose an image that is 5 MB or smaller.",
        tone: "warning",
      });
      return;
    }

    setAvatarBusy(true);
    try {
      const formData = new FormData();
      formData.append("file", new File(asset.uri));
      await authService.uploadAvatar(formData);
      await refreshUser();
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Profile picture not updated",
            message: "We couldn't update your profile picture. Try again.",
          },
          { operation: "settings.profile_picture.update" },
        ),
      );
    } finally {
      setAvatarBusy(false);
    }
  };

  const refreshAccounts = async () => {
    try {
      const registry = await readMobileAccountRegistry();
      setAccounts(registry.accounts);
      setActiveAccountId(registry.activeAccountId);
    } finally {
      setAccountsLoaded(true);
    }
  };

  const refreshWordbooks = useCallback(async () => {
    const response = await userSettingsApi.getWordbooks();
    setWordbooks(Array.isArray(response?.items) ? response.items : []);
  }, []);

  const refreshDictionarySources = async () => {
    setDictionaryMessage("");
    try {
      const response = await dictionaryApi.listSources();
      const items = Array.isArray(response?.items) ? response.items : [];
      const runtimeState = normalizeDictionaryRuntimeState(
        response?.runtime?.state,
        items,
      );
      cachedDictionarySources = items;
      cachedDictionaryRuntimeState = runtimeState;
      setDictionarySources(items);
      setDictionaryRuntimeState(runtimeState);
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "settings.dictionary_sources.load",
        severity: "warning",
      });
      cachedDictionaryRuntimeState = "unavailable";
      setDictionaryRuntimeState("unavailable");
      setDictionaryMessage("");
    }
  };

  const syncActiveWordbookWords = async () => {
    await refreshActiveWordbookSnapshot();
  };

  const refreshWordbookCount = useCallback(async () => {
    try {
      await refreshWordbooks();
    } catch (error) {
      setWordbookMessage(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Wordbooks unavailable",
            message: "We couldn't refresh your wordbooks. Try again.",
          },
          { operation: "settings.wordbooks.refresh" },
        ).message,
      );
    }
  }, [refreshWordbooks]);

  useRefreshDashboardOnFocus({
    enabled: screen === "index",
    refetch: refreshWordbookCount,
  });

  const refreshPlaybackCacheInfo = async (showBusy = true) => {
    if (showBusy) {
      setPlaybackCacheBusy(true);
    }
    setPlaybackCacheMessage("");
    try {
      const info = await getMedia3PodcastPlaybackCacheInfo();
      setPlaybackCacheInfo(info);
      if (!info.available && info.error) {
        reportMobileActionFailure(info.error, {
          operation: "settings.podcast_cache.read",
          severity: "warning",
        });
        setPlaybackCacheMessage(
          "Playback cache controls aren't available on this device.",
        );
      }
    } catch (error) {
      const message = getMobileActionFailureFeedback(
        error,
        {
          title: "Playback cache unavailable",
          message: "We couldn't read playback cache details. Try again.",
        },
        { operation: "settings.podcast_cache.read" },
      ).message;
      setPlaybackCacheInfo({
        available: false,
        error: message,
        maxSizeBytes: 0,
        sizeBytes: 0,
      });
      setPlaybackCacheMessage(message);
    } finally {
      if (showBusy) {
        setPlaybackCacheBusy(false);
      }
    }
  };

  useEffect(() => {
    let cancelled = false;

    void refreshAccounts().catch((error) => {
      if (!cancelled) {
        reportMobileActionFailure(error, {
          operation: "settings.accounts.load",
          severity: "warning",
        });
      }
    });

    void refreshWordbooks().catch((error) => {
      if (!cancelled) {
        reportMobileActionFailure(error, {
          operation: "settings.wordbooks.load",
          severity: "warning",
        });
        setWordbookMessage("We couldn't load your wordbooks. Try refreshing.");
      }
    });

    void syncActiveWordbookWords().catch((error) => {
      if (!cancelled) {
        reportMobileActionFailure(error, {
          operation: "settings.active_wordbook.load",
          severity: "warning",
        });
        setWordbookMessage("We couldn't load your wordbooks. Try refreshing.");
      }
    });

    void refreshDictionarySources();

    const playbackCacheTask = InteractionManager.runAfterInteractions(() => {
      if (!cancelled) {
        void refreshPlaybackCacheInfo(false);
      }
    });

    return () => {
      cancelled = true;
      playbackCacheTask.cancel();
    };
  }, []);

  useEffect(() => cancelPendingScrollUnlock, [cancelPendingScrollUnlock]);

  const handleLogout = () => {
    detachActiveWordbookSnapshot();
    void (async () => {
      await logout();
      await refreshAccounts();
      router.replace("/auth/login");
    })();
  };

  const handleSwitchAccount = async (account: AccountProfile) => {
    if (account.id === activeAccountId) {
      return;
    }

    setSwitchingAccountId(account.id);
    try {
      await activateMobileAccountById(account.id);
      detachActiveWordbookSnapshot();
      setWordbooks([]);
      setWordbookMessage("");
      setActiveWordbookWords([]);
      setActiveWordbookPhrases([]);
      await Promise.all([refreshUser(), refreshAccounts()]);
      try {
        await Promise.all([refreshWordbooks(), syncActiveWordbookWords()]);
      } catch (error) {
        setWordbookMessage(
          getMobileActionFailureFeedback(
            error,
            {
              title: "Wordbooks unavailable",
              message: "We couldn't refresh your wordbooks. Try again.",
            },
            { operation: "settings.wordbooks.refresh_after_account_switch" },
          ).message,
        );
      }
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Account not switched",
            message:
              "We couldn't switch accounts. Your current account is still active.",
          },
          { operation: "settings.account.switch" },
        ),
      );
    } finally {
      setSwitchingAccountId(null);
    }
  };

  const handleRemoveAccount = async (account: AccountProfile) => {
    const confirmed = await confirmNativeDialog({
      title: "Remove account from this device?",
      message: `The saved session for ${account.email} will be removed. Your LumoraLingo account and synced learning data will not be deleted.`,
      confirmLabel: "Remove",
      role: "destructive",
    });
    if (!confirmed) return;

    setRemovingAccountId(account.id);
    try {
      const registry = await removeMobileAccountById(account.id);
      detachActiveWordbookSnapshot();
      setWordbooks([]);
      setActiveWordbookWords([]);
      setActiveWordbookPhrases([]);
      await refreshUser();
      await refreshAccounts();
      if (registry.activeAccountId) {
        await Promise.all([refreshWordbooks(), syncActiveWordbookWords()]);
      } else {
        router.replace("/auth/login");
      }
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Account not removed",
            message:
              "We couldn't remove this saved account. It remains on this device.",
          },
          { operation: "settings.account.remove_from_device" },
        ),
      );
    } finally {
      setRemovingAccountId(null);
    }
  };

  const handleAddAccount = () => {
    router.push(mobileRoutes.authAddAccount() as never);
  };

  const closePasswordSheet = useCallback(() => {
    setPasswordFormVisible(false);
    setOldPassword("");
    setNewPassword("");
    setPasswordError("");
  }, []);

  const handleChangePassword = async () => {
    if (!oldPassword || !newPassword) {
      setPasswordError("Please fill in all fields.");
      return;
    }

    if (newPassword.length < 8) {
      setPasswordError("New password must be at least 8 characters.");
      return;
    }

    setPasswordError("");
    try {
      await changePassword(oldPassword, newPassword);
      closePasswordSheet();
      showNativeNotice({
        message: "Password updated.",
        tone: "success",
      });
    } catch (error) {
      setPasswordError(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Password not changed",
            message:
              "We couldn't update your password. Check your current password and try again.",
          },
          { operation: "settings.password.update" },
        ).message,
      );
    }
  };

  const toggleNotifications = async (value: boolean) => {
    const success = await notificationService.syncDailyReminder(
      reminderTime,
      value,
    );

    if (!success && value) {
      void showNativeAlert({
        title: "Notification unavailable",
        message:
          "Notifications aren't available on this device. Check notification permissions in system settings and try again.",
      });
      setNotificationsEnabled(false);
      return;
    }

    setNotificationsEnabled(value);
  };

  const normalizedPodcastKeymapMode =
    podcastKeymapMode === "vim" ? "vim" : "standard";
  const handleClearPlaybackCache = async () => {
    const confirmed = await confirmNativeDialog({
      title: "Clear playback cache?",
      message:
        "Remove podcast audio kept temporarily for playback? Downloaded episodes stay on this device.",
      confirmLabel: "Clear",
      role: "destructive",
    });
    if (!confirmed) return;

    setPlaybackCacheBusy(true);
    setPlaybackCacheMessage("");
    try {
      const info = await clearMedia3PodcastPlaybackCache();
      setPlaybackCacheInfo(info);
      if (info.cleared) {
        setPlaybackCacheMessage(
          "Playback cache cleared. Podcast downloads were not changed.",
        );
      } else {
        if (info.error) {
          reportMobileActionFailure(info.error, {
            operation: "settings.podcast_cache.clear",
          });
        }
        setPlaybackCacheMessage(
          "We couldn't clear the playback cache. Podcast downloads were not changed. Try again.",
        );
      }
    } catch (error) {
      setPlaybackCacheMessage(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Playback cache not cleared",
            message:
              "We couldn't clear the playback cache. Podcast downloads were not changed. Try again.",
          },
          { operation: "settings.podcast_cache.clear" },
        ).message,
      );
    } finally {
      setPlaybackCacheBusy(false);
    }
  };

  const handleRefreshWordbooks = async () => {
    setWordbookBusy(true);
    setWordbookMessage("");
    try {
      await Promise.all([refreshWordbooks(), syncActiveWordbookWords()]);
    } catch (error) {
      setWordbookMessage(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Wordbooks unavailable",
            message: "We couldn't refresh your wordbooks. Try again.",
          },
          { operation: "settings.wordbooks.refresh" },
        ).message,
      );
    } finally {
      setWordbookBusy(false);
    }
  };

  const handleImportWordbook = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["text/plain", "text/csv", "text/comma-separated-values"],
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (result.canceled || !result.assets?.[0]?.uri) {
        return;
      }

      const asset = result.assets[0];

      setWordbookBusy(true);
      setWordbookMessage("");

      const importResult = await userSettingsApi.importWordbook({
        uri: asset.uri,
        name: asset.name || "Imported Wordbook.txt",
        type: asset.mimeType || "text/plain",
      });
      await Promise.all([refreshWordbooks(), syncActiveWordbookWords()]);
      setWordbookMessage(
        `Added ${importResult.imported_count} entries to \"${importResult.item.name}\". ${importResult.duplicate_count} duplicates and ${importResult.skipped_count} invalid rows skipped.`,
      );
    } catch (error) {
      setWordbookMessage(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Wordbook not imported",
            message:
              "We couldn't import this wordbook. Your existing wordbooks were not changed.",
          },
          { operation: "settings.wordbook.import" },
        ).message,
      );
    } finally {
      setWordbookBusy(false);
    }
  };

  const handleToggleWordbook = async (bookId: number) => {
    if (updatingWordbookIdsRef.current.has(bookId)) return;

    const previousWordbooks = wordbooks;
    const current = wordbooks.find((book) => book.id === bookId);
    if (!current) return;

    setWordbookMessage("");
    updatingWordbookIdsRef.current.add(bookId);
    setWordbooks((items) =>
      items.map((book) =>
        book.id === bookId ? { ...book, is_active: !book.is_active } : book,
      ),
    );
    try {
      await userSettingsApi.setWordbookActive(bookId, !current.is_active);
      await syncActiveWordbookWords();
    } catch (error) {
      setWordbooks(previousWordbooks);
      setWordbookMessage(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Wordbook not updated",
            message:
              "We couldn't save this change. The previous setting was restored.",
          },
          { operation: "settings.wordbook.toggle" },
        ).message,
      );
    } finally {
      updatingWordbookIdsRef.current.delete(bookId);
    }
  };

  const handleDeleteWordbook = async (book: WordbookSummary) => {
    const confirmed = await confirmNativeDialog({
      title: `Delete "${book.name}"?`,
      message:
        "This removes the wordbook and its highlights from your account. This can't be undone.",
      confirmLabel: "Delete",
      role: "destructive",
    });
    if (!confirmed) return;

    setWordbookBusy(true);
    setWordbookMessage("");
    try {
      await userSettingsApi.deleteWordbook(book.id);
      await Promise.all([refreshWordbooks(), syncActiveWordbookWords()]);
    } catch (error) {
      setWordbookMessage(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Wordbook not deleted",
            message: "We couldn't delete this wordbook. It is still available.",
          },
          { operation: "settings.wordbook.delete" },
        ).message,
      );
    } finally {
      setWordbookBusy(false);
    }
  };

  const renderHeader = (title: string, showBack = screen !== "index") => (
    <View className="mb-8">
      {showBack ? (
        <TouchableOpacity
          accessibilityLabel="Back"
          accessibilityRole="button"
          className="self-start mb-4 p-2 -ml-2"
          onPress={() => router.back()}
        >
          <ChevronLeft color={colors.text.primary} size={24} />
        </TouchableOpacity>
      ) : null}
      <Text className="text-text-primary text-3xl font-serif font-bold">
        {title}
      </Text>
    </View>
  );

  const renderAccountSummary = () => (
    <TouchableOpacity
      accessibilityRole="button"
      className="mb-6"
      onPress={() => router.push("/settings/account" as never)}
      style={themedStyles.accountHero}
    >
      {renderAvatar("small")}
      <View className="flex-1 pr-3">
        <Text className="text-text-muted text-xs font-semibold uppercase mb-1">
          Account
        </Text>
        <Text
          className="text-text-primary font-semibold text-base"
          numberOfLines={1}
        >
          {user?.username ||
            user?.email ||
            activeAccount?.email ||
            "No active session"}
        </Text>
        <Text className="text-text-muted text-xs mt-1" numberOfLines={1}>
          {activeAccount
            ? getServerHostLabel(activeAccount.backendBaseUrl, "Unknown server")
            : "No server selected"}
        </Text>
      </View>
      <ChevronRight size={16} color={colors.text.muted} />
    </TouchableOpacity>
  );

  const renderAccountProfileHeader = () => (
    <View className="items-center mb-8">
      <Pressable
        accessibilityLabel="Choose profile picture"
        accessibilityRole="button"
        disabled={avatarBusy}
        onPress={() => void handleChooseAvatar()}
        style={themedStyles.avatarPicker}
      >
        {renderAvatar("large")}
        <View style={themedStyles.avatarEditBadge}>
          {avatarBusy ? (
            <ActivityIndicator color={colors.text.primary} size="small" />
          ) : (
            <Camera color={colors.text.primary} size={15} />
          )}
        </View>
      </Pressable>
      <Text
        className="text-text-primary font-semibold text-lg mt-4 text-center"
        numberOfLines={1}
      >
        {user?.username ||
          user?.email ||
          activeAccount?.email ||
          "No active session"}
      </Text>
      <Text
        className="text-text-muted text-sm mt-1 text-center"
        numberOfLines={1}
      >
        {activeAccount
          ? getServerHostLabel(activeAccount.backendBaseUrl, "Unknown server")
          : "No server selected"}
      </Text>
      {avatarBusy ? (
        <Text className="text-text-muted text-xs mt-2 text-center">
          Uploading profile picture...
        </Text>
      ) : null}
    </View>
  );

  const renderIndex = () => (
    <>
      {renderHeader("Settings", false)}
      {renderAccountSummary()}
      <View className="mb-8">
        <CategoryGroup title="App & UI">
          <CategoryRow
            icon={Palette}
            label="Preferences"
            summary="Theme, pronunciation, speech, and reminders"
            onPress={() => router.push("/settings/preferences" as never)}
          />
        </CategoryGroup>
        <CategoryGroup title="Learning">
          <CategoryRow
            icon={ListChecks}
            label="Learning & Intensive Player"
            summary="Collocations, review capture, replay behavior"
            onPress={() => router.push("/settings/learning" as never)}
          />
          <CategoryRow
            icon={BookOpen}
            label="Shared Wordbooks"
            summary={`${wordbooks.length} wordbook${wordbooks.length === 1 ? "" : "s"}`}
            onPress={() => router.push("/settings/wordbooks" as never)}
          />
          <CategoryRow
            icon={Database}
            label="Dictionaries"
            summary={`${selectedDictionarySourceIds.length} enabled`}
            onPress={() => router.push("/settings/dictionaries" as never)}
          />
        </CategoryGroup>
        <CategoryGroup title="Content & Playback">
          <CategoryRow
            icon={Gauge}
            label="Podcast"
            summary={`${podcastSpeed}x playback`}
            onPress={() => router.push("/settings/podcast" as never)}
          />
        </CategoryGroup>
        <CategoryGroup title="System">
          <CategoryRow
            icon={Cloud}
            label="Server Connection"
            summary={
              backendOverrideEnabled
                ? getServerHostLabel(backendBaseUrl, "Custom server enabled")
                : "Default server"
            }
            onPress={() => router.push("/settings/backend" as never)}
          />
        </CategoryGroup>
      </View>
      <Text className="text-text-muted text-xs text-center font-mono mb-8">
        Lumora Lingo v1.0.0 (Mobile)
      </Text>
    </>
  );

  const renderAccount = () => (
    <>
      {renderHeader("Account")}
      {renderAccountProfileHeader()}
      {renderSavedAccountsList()}
      <Section title="Account Actions">
        <Item
          icon={Key}
          label="Change Password"
          onPress={() => {
            setPasswordError("");
            setPasswordFormVisible(true);
          }}
        />
        <Item icon={Plus} label="Add Account" onPress={handleAddAccount} />
        <Item icon={LogOut} label="Log out" onPress={handleLogout} />
      </Section>
    </>
  );

  const renderSavedAccountsList = () =>
    accountsLoaded && otherSavedAccounts.length > 0 ? (
      <Section title="Saved Accounts">
        {otherSavedAccounts.map((account) => {
          const switching = switchingAccountId === account.id;
          const disabled = switching || Boolean(removingAccountId);
          return (
            <View
              key={account.id}
              className="flex-row items-center gap-3 py-4"
              style={themedStyles.rowShell}
            >
              <Pressable
                accessibilityLabel={`Switch to ${account.email}`}
                accessibilityRole="button"
                disabled={disabled}
                onPress={() => {
                  void handleSwitchAccount(account);
                }}
                className="flex-1"
              >
                <Text
                  className="text-text-primary font-semibold"
                  numberOfLines={1}
                >
                  {account.email}
                </Text>
                <Text
                  className="text-text-muted text-xs mt-1"
                  numberOfLines={1}
                >
                  {switching
                    ? "Switching..."
                    : getServerHostLabel(
                        account.backendBaseUrl,
                        "Unknown server",
                      )}
                </Text>
                <Text
                  className="text-text-muted text-xs mt-1"
                  numberOfLines={1}
                >
                  Tap to switch account
                </Text>
              </Pressable>
              <ChevronRight size={16} color={colors.text.muted} />
              <SettingsActionButton
                accessibilityLabel={`Delete ${account.email}`}
                disabled={
                  removingAccountId === account.id ||
                  Boolean(switchingAccountId)
                }
                icon={<Trash2 size={14} color={colors.status.error} />}
                loading={removingAccountId === account.id}
                onPress={() => handleRemoveAccount(account)}
                size="sm"
                style={themedStyles.iconOnlyButton}
                variant="ghost"
              />
            </View>
          );
        })}
      </Section>
    ) : null;

  const renderPreferences = () => (
    <>
      {renderHeader("Preferences")}
      <UntitledSection>
        <Item
          icon={Palette}
          label="Appearance"
          segmentedValue={theme}
          segmentedOptions={themeOptions}
          onSegmentedChange={setTheme}
        />
        <Item
          icon={Volume2}
          label="Auto-Pronounce"
          isSwitch
          switchValue={autoPronounce}
          onSwitch={setAutoPronounce}
        />
        <Item
          icon={Clock}
          label="Speech Speed"
          pickerValue={ttsRate}
          pickerOptions={ttsSpeedOptions}
          onPickerChange={setTtsRate}
        />
        <Item
          icon={Bell}
          label="Daily Reminder"
          isSwitch
          switchValue={notificationsEnabled}
          onSwitch={toggleNotifications}
        />
      </UntitledSection>
    </>
  );

  const renderLearning = () => (
    <>
      {renderHeader("Learning")}
      <Section title="Learning & Intensive Player">
        <Item
          icon={Gauge}
          label="Marker Prefetch Explanation"
          isSwitch
          switchValue={markerModePrefetchExplanation}
          onSwitch={setMarkerModePrefetchExplanation}
        />
        <Item
          icon={Gauge}
          label="Collocation Display Level"
          segmentedValue={collocationDisplayLevel}
          segmentedOptions={collocationDisplayLevelOptions}
          onSegmentedChange={setCollocationDisplayLevel}
        />
        <Item
          icon={Gauge}
          label="Lookup Follow-up Limit"
          pickerValue={contextualLookupMaxTurns}
          pickerOptions={contextualLookupTurnOptions}
          onPickerChange={setContextualLookupMaxTurns}
        />
        <Item
          icon={Gauge}
          label="Podcast Shortcut Mode"
          segmentedValue={normalizedPodcastKeymapMode}
          segmentedOptions={podcastKeymapModeOptions}
          onSegmentedChange={setPodcastKeymapMode}
        />
        <Item
          icon={Gauge}
          label="Replay After Mark"
          pickerValue={unclearMarkAutoReplayCount}
          pickerOptions={unclearReplayCountOptions}
          onPickerChange={setUnclearMarkAutoReplayCount}
        />
        <Item
          icon={Gauge}
          label="Reveal Context On Final Replay"
          isSwitch
          switchValue={unclearMarkRevealContextOnFinalReplay}
          onSwitch={setUnclearMarkRevealContextOnFinalReplay}
        />
        <Text className="text-text-muted text-xs leading-5 px-4 pt-2 pb-1">
          Basic shows difficult collocations only, Core adds medium phrases, and
          Full shows all phrases. The level applies across every learning mode
          and syncs with Web.
        </Text>
      </Section>
    </>
  );

  const renderWordbooks = () => (
    <>
      {renderHeader("Shared Wordbooks")}
      <UntitledSection>
        <View className="p-4 gap-3">
          <View className="flex-row gap-2">
            <View className="flex-1">
              <SettingsActionButton
                disabled={wordbookBusy}
                icon={<Upload size={14} color={colors.text.primary} />}
                label={wordbookBusy ? "Working..." : "Import File"}
                loading={wordbookBusy}
                onPress={handleImportWordbook}
                variant="secondary"
              />
            </View>
            <SettingsActionButton
              disabled={wordbookBusy}
              icon={<RefreshCw size={14} color={colors.text.muted} />}
              onPress={() => void handleRefreshWordbooks()}
              variant="secondary"
            />
          </View>
          <View
            className="rounded-xl border border-border-subtle bg-surface-canvas overflow-hidden"
            style={nativeWindFallbacks.borderSubtle}
          >
            {wordbooks.length === 0 ? (
              <View className="px-3 py-3">
                <Text className="text-text-muted text-sm">
                  No wordbooks yet. Import a file to create one.
                </Text>
              </View>
            ) : (
              wordbooks.map((book, index) => (
                <WordbookRow
                  key={book.id}
                  book={book}
                  disabled={wordbookBusy}
                  isLast={index >= wordbooks.length - 1}
                  onDelete={handleDeleteWordbook}
                  onToggle={(bookId) => void handleToggleWordbook(bookId)}
                />
              ))
            )}
          </View>
          {wordbookMessage ? (
            <Text className="text-action-primary-bg text-xs leading-5">
              {wordbookMessage}
            </Text>
          ) : null}
        </View>
      </UntitledSection>
    </>
  );

  const renderDictionaries = () => (
    <>
      {renderHeader("Dictionaries")}
      <UntitledSection>
        <DictionarySourceSettingsSection
          dictionaryMessage={dictionaryMessage}
          dictionaryRuntimeState={dictionaryRuntimeState}
          dictionarySources={dictionarySources}
          enabledDictionarySourceIds={selectedDictionarySourceIds}
          onDragActiveChange={handleDictionaryDragActiveChange}
          onSetEnabledDictionarySourceIds={setEnabledDictionarySourceIds}
        />
      </UntitledSection>
    </>
  );

  const renderBackend = () => (
    <>
      {renderHeader("Server Connection")}
      <Section title="Server">
        <Item
          icon={Cloud}
          label="Use a Custom Server"
          isSwitch
          switchValue={backendOverrideEnabled}
          onSwitch={setBackendOverrideEnabled}
        />
        {backendOverrideEnabled && (
          <View className="p-4 gap-3">
            <View>
              <SettingsTextField
                label="Server Address"
                onChangeText={setBackendBaseUrl}
                placeholder="https://your-domain.com"
                value={backendBaseUrl}
              />
              <Text className="text-text-muted text-xs mt-2">
                Enter the server origin, such as https://your-domain.com. Do not
                add /api at the end.
              </Text>
            </View>
          </View>
        )}
        <DesignSystemSettingsRow
          onNavigate={(path) => router.push(path as never)}
        />
      </Section>
    </>
  );

  const renderPodcast = () => (
    <>
      {renderHeader("Podcast")}
      <UntitledSection>
        <Item
          icon={Gauge}
          label="Default Podcast Speed"
          pickerValue={podcastSpeed}
          pickerOptions={podcastSpeedOptions}
          onPickerChange={setPodcastSpeed}
        />
        <Item
          icon={Cloud}
          label="Use Server for Podcast Audio"
          isSwitch
          switchValue={podcastProxyPlaybackEnabled}
          onSwitch={setPodcastProxyPlaybackEnabled}
        />
        <View
          className="py-4"
          style={themedStyles.rowShell}
          testID="podcast-playback-cache-row"
        >
          <View className="flex-row items-start justify-between gap-3">
            <View className="flex-1">
              <View className="flex-row items-center">
                <Cloud size={20} color={colors.text.muted} />
                <Text className="text-text-primary ml-3 font-semibold">
                  Playback Cache
                </Text>
              </View>
              <Text className="text-text-muted text-xs leading-5 mt-2">
                Podcast audio kept temporarily for smoother playback. Downloaded
                episodes are managed separately.
              </Text>
            </View>
            <Text className="text-text-secondary text-xs font-bold text-right mt-1">
              {playbackCacheBusy
                ? "Checking..."
                : getPlaybackCacheSummary(playbackCacheInfo)}
            </Text>
          </View>
          <View className="mt-4" style={themedStyles.cacheProgressTrack}>
            <View
              style={[
                themedStyles.cacheProgressFill,
                { width: `${playbackCacheUsagePercent}%` },
              ]}
            />
          </View>
          <View className="flex-row gap-2 mt-4">
            <View className="flex-1">
              <SettingsActionButton
                disabled={playbackCacheBusy}
                icon={<RefreshCw size={14} color={colors.text.primary} />}
                label="Refresh"
                loading={playbackCacheBusy}
                onPress={() => void refreshPlaybackCacheInfo()}
                variant="secondary"
              />
            </View>
            <View className="flex-1">
              <SettingsActionButton
                disabled={playbackCacheBusy || !playbackCacheAvailable}
                icon={
                  <Trash2
                    size={14}
                    color={
                      playbackCacheAvailable
                        ? colors.status.error
                        : colors.text.muted
                    }
                  />
                }
                label="Clear"
                onPress={handleClearPlaybackCache}
                variant={playbackCacheAvailable ? "danger" : "secondary"}
              />
            </View>
          </View>
          {playbackCacheMessage ? (
            <Text className="text-text-muted text-xs leading-5 mt-3">
              {playbackCacheMessage}
            </Text>
          ) : null}
        </View>
      </UntitledSection>
    </>
  );

  const renderScreenContent = () => {
    switch (screen) {
      case "account":
        return renderAccount();
      case "preferences":
        return renderPreferences();
      case "learning":
        return renderLearning();
      case "wordbooks":
        return renderWordbooks();
      case "dictionaries":
        return renderDictionaries();
      case "backend":
        return renderBackend();
      case "podcast":
        return renderPodcast();
      case "index":
      default:
        return renderIndex();
    }
  };

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-surface-canvas"
      style={surfaces.page}
    >
      <ScrollView ref={settingsScrollViewRef} className="flex-1 px-6 pt-6">
        {renderScreenContent()}
      </ScrollView>

      <SettingsPasswordDialog
        actions={
          <>
            <View className="flex-1">
              <SettingsActionButton
                label="Cancel"
                onPress={closePasswordSheet}
                variant="secondary"
              />
            </View>
            <View className="flex-1">
              <SettingsActionButton
                disabled={isLoading}
                label="Update"
                loading={isLoading}
                onPress={() => {
                  void handleChangePassword();
                }}
                variant="primary"
              />
            </View>
          </>
        }
        onDismiss={closePasswordSheet}
        title="Change Password"
        visible={passwordFormVisible}
      >
        <SettingsTextField
          label="Current Password"
          onChangeText={(value) => {
            setOldPassword(value);
            if (passwordError) setPasswordError("");
          }}
          secureTextEntry
          value={oldPassword}
        />
        <SettingsTextField
          label="New Password"
          onChangeText={(value) => {
            setNewPassword(value);
            if (passwordError) setPasswordError("");
          }}
          secureTextEntry
          value={newPassword}
        />
        {passwordError ? (
          <Text
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
            className="text-xs text-action-destructive-bg"
            testID="password-form-error"
          >
            {passwordError}
          </Text>
        ) : null}
      </SettingsPasswordDialog>
    </SafeAreaView>
  );
}

export default function SettingsIndexScreen() {
  return <SettingsScreen screen="index" />;
}

export function AccountSettingsScreen() {
  return <SettingsScreen screen="account" />;
}

export function PreferencesSettingsScreen() {
  return <SettingsScreen screen="preferences" />;
}

export function LearningSettingsScreen() {
  return <SettingsScreen screen="learning" />;
}

export function WordbooksSettingsScreen() {
  return <SettingsScreen screen="wordbooks" />;
}

export function DictionariesSettingsScreen() {
  return <SettingsScreen screen="dictionaries" />;
}

export function BackendSettingsScreen() {
  return <SettingsScreen screen="backend" />;
}

export function PodcastSettingsScreen() {
  return <SettingsScreen screen="podcast" />;
}
