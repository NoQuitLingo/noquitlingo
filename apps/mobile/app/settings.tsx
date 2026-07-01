import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  Alert,
  Modal,
  TextInput,
  StyleSheet,
  ActivityIndicator,
  InteractionManager,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as DocumentPicker from "expo-document-picker";
import {
  dictionaryApi,
  userSettingsApi,
  type DictionarySourceSummary,
  type WordbookSummary,
} from "@lumoralingo/api";
import {
  useAuthStore,
  useSettingsStore,
} from "@lumoralingo/store";
import { notificationService } from "../src/services/NotificationService";
import {
  LogOut,
  ArrowLeftRight,
  ChevronRight,
  Bell,
  Volume2,
  Clock,
  Key,
  X,
  Gauge,
  Cloud,
  Upload,
  BookOpen,
  Plus,
  Trash2,
  RefreshCw,
  Check,
} from "lucide-react-native";
import { useRouter } from "expo-router";
import { memo, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { type AccountProfile } from "@lumoralingo/shared";
import {
  activateMobileAccountById,
  readMobileAccountRegistry,
  removeMobileAccountById,
} from "../src/lib/platform-init";
import {
  clearMedia3PodcastPlaybackCache,
  getMedia3PodcastPlaybackCacheInfo,
  type Media3PodcastPlaybackCacheInfo,
} from "../src/features/podcast/media3Audio";
import { mobileRoutes } from "../src/navigation/routes";
import { DesignSystemSettingsRow } from "../src/features/settings/DesignSystemSettingsRow";
import { DictionarySourceSettingsSection } from "../src/features/settings/DictionarySourceSettingsSection";
import {
  ExpoSettingsCheckbox,
  ExpoSettingsPicker,
  ExpoSettingsSegmentedControl,
  type ExpoSettingsPickerOption,
  ExpoSettingsSwitch,
} from "../src/features/settings/ExpoSettingsControls";
import {
  setDictionarySourcePreferenceIds,
  useDictionarySourcePreferenceIds,
} from "../src/lib/dictionarySourcePreferences";
import { nativeWindFallbacks } from "../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../src/styles/surfaces";
import { colorTokens, rgbaToken, shadowTokens } from "../src/styles/tokens";

const styles = StyleSheet.create({
  sectionShell: {
    backgroundColor: "transparent",
  },
  rowShell: {
    backgroundColor: "transparent",
    borderBottomWidth: 1,
    borderBottomColor: colorTokens.border.subtle,
  },
  textInputShell: {
    backgroundColor: rgbaToken(colorTokens.surface.canvasRgb, 0.8),
    borderWidth: 1,
    borderColor: colorTokens.surface.subtle,
  },
  strongSurface: {
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.96),
    borderWidth: 1,
    borderColor: colorTokens.border.subtle,
    ...shadowTokens.soft,
  },
  cacheProgressFill: {
    backgroundColor: colorTokens.text.primary,
    borderRadius: 999,
    height: "100%",
  },
  cacheProgressTrack: {
    backgroundColor: colorTokens.border.subtle,
    borderRadius: 999,
    height: 8,
    overflow: "hidden",
  },
  modalScrim: {
    backgroundColor: rgbaToken(colorTokens.overlay.scrimRgb, 0.8),
  },
  disabledControl: {
    opacity: 0.5,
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
});

const ttsSpeedOptions: ExpoSettingsPickerOption<number>[] = [
  0.5, 0.75, 1, 1.25, 1.5, 2,
].map((value) => ({ label: `${value}x`, value }));

const podcastSpeedOptions: ExpoSettingsPickerOption<number>[] = [
  0.5, 0.75, 1, 1.25, 1.5, 1.75, 2,
].map((value) => ({ label: `${value}x`, value }));

const podcastKeymapModeOptions: ExpoSettingsPickerOption<"standard" | "vim">[] = [
  { label: "Standard", value: "standard" },
  { label: "Vim", value: "vim" },
];

const realtimeCaptionProviderOptions: ExpoSettingsPickerOption<string>[] = [
  { label: "Backend default", value: "" },
  { label: "Voxtral", value: "voxtral" },
  { label: "Fun-ASR", value: "fun_asr" },
  { label: "Xfyun RTASR", value: "xfyun_rtasr" },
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
}) => (
  <View className="mb-8">
    <Text className="text-text-primary text-lg font-serif font-bold mb-4">
      {title}
    </Text>
    <View style={styles.sectionShell}>{children}</View>
  </View>
);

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
  const hasNativeControl = Boolean(pickerOptions || segmentedOptions || isSwitch);
  if (segmentedOptions) {
    return (
      <View className="py-4" style={styles.rowShell}>
        <View className="flex-row items-center pr-3">
          <Icon size={20} color={colorTokens.text.muted} />
          <Text className="text-text-primary ml-3 font-medium" numberOfLines={1}>
            {label}
          </Text>
        </View>
        <View style={styles.segmentedControlSlot}>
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
      style={styles.rowShell}
    >
      <View className="flex-1 flex-row items-center pr-3">
        <Icon size={20} color={colorTokens.text.muted} />
        <Text className="text-text-primary ml-3 font-medium" numberOfLines={1}>
          {label}
        </Text>
      </View>
      <View
        style={[
          styles.controlSlot,
          pickerOptions || segmentedOptions
            ? styles.pickerControlSlot
            : styles.valueControlSlot,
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
            <ChevronRight size={16} color={colorTokens.text.muted} />
          </>
        )}
      </View>
    </TouchableOpacity>
  );
});

export default function SettingsScreen() {
  const { logout, user, changePassword, isLoading, refreshUser } =
    useAuthStore();
  const {
    ttsRate,
    podcastSpeed,
    podcastProxyPlaybackEnabled,
    podcastKeymapMode,
    notificationsEnabled,
    reminderTime,
    autoPronounce,
    autoAddLookupToReview,
    markerModePrefetchExplanation,
    focusListeningQuickMarkEnabled,
    focusListeningTranscriptRevealOnDemand,
    backendOverrideEnabled,
    backendBaseUrl,
    realtimeCaptionProvider,
    enabledDictionarySourceIds: legacyEnabledDictionarySourceIds,
    setTtsRate,
    setPodcastSpeed,
    setPodcastProxyPlaybackEnabled,
    setPodcastKeymapMode,
    setNotificationsEnabled,
    setReminderTime,
    setAutoPronounce,
    setAutoAddLookupToReview,
    setMarkerModePrefetchExplanation,
    setFocusListeningQuickMarkEnabled,
    setFocusListeningTranscriptRevealOnDemand,
    setActiveWordbookWords,
    setBackendOverrideEnabled,
    setBackendBaseUrl,
    setRealtimeCaptionProvider,
  } = useSettingsStore();
  const effectiveDictionarySourceIds = useDictionarySourcePreferenceIds(
    legacyEnabledDictionarySourceIds,
  );
  const router = useRouter();

  const [passwordModalVisible, setPasswordModalVisible] = useState(false);
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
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
  >([]);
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

  const activeWordbooks = wordbooks.filter((book) => book.is_active);
  const activeAccount =
    accounts.find((account) => account.id === activeAccountId) || null;
  const playbackCacheAvailable = playbackCacheInfo?.available === true;
  const playbackCacheUsagePercent =
    getPlaybackCacheUsagePercent(playbackCacheInfo);

  const refreshAccounts = async () => {
    try {
      const registry = await readMobileAccountRegistry();
      setAccounts(registry.accounts);
      setActiveAccountId(registry.activeAccountId);
    } finally {
      setAccountsLoaded(true);
    }
  };

  const refreshWordbooks = async () => {
    const response = await userSettingsApi.getWordbooks();
    setWordbooks(Array.isArray(response?.items) ? response.items : []);
  };

  const refreshDictionarySources = async () => {
    setDictionaryMessage("");
    try {
      const response = await dictionaryApi.listSources();
      const items = Array.isArray(response?.items) ? response.items : [];
      setDictionarySources(items);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to load dictionary sources.";
      setDictionaryMessage(message);
    }
  };

  const syncActiveWordbookWords = async () => {
    const response = await userSettingsApi.getActiveWordbookWords();
    setActiveWordbookWords(
      Array.isArray(response?.words) ? response.words : [],
    );
  };

  const refreshPlaybackCacheInfo = async (showBusy = true) => {
    if (showBusy) {
      setPlaybackCacheBusy(true);
    }
    setPlaybackCacheMessage("");
    try {
      const info = await getMedia3PodcastPlaybackCacheInfo();
      setPlaybackCacheInfo(info);
      if (!info.available && info.error) {
        setPlaybackCacheMessage(info.error);
      }
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to read playback cache info.";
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
        console.error("Failed to load saved accounts", error);
      }
    });

    void refreshWordbooks().catch((error) => {
      if (!cancelled) {
        console.error("Failed to load wordbooks", error);
        setWordbookMessage("Failed to load wordbooks.");
      }
    });

    void syncActiveWordbookWords().catch((error) => {
      if (!cancelled) {
        console.error("Failed to load active wordbook words", error);
        setWordbookMessage("Failed to load wordbooks.");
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
      await refreshUser();
      await refreshAccounts();
    } catch (error) {
      Alert.alert(
        "Switch failed",
        error instanceof Error ? error.message : "Failed to switch account.",
      );
    } finally {
      setSwitchingAccountId(null);
    }
  };

  const handleRemoveAccount = (account: AccountProfile) => {
    Alert.alert(
      "Remove Account",
      `Delete ${account.email} from this device? Its saved session will be removed.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setRemovingAccountId(account.id);
              try {
                const registry = await removeMobileAccountById(account.id);
                await refreshUser();
                await refreshAccounts();
                if (!registry.activeAccountId) {
                  router.replace("/auth/login");
                }
              } catch (error) {
                Alert.alert(
                  "Remove failed",
                  error instanceof Error
                    ? error.message
                    : "Failed to remove account.",
                );
              } finally {
                setRemovingAccountId(null);
              }
            })();
          },
        },
      ],
    );
  };

  const handleAddAccount = () => {
    router.push(mobileRoutes.authAddAccount() as never);
  };

  const handleChangePassword = async () => {
    if (!oldPassword || !newPassword) {
      Alert.alert("Error", "Please fill in all fields");
      return;
    }

    if (newPassword.length < 8) {
      Alert.alert("Error", "New password must be at least 8 characters");
      return;
    }

    try {
      await changePassword(oldPassword, newPassword);
      Alert.alert("Success", "Password updated successfully");
      setPasswordModalVisible(false);
      setOldPassword("");
      setNewPassword("");
    } catch (e: any) {
      Alert.alert("Error", e.message || "Failed to update password");
    }
  };

  const toggleNotifications = async (value: boolean) => {
    const success = await notificationService.syncDailyReminder(
      reminderTime,
      value,
    );

    if (!success && value) {
      Alert.alert(
        "Notification Unavailable",
        "Notifications are not supported in this runtime or permissions were denied.",
      );
      setNotificationsEnabled(false);
      return;
    }

    setNotificationsEnabled(value);
  };

  const normalizedPodcastKeymapMode =
    podcastKeymapMode === "vim" ? "vim" : "standard";
  const realtimeCaptionProviderValues = realtimeCaptionProviderOptions.map(
    (option) => option.value,
  );
  const normalizedRealtimeCaptionProvider = realtimeCaptionProviderValues.includes(
    realtimeCaptionProvider || "",
  )
    ? realtimeCaptionProvider || ""
    : "";

  const handleClearPlaybackCache = () => {
    Alert.alert(
      "Clear Playback Cache",
      "Remove cached remote podcast audio from this device? Downloaded episodes stay untouched.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setPlaybackCacheBusy(true);
              setPlaybackCacheMessage("");
              try {
                const info = await clearMedia3PodcastPlaybackCache();
                setPlaybackCacheInfo(info);
                setPlaybackCacheMessage(
                  info.cleared
                    ? "Playback cache cleared. Podcast downloads were not changed."
                    : info.error || "Playback cache could not be cleared.",
                );
              } catch (error) {
                const message =
                  error instanceof Error
                    ? error.message
                    : "Failed to clear playback cache.";
                setPlaybackCacheMessage(message);
              } finally {
                setPlaybackCacheBusy(false);
              }
            })();
          },
        },
      ],
    );
  };

  const deriveWordbookNameFromFile = (fileName: string) => {
    const withoutExtension = fileName.replace(/\.[^.]+$/, "").trim();
    const normalized = withoutExtension
      .replace(/[\s_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return normalized || "Imported Wordbook";
  };

  const handleRefreshWordbooks = async () => {
    setWordbookBusy(true);
    setWordbookMessage("");
    try {
      await Promise.all([refreshWordbooks(), syncActiveWordbookWords()]);
    } catch (error) {
      setWordbookMessage(
        error instanceof Error ? error.message : "Failed to refresh wordbooks.",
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
      const expectedName = deriveWordbookNameFromFile(
        asset.name || "Imported Wordbook",
      );

      setWordbookBusy(true);
      setWordbookMessage("");

      let targetBook = wordbooks.find(
        (book) => book.name.toLowerCase() === expectedName.toLowerCase(),
      );

      if (!targetBook) {
        const created = await userSettingsApi.createWordbook(expectedName);
        targetBook = created.item;
      }

      const importResult = await userSettingsApi.importWordsToWordbook(
        targetBook.id,
        asset.uri,
        asset.name || `${expectedName}.txt`,
        asset.mimeType || "text/plain",
      );

      const nextActiveIds = Array.from(
        new Set([...activeWordbooks.map((book) => book.id), targetBook.id]),
      );
      await userSettingsApi.setActiveWordbooks(nextActiveIds);
      await Promise.all([refreshWordbooks(), syncActiveWordbookWords()]);
      setWordbookMessage(
        `Imported ${importResult.imported_count} new words into \"${targetBook.name}\".`,
      );
    } catch (error) {
      console.error("Failed to import wordbook", error);
      setWordbookMessage(
        error instanceof Error ? error.message : "Failed to import wordbook.",
      );
    } finally {
      setWordbookBusy(false);
    }
  };

  const handleToggleWordbook = async (bookId: number) => {
    if (updatingWordbookIdsRef.current.has(bookId)) return;

    const currentActiveIds = activeWordbooks.map((book) => book.id);
    const nextActiveIds = currentActiveIds.includes(bookId)
      ? currentActiveIds.filter((id) => id !== bookId)
      : [...currentActiveIds, bookId];
    const previousWordbooks = wordbooks;

    setWordbookMessage("");
    updatingWordbookIdsRef.current.add(bookId);
    setWordbooks((items) =>
      items.map((book) =>
        book.id === bookId ? { ...book, is_active: !book.is_active } : book,
      ),
    );
    try {
      await userSettingsApi.setActiveWordbooks(nextActiveIds);
      await syncActiveWordbookWords();
    } catch (error) {
      setWordbooks(previousWordbooks);
      console.error("Failed to update wordbooks", error);
      setWordbookMessage(
        error instanceof Error ? error.message : "Failed to update wordbooks.",
      );
    } finally {
      updatingWordbookIdsRef.current.delete(bookId);
    }
  };

  const handleDeleteWordbook = async (book: WordbookSummary) => {
    Alert.alert(
      "Delete Wordbook",
      `Delete \"${book.name}\" and remove its highlights?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setWordbookBusy(true);
              setWordbookMessage("");
              try {
                await userSettingsApi.deleteWordbook(book.id);
                await Promise.all([
                  refreshWordbooks(),
                  syncActiveWordbookWords(),
                ]);
                setWordbookMessage(`Deleted \"${book.name}\".`);
              } catch (error) {
                console.error("Failed to delete wordbook", error);
                setWordbookMessage(
                  error instanceof Error
                    ? error.message
                    : "Failed to delete wordbook.",
                );
              } finally {
                setWordbookBusy(false);
              }
            })();
          },
        },
      ],
    );
  };

  const formInputClass = "rounded-xl p-3 text-text-primary";

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-surface-canvas"
      style={surfaceStyles.page}
    >
      <ScrollView
        ref={settingsScrollViewRef}
        className="flex-1 px-6 pt-6"
      >
        <Text className="text-text-primary text-3xl font-serif font-bold mb-8">
          Settings
        </Text>

        <Section title="Account">
          <View className="flex-row items-center py-4" style={styles.rowShell}>
            <View className="flex-1 flex-row items-center pr-3">
              <View className="w-10 h-10 rounded-full bg-action-primary-bg items-center justify-center">
                <Text className="text-text-inverse font-bold text-sm">
                  {(user?.username || user?.email || activeAccount?.email || "U")[0]?.toUpperCase() || "U"}
                </Text>
              </View>
              <View className="ml-3 flex-1">
                <Text className="text-text-primary font-semibold text-sm" numberOfLines={1}>
                  {user?.username || "User"}
                </Text>
                <Text className="text-text-muted text-xs mt-0.5" numberOfLines={1}>
                  {user?.email || activeAccount?.email || "No active session"}
                </Text>
                {activeAccountId ? (
                  <Text className="text-action-primary-bg text-[10px] font-mono uppercase mt-1" numberOfLines={1}>
                    Active account
                  </Text>
                ) : null}
              </View>
            </View>
            <View className="flex-row items-center gap-1">
              <TouchableOpacity
                onPress={handleAddAccount}
                disabled={isLoading || Boolean(switchingAccountId) || Boolean(removingAccountId)}
                className="h-9 w-9 rounded-lg border border-border-default bg-surface-card items-center justify-center"
                style={nativeWindFallbacks.borderDefault}
                accessibilityLabel="Add account"
              >
                <Plus size={16} color={colorTokens.text.primary} />
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleLogout}
                disabled={isLoading}
                className="h-9 w-9 rounded-lg border border-border-default items-center justify-center"
                style={nativeWindFallbacks.borderDefault}
                accessibilityLabel="Log out"
              >
                <LogOut size={16} color={colorTokens.status.error} />
              </TouchableOpacity>
            </View>
          </View>

          <View className="pt-4 pb-2" style={styles.rowShell}>
            <Text className="text-text-muted text-[10px] font-mono uppercase mb-2">
              Saved accounts
            </Text>
            {accounts.length > 0 ? (
              <View className="overflow-hidden">
              {accounts.map((account) => {
                const isActive = account.id === activeAccountId;
                const isSwitching = switchingAccountId === account.id;
                const isRemoving = removingAccountId === account.id;
                return (
                  <View
                    key={account.id}
                    className="flex-row items-center justify-between py-3"
                    style={styles.rowShell}
                  >
                    <View
                      className="w-8 h-8 rounded-full border border-border-default bg-surface-card items-center justify-center mr-3"
                      style={nativeWindFallbacks.borderDefault}
                    >
                      <Text className="text-text-secondary text-xs font-bold">
                        {account.email[0]?.toUpperCase() || "U"}
                      </Text>
                    </View>
                    <View className="flex-1 pr-2">
                      <Text className="text-text-primary font-semibold text-sm" numberOfLines={1}>
                        {account.email}
                      </Text>
                      <Text className="text-text-muted text-[11px] font-mono uppercase mt-0.5" numberOfLines={1}>
                        {account.backendBaseUrl}
                      </Text>
                    </View>
                    <View className="flex-row items-center gap-1.5">
                      {isActive ? (
                        <View
                          className="h-8 w-8 rounded-lg border border-action-primary-bg/30 bg-action-primary-bg/10 items-center justify-center"
                          style={nativeWindFallbacks.primarySoft}
                          accessibilityLabel="Active account"
                        >
                          <Check size={16} color={colorTokens.text.primary} />
                        </View>
                      ) : (
                        <TouchableOpacity
                          onPress={() => {
                            void handleSwitchAccount(account);
                          }}
                          disabled={
                            Boolean(switchingAccountId) ||
                            Boolean(removingAccountId)
                          }
                          className="h-8 w-8 rounded-lg border border-border-default bg-surface-card items-center justify-center"
                          style={nativeWindFallbacks.borderDefault}
                          accessibilityLabel={`Switch to ${account.email}`}
                        >
                          {isSwitching ? (
                            <ActivityIndicator size="small" color={colorTokens.text.primary} />
                          ) : (
                            <ArrowLeftRight size={14} color={colorTokens.text.muted} />
                          )}
                        </TouchableOpacity>
                      )}
                      <TouchableOpacity
                        onPress={() => handleRemoveAccount(account)}
                        disabled={
                          Boolean(switchingAccountId) ||
                          Boolean(removingAccountId)
                        }
                        className="h-8 w-8 rounded-lg items-center justify-center"
                        style={nativeWindFallbacks.borderDefault}
                        accessibilityLabel={`Delete ${account.email}`}
                      >
                        {isRemoving ? (
                          <ActivityIndicator size="small" color={colorTokens.status.error} />
                        ) : (
                          <Trash2 size={16} color={colorTokens.status.error} />
                        )}
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              })}
              </View>
            ) : accountsLoaded ? (
              <Text className="rounded-xl border border-border-default bg-surface-raised px-3 py-3 text-text-muted text-sm" style={nativeWindFallbacks.borderDefault}>
                No saved accounts on this device.
              </Text>
            ) : (
              <View className="flex-row items-center rounded-xl border border-border-default bg-surface-raised px-3 py-3" style={nativeWindFallbacks.borderDefault}>
                <ActivityIndicator size="small" color={colorTokens.text.muted} />
                <Text className="ml-2 text-text-muted text-sm">
                  Loading saved accounts...
                </Text>
              </View>
            )}
          </View>
          <Item
            icon={Key}
            label="Change Password"
            onPress={() => setPasswordModalVisible(true)}
            isLast
          />
        </Section>

        <Section title="Preferences">
          <Item
            icon={Volume2}
            label="Auto-Pronounce"
            isSwitch
            switchValue={autoPronounce}
            onSwitch={setAutoPronounce}
          />
          <Item
            icon={Clock}
            label="TTS Speed"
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
        </Section>

        <Section title="Learning & Intensive Player">
          <Item
            icon={Volume2}
            label="Auto Add Lookup to Review"
            isSwitch
            switchValue={autoAddLookupToReview}
            onSwitch={setAutoAddLookupToReview}
          />
          <Item
            icon={Gauge}
            label="Marker Prefetch Explanation"
            isSwitch
            switchValue={markerModePrefetchExplanation}
            onSwitch={setMarkerModePrefetchExplanation}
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
            label="Focus Listening Quick Mark"
            isSwitch
            switchValue={focusListeningQuickMarkEnabled}
            onSwitch={setFocusListeningQuickMarkEnabled}
          />
          <Item
            icon={Gauge}
            label="Transcript On-Demand In Review"
            isSwitch
            switchValue={focusListeningTranscriptRevealOnDemand}
            onSwitch={setFocusListeningTranscriptRevealOnDemand}
          />
          <Text className="text-text-muted text-xs leading-5 px-4 pt-2 pb-1">
            These controls align the mobile learning loop with web defaults for
            lookup capture, marker prefetch, and intensive listening behavior.
          </Text>
        </Section>

        <Section title="Shared Wordbooks">
          <View className="p-4 gap-3">
            <View className="flex-row gap-2">
              <TouchableOpacity
                onPress={handleImportWordbook}
                disabled={wordbookBusy}
                className="flex-1 rounded-xl border border-action-primary-bg/30 bg-action-primary-bg/10 px-3 py-3"
                style={nativeWindFallbacks.primarySoft}
              >
                <View className="flex-row items-center justify-center">
                  {wordbookBusy ? (
                    <ActivityIndicator
                      size="small"
                      color={colorTokens.text.primary}
                    />
                  ) : (
                    <Upload size={14} color={colorTokens.text.primary} />
                  )}
                  <Text className="ml-2 text-action-primary-bg text-xs font-bold uppercase">
                    {wordbookBusy ? "Working..." : "Import File"}
                  </Text>
                </View>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => {
                  void handleRefreshWordbooks();
                }}
                disabled={wordbookBusy}
                className="rounded-xl border border-border-subtle bg-surface-canvas px-3 py-3"
                style={nativeWindFallbacks.borderSubtle}
              >
                <RefreshCw size={14} color={colorTokens.text.muted} />
              </TouchableOpacity>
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
                  <View
                    key={book.id}
                    className={`px-3 py-3 ${index < wordbooks.length - 1 ? "border-b border-border-subtle" : ""}`}
                    style={
                      index < wordbooks.length - 1
                        ? nativeWindFallbacks.borderBottomSubtle
                        : undefined
                    }
                  >
                    <View className="flex-row items-start justify-between gap-3">
                      <View className="flex-1">
                        <View className="flex-row items-center">
                          <BookOpen
                            size={14}
                            color={
                              book.is_active
                                ? colorTokens.text.primary
                                : colorTokens.text.muted
                            }
                          />
                          <Text className="ml-2 text-text-primary font-medium">
                            {book.name}
                          </Text>
                        </View>
                        <Text className="text-text-muted text-xs mt-1">
                          {book.word_count} words
                        </Text>
                      </View>
                      <View className="flex-row items-center gap-2">
                        <ExpoSettingsCheckbox
                          disabled={wordbookBusy}
                          onValueChange={() => {
                            void handleToggleWordbook(book.id);
                          }}
                          value={book.is_active}
                        />
                        <TouchableOpacity
                          onPress={() => {
                            void handleDeleteWordbook(book);
                          }}
                          disabled={wordbookBusy}
                          className="rounded-lg border border-border-subtle bg-surface-card px-2.5 py-1.5"
                          style={nativeWindFallbacks.borderSubtle}
                        >
                          <Trash2 size={12} color={colorTokens.text.muted} />
                        </TouchableOpacity>
                      </View>
                    </View>
                  </View>
                ))
              )}
            </View>

            {wordbookMessage ? (
              <Text className="text-action-primary-bg text-xs leading-5">
                {wordbookMessage}
              </Text>
            ) : null}
          </View>
        </Section>

        <Section title="Dictionaries">
          <DictionarySourceSettingsSection
            dictionaryMessage={dictionaryMessage}
            dictionarySources={dictionarySources}
            enabledDictionarySourceIds={effectiveDictionarySourceIds}
            onDragActiveChange={handleDictionaryDragActiveChange}
            onSetEnabledDictionarySourceIds={setDictionarySourcePreferenceIds}
          />
        </Section>

        <Section title="Backend Connection">
          <Item
            icon={Cloud}
            label="Backend Override"
            isSwitch
            switchValue={backendOverrideEnabled}
            onSwitch={setBackendOverrideEnabled}
            isLast={!backendOverrideEnabled}
          />
          {backendOverrideEnabled && (
            <View className="p-4 gap-3">
              <View>
                <Text className="text-text-muted text-xs uppercase mb-2 font-bold">
                  Backend Base URL
                </Text>
                <TextInput
                  value={backendBaseUrl}
                  onChangeText={setBackendBaseUrl}
                  className={formInputClass}
                  style={styles.textInputShell}
                  placeholder="https://your-domain.com"
                  placeholderTextColor={colorTokens.text.muted}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Text className="text-text-muted text-xs mt-2">
                  Use ingress origin only. Do not include /api.
                </Text>
              </View>
            </View>
          )}
          <DesignSystemSettingsRow
            onNavigate={(path) => router.push(path as never)}
          />
        </Section>

        <Section title="Podcast">
          <Item
            icon={Gauge}
            label="Default Podcast Speed"
            pickerValue={podcastSpeed}
            pickerOptions={podcastSpeedOptions}
            onPickerChange={setPodcastSpeed}
          />
          <Item
            icon={Cloud}
            label="Podcast Audio Proxy"
            isSwitch
            switchValue={podcastProxyPlaybackEnabled}
            onSwitch={setPodcastProxyPlaybackEnabled}
          />
          <Item
            icon={Cloud}
            label="Live CC Provider"
            pickerValue={normalizedRealtimeCaptionProvider}
            pickerOptions={realtimeCaptionProviderOptions}
            onPickerChange={setRealtimeCaptionProvider}
          />
          <View className="p-4 rounded-xl" style={styles.rowShell}>
            <View className="flex-row items-start justify-between gap-3">
              <View className="flex-1">
                <View className="flex-row items-center">
                  <Cloud size={20} color={colorTokens.text.muted} />
                  <Text className="text-text-primary ml-3 font-semibold">
                    Playback Cache
                  </Text>
                </View>
                <Text className="text-text-muted text-xs leading-5 mt-2">
                  Remote podcast audio cached by Android Media3 playback.
                  Downloaded episodes use separate offline storage.
                </Text>
              </View>
              <Text className="text-text-secondary text-xs font-bold text-right mt-1">
                {playbackCacheBusy
                  ? "Checking..."
                  : getPlaybackCacheSummary(playbackCacheInfo)}
              </Text>
            </View>

            <View className="mt-4" style={styles.cacheProgressTrack}>
              <View
                style={[
                  styles.cacheProgressFill,
                  { width: `${playbackCacheUsagePercent}%` },
                ]}
              />
            </View>

            <View className="flex-row gap-2 mt-4">
              <TouchableOpacity
                onPress={() => {
                  void refreshPlaybackCacheInfo();
                }}
                disabled={playbackCacheBusy}
                className="flex-1 rounded-xl border border-border-subtle bg-surface-canvas px-3 py-3"
                style={[
                  nativeWindFallbacks.borderSubtle,
                  playbackCacheBusy ? styles.disabledControl : null,
                ]}
              >
                <View className="flex-row items-center justify-center">
                  {playbackCacheBusy ? (
                    <ActivityIndicator
                      size="small"
                      color={colorTokens.text.primary}
                    />
                  ) : (
                    <RefreshCw size={14} color={colorTokens.text.primary} />
                  )}
                  <Text className="ml-2 text-text-primary text-xs font-bold uppercase">
                    Refresh
                  </Text>
                </View>
              </TouchableOpacity>

              <TouchableOpacity
                onPress={handleClearPlaybackCache}
                disabled={playbackCacheBusy || !playbackCacheAvailable}
                className="flex-1 rounded-xl border border-border-subtle bg-surface-canvas px-3 py-3"
                style={[
                  nativeWindFallbacks.borderSubtle,
                  playbackCacheBusy || !playbackCacheAvailable
                    ? styles.disabledControl
                    : null,
                ]}
              >
                <View className="flex-row items-center justify-center">
                  <Trash2
                    size={14}
                    color={
                      playbackCacheAvailable
                        ? colorTokens.status.error
                        : colorTokens.text.muted
                    }
                  />
                  <Text
                    className={`ml-2 text-xs font-bold uppercase ${
                      playbackCacheAvailable
                        ? "text-action-destructive-bg"
                        : "text-text-muted"
                    }`}
                  >
                    Clear
                  </Text>
                </View>
              </TouchableOpacity>
            </View>

            {playbackCacheMessage ? (
              <Text className="text-text-muted text-xs leading-5 mt-3">
                {playbackCacheMessage}
              </Text>
            ) : null}
          </View>
        </Section>

        <Text className="text-text-muted text-xs text-center font-mono mb-8">
          Lumora Lingo v1.0.0 (Mobile)
        </Text>
      </ScrollView>

      {/* Password Modal */}
      <Modal
        animationType="slide"
        transparent={true}
        visible={passwordModalVisible}
        onRequestClose={() => setPasswordModalVisible(false)}
      >
        <View
          className="flex-1 justify-center items-center p-4"
          style={styles.modalScrim}
        >
          <View
            className="bg-surface-card w-full max-w-sm rounded-2xl p-6"
            style={styles.strongSurface}
          >
            <View className="flex-row justify-between items-center mb-6">
              <Text className="text-xl font-bold text-text-primary">
                Change Password
              </Text>
              <TouchableOpacity onPress={() => setPasswordModalVisible(false)}>
                <X size={24} color={colorTokens.text.muted} />
              </TouchableOpacity>
            </View>

            <View className="space-y-4 mb-6">
              <View>
                <Text className="text-text-muted text-xs uppercase mb-2 font-bold">
                  Current Password
                </Text>
                <TextInput
                  secureTextEntry
                  value={oldPassword}
                  onChangeText={setOldPassword}
                  className="rounded-xl p-4 text-text-primary"
                  style={styles.textInputShell}
                  placeholderTextColor={colorTokens.text.muted}
                />
              </View>
              <View>
                <Text className="text-text-muted text-xs uppercase mb-2 font-bold">
                  New Password
                </Text>
                <TextInput
                  secureTextEntry
                  value={newPassword}
                  onChangeText={setNewPassword}
                  className="rounded-xl p-4 text-text-primary"
                  style={styles.textInputShell}
                  placeholderTextColor={colorTokens.text.muted}
                />
              </View>
            </View>

            <TouchableOpacity
              onPress={handleChangePassword}
              disabled={isLoading}
              className="bg-action-primary-bg py-4 rounded-xl items-center"
            >
              <Text className="text-action-primary-fg font-bold">
                {isLoading ? "Updating..." : "Update Password"}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}
