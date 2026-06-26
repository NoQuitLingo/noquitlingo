import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  Switch,
  Alert,
  Modal,
  TextInput,
  StyleSheet,
  ActivityIndicator,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as DocumentPicker from "expo-document-picker";
import {
  dictionaryApi,
  userSettingsApi,
  type DictionarySourceSummary,
  type WordbookSummary,
} from "@lumoralingo/api";
import { useAuthStore, useSettingsStore } from "@lumoralingo/store";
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
} from "lucide-react-native";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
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
  activeAccountAccent: {
    backgroundColor: colorTokens.text.primary,
    borderRadius: 999,
    bottom: 12,
    left: 0,
    position: "absolute",
    top: 12,
    width: 3,
  },
});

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
    activeWordbookWords,
    backendOverrideEnabled,
    backendBaseUrl,
    realtimeCaptionProvider,
    enabledDictionarySourceIds,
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
    setEnabledDictionarySourceIds,
  } = useSettingsStore();
  const router = useRouter();

  const [passwordModalVisible, setPasswordModalVisible] = useState(false);
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [wordbooks, setWordbooks] = useState<WordbookSummary[]>([]);
  const [wordbookBusy, setWordbookBusy] = useState(false);
  const [wordbookMessage, setWordbookMessage] = useState("");
  const [accounts, setAccounts] = useState<AccountProfile[]>([]);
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
  const [dictionaryBusy, setDictionaryBusy] = useState(false);
  const [dictionaryMessage, setDictionaryMessage] = useState("");

  const activeWordbooks = wordbooks.filter((book) => book.is_active);
  const activeAccount =
    accounts.find((account) => account.id === activeAccountId) || null;
  const playbackCacheAvailable = playbackCacheInfo?.available === true;
  const playbackCacheUsagePercent =
    getPlaybackCacheUsagePercent(playbackCacheInfo);
  const readyDictionarySources = dictionarySources.filter(
    (source) =>
      source.status === "ready" && source.capabilities.includes("entry"),
  );
  const effectiveDictionarySourceIds =
    enabledDictionarySourceIds.length > 0
      ? enabledDictionarySourceIds
      : readyDictionarySources.map((source) => source.source_id);

  const refreshAccounts = async () => {
    const registry = await readMobileAccountRegistry();
    setAccounts(registry.accounts);
    setActiveAccountId(registry.activeAccountId);
  };

  const refreshWordbooks = async () => {
    const response = await userSettingsApi.getWordbooks();
    setWordbooks(Array.isArray(response?.items) ? response.items : []);
  };

  const refreshDictionarySources = async () => {
    setDictionaryBusy(true);
    setDictionaryMessage("");
    try {
      const response = await dictionaryApi.listSources();
      const items = Array.isArray(response?.items) ? response.items : [];
      setDictionarySources(items);
      setDictionaryMessage(
        items.length > 0
          ? `Loaded ${items.length} dictionary source${items.length > 1 ? "s" : ""}.`
          : "No dictionary sources are registered.",
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to load dictionary sources.";
      setDictionaryMessage(message);
    } finally {
      setDictionaryBusy(false);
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

    void (async () => {
      try {
        await Promise.all([
          refreshWordbooks(),
          syncActiveWordbookWords(),
          refreshPlaybackCacheInfo(false),
          refreshDictionarySources(),
        ]);
        await refreshAccounts();
      } catch (error) {
        if (!cancelled) {
          console.error("Failed to load wordbooks", error);
          setWordbookMessage("Failed to load wordbooks.");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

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

  const cycleSpeed = () => {
    const speeds = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];
    const nextIndex = (speeds.indexOf(ttsRate) + 1) % speeds.length;
    setTtsRate(speeds[nextIndex]);
  };

  const cyclePodcastSpeed = () => {
    const speeds = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
    const nextIndex = (speeds.indexOf(podcastSpeed) + 1) % speeds.length;
    setPodcastSpeed(speeds[nextIndex]);
  };

  const getRealtimeCaptionProviderLabel = (provider: string) => {
    if (provider === "voxtral") return "Voxtral";
    if (provider === "fun_asr") return "Fun-ASR";
    if (provider === "xfyun_rtasr") return "Xfyun RTASR";
    return "Backend default";
  };

  const cycleRealtimeCaptionProvider = () => {
    const providers = ["", "voxtral", "fun_asr", "xfyun_rtasr"];
    const currentIndex = providers.indexOf(realtimeCaptionProvider || "");
    const nextIndex = (Math.max(0, currentIndex) + 1) % providers.length;
    setRealtimeCaptionProvider(providers[nextIndex] || "");
  };

  const cyclePodcastKeymapMode = () => {
    setPodcastKeymapMode(podcastKeymapMode === "vim" ? "standard" : "vim");
  };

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
    const currentActiveIds = activeWordbooks.map((book) => book.id);
    const nextActiveIds = currentActiveIds.includes(bookId)
      ? currentActiveIds.filter((id) => id !== bookId)
      : [...currentActiveIds, bookId];

    setWordbookBusy(true);
    setWordbookMessage("");
    try {
      await userSettingsApi.setActiveWordbooks(nextActiveIds);
      await Promise.all([refreshWordbooks(), syncActiveWordbookWords()]);
      setWordbookMessage("Active wordbooks updated.");
    } catch (error) {
      console.error("Failed to update wordbooks", error);
      setWordbookMessage(
        error instanceof Error ? error.message : "Failed to update wordbooks.",
      );
    } finally {
      setWordbookBusy(false);
    }
  };

  const handleToggleDictionarySource = (sourceId: string) => {
    const current =
      enabledDictionarySourceIds.length > 0
        ? enabledDictionarySourceIds
        : readyDictionarySources.map((source) => source.source_id);
    const next = current.includes(sourceId)
      ? current.filter((item) => item !== sourceId)
      : [...current, sourceId];
    setEnabledDictionarySourceIds(next);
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

  const Section = ({ title, children }: any) => (
    <View className="mb-8">
      <Text className="text-text-primary text-lg font-serif font-bold mb-4">
        {title}
      </Text>
      <View style={styles.sectionShell}>{children}</View>
    </View>
  );

  const Item = ({
    icon: Icon,
    label,
    value,
    onPress,
    isLast,
    isSwitch,
    switchValue,
    onSwitch,
  }: any) => (
    <TouchableOpacity
      onPress={onPress}
      disabled={isSwitch}
      className="flex-row items-center justify-between py-4"
      style={styles.rowShell}
    >
      <View className="flex-row items-center">
        <Icon size={20} color={colorTokens.text.muted} />
        <Text className="text-text-primary ml-3 font-medium">{label}</Text>
      </View>
      <View className="flex-row items-center">
        {isSwitch ? (
          <Switch
            trackColor={{
              false: colorTokens.text.secondary,
              true: colorTokens.text.primary,
            }}
            thumbColor={
              switchValue
                ? colorTokens.surface.raised
                : colorTokens.surface.canvas
            }
            onValueChange={onSwitch}
            value={switchValue}
          />
        ) : (
          <>
            {value && (
              <Text className="text-text-secondary text-sm mr-2">{value}</Text>
            )}
            <ChevronRight size={16} color={colorTokens.text.muted} />
          </>
        )}
      </View>
    </TouchableOpacity>
  );

  const formInputClass = "rounded-xl p-3 text-text-primary";

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-surface-canvas"
      style={surfaceStyles.page}
    >
      <ScrollView className="flex-1 px-6 pt-6">
        <Text className="text-text-primary text-3xl font-serif font-bold mb-8">
          Settings
        </Text>

        <Section title="Account">
          <View className="flex-row items-center py-4" style={styles.rowShell}>
            <View className="w-12 h-12 rounded-full bg-action-primary-bg/20 items-center justify-center">
              <Text className="text-action-primary-bg font-bold text-lg">
                {user?.username?.[0]?.toUpperCase() || "U"}
              </Text>
            </View>
            <View className="ml-4">
              <Text className="text-text-primary font-bold text-lg">
                {user?.username || "User"}
              </Text>
              <Text className="text-text-muted text-sm">
                {user?.email || activeAccount?.email || "No active session"}
              </Text>
              {activeAccount?.backendBaseUrl ? (
                <Text className="text-text-muted text-xs mt-1">
                  {activeAccount.backendBaseUrl}
                </Text>
              ) : null}
            </View>
          </View>
          <TouchableOpacity
            onPress={handleAddAccount}
            className="flex-row items-center justify-between py-4"
            style={styles.rowShell}
          >
            <View className="flex-row items-center">
              <Plus size={20} color={colorTokens.text.muted} />
              <Text className="text-text-primary ml-3 font-medium">
                Add Account
              </Text>
            </View>
            <ChevronRight size={16} color={colorTokens.text.muted} />
          </TouchableOpacity>

          {accounts.length > 0 ? (
            <View className="pb-2">
              {accounts.map((account) => {
                const isActive = account.id === activeAccountId;
                const isSwitching = switchingAccountId === account.id;
                const isRemoving = removingAccountId === account.id;
                return (
                  <View
                    key={account.id}
                    className={`relative flex-row items-center justify-between py-3 ${isActive ? "pl-3" : ""}`}
                    style={styles.rowShell}
                  >
                    {isActive ? (
                      <View style={styles.activeAccountAccent} />
                    ) : null}
                    <View className="flex-1 pr-3">
                      <Text className="text-text-primary font-medium">
                        {account.email}
                      </Text>
                      <Text className="text-text-muted text-xs mt-1">
                        {account.backendBaseUrl}
                      </Text>
                    </View>
                    <View className="flex-row items-center gap-2">
                      {isActive ? (
                        <View
                          className="h-8 rounded-lg border border-action-primary-bg/30 bg-action-primary-bg/10 px-3 items-center justify-center"
                          style={nativeWindFallbacks.primarySoft}
                        >
                          <Text className="text-action-primary-bg text-xs font-semibold">
                            Active
                          </Text>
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
                          className="h-8 rounded-lg border border-border-default px-3 items-center justify-center"
                          style={nativeWindFallbacks.borderDefault}
                        >
                          <View className="flex-row items-center">
                            <ArrowLeftRight
                              size={12}
                              color={colorTokens.text.primary}
                            />
                            <Text className="text-text-primary text-xs font-semibold ml-1.5">
                              {isSwitching ? "Switching" : "Switch"}
                            </Text>
                          </View>
                        </TouchableOpacity>
                      )}
                      <TouchableOpacity
                        onPress={() => handleRemoveAccount(account)}
                        disabled={
                          Boolean(switchingAccountId) ||
                          Boolean(removingAccountId)
                        }
                        className="h-8 rounded-lg border border-border-default px-3 items-center justify-center"
                        style={nativeWindFallbacks.borderDefault}
                      >
                        <View className="flex-row items-center">
                          <Trash2 size={12} color={colorTokens.status.error} />
                          <Text className="text-action-destructive-bg text-xs font-semibold ml-1.5">
                            {isRemoving ? "Deleting" : "Delete"}
                          </Text>
                        </View>
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              })}
            </View>
          ) : null}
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
            value={`${ttsRate}x`}
            onPress={cycleSpeed}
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
            value={podcastKeymapMode === "vim" ? "Vim" : "Standard"}
            onPress={cyclePodcastKeymapMode}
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

            <Text className="text-text-muted text-xs leading-5">
              Import a txt/csv word list. The file name becomes the wordbook
              name, and active books highlight matching words in mobile reading
              and intensive player.
            </Text>

            {activeWordbooks.length > 0 ? (
              <View
                className="rounded-xl border border-border-subtle bg-surface-canvas px-3 py-2"
                style={nativeWindFallbacks.borderSubtle}
              >
                <Text className="text-text-secondary text-xs leading-5">
                  {activeWordbooks.length} active wordbook
                  {activeWordbooks.length > 1 ? "s" : ""}: {"\n"}
                  {activeWordbooks.map((book) => book.name).join(", ")}
                </Text>
              </View>
            ) : null}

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
                          {book.is_active ? " • active in highlights" : ""}
                        </Text>
                      </View>
                      <View className="flex-row items-center gap-2">
                        <TouchableOpacity
                          onPress={() => {
                            void handleToggleWordbook(book.id);
                          }}
                          disabled={wordbookBusy}
                          className={`rounded-lg border px-2.5 py-1.5 ${
                            book.is_active
                              ? "border-action-primary-bg/30 bg-action-primary-bg/10"
                              : "border-border-subtle bg-surface-card"
                          }`}
                          style={
                            book.is_active
                              ? nativeWindFallbacks.primarySoft
                              : nativeWindFallbacks.borderSubtle
                          }
                        >
                          <Text
                            className={`text-[10px] font-bold uppercase ${
                              book.is_active
                                ? "text-action-primary-bg"
                                : "text-text-secondary"
                            }`}
                          >
                            {book.is_active ? "Enabled" : "Enable"}
                          </Text>
                        </TouchableOpacity>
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

            <Text className="text-text-muted text-xs">
              Active highlighted words: {activeWordbookWords.length}
            </Text>

            {wordbookMessage ? (
              <Text className="text-action-primary-bg text-xs leading-5">
                {wordbookMessage}
              </Text>
            ) : null}
          </View>
        </Section>

        <Section title="Dictionaries">
          <View className="p-4 gap-3">
            <View className="flex-row gap-2">
              <View
                className="flex-1 rounded-xl border border-border-subtle bg-surface-canvas px-3 py-3"
                style={nativeWindFallbacks.borderSubtle}
              >
                <Text className="text-text-muted text-xs uppercase">
                  Active Sources
                </Text>
                <Text className="text-text-primary text-lg font-bold mt-1">
                  {effectiveDictionarySourceIds.length}
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => {
                  void refreshDictionarySources();
                }}
                disabled={dictionaryBusy}
                className="rounded-xl border border-border-subtle bg-surface-canvas px-3 py-3 items-center justify-center"
                style={nativeWindFallbacks.borderSubtle}
              >
                {dictionaryBusy ? (
                  <ActivityIndicator
                    size="small"
                    color={colorTokens.text.muted}
                  />
                ) : (
                  <RefreshCw size={14} color={colorTokens.text.muted} />
                )}
              </TouchableOpacity>
            </View>

            <Text className="text-text-muted text-xs leading-5">
              Choose which registered runtime dictionary sources are queried.
              Empty custom selection means every ready structured source is
              active. Custom dictionary builds are managed from Desktop local
              mode or a self-hosted dictionary service; mobile uses registered
              runtime sources only.
            </Text>

            <View
              className="rounded-xl border border-border-subtle bg-surface-canvas overflow-hidden"
              style={nativeWindFallbacks.borderSubtle}
            >
              {dictionarySources.length === 0 ? (
                <View className="px-3 py-3">
                  <Text className="text-text-muted text-sm">
                    No runtime dictionary artifacts are registered.
                  </Text>
                </View>
              ) : (
                dictionarySources.map((source, index) => {
                  const queryable =
                    source.status === "ready" &&
                    source.capabilities.includes("entry");
                  const enabled =
                    queryable &&
                    effectiveDictionarySourceIds.includes(source.source_id);
                  return (
                    <View
                      key={source.source_id}
                      className={`px-3 py-3 ${index < dictionarySources.length - 1 ? "border-b border-border-subtle" : ""}`}
                      style={
                        index < dictionarySources.length - 1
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
                                enabled
                                  ? colorTokens.text.primary
                                  : colorTokens.text.muted
                              }
                            />
                            <Text className="ml-2 text-text-primary font-medium">
                              {source.display_name}
                            </Text>
                          </View>
                          <Text className="text-text-muted text-xs mt-1">
                            {source.source_id} | {source.kind} | {source.status}
                            {typeof source.entry_count === "number"
                              ? ` | ${source.entry_count.toLocaleString()} entries`
                              : ""}
                          </Text>
                        </View>
                        <TouchableOpacity
                          onPress={() =>
                            handleToggleDictionarySource(source.source_id)
                          }
                          disabled={!queryable}
                          className={`rounded-lg border px-2.5 py-1.5 ${
                            enabled
                              ? "border-action-primary-bg/30 bg-action-primary-bg/10"
                              : "border-border-subtle bg-surface-card"
                          }`}
                          style={
                            enabled
                              ? nativeWindFallbacks.primarySoft
                              : nativeWindFallbacks.borderSubtle
                          }
                        >
                          <Text
                            className={`text-[10px] font-bold uppercase ${
                              enabled
                                ? "text-action-primary-bg"
                                : "text-text-secondary"
                            }`}
                          >
                            {enabled ? "Enabled" : "Enable"}
                          </Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  );
                })
              )}
            </View>

            {dictionaryMessage ? (
              <Text className="text-action-primary-bg text-xs leading-5">
                {dictionaryMessage}
              </Text>
            ) : null}
          </View>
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
            value={`${podcastSpeed}x`}
            onPress={cyclePodcastSpeed}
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
            value={getRealtimeCaptionProviderLabel(realtimeCaptionProvider)}
            onPress={cycleRealtimeCaptionProvider}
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

        <TouchableOpacity
          onPress={handleLogout}
          className="bg-surface-card p-4 rounded-2xl flex-row items-center justify-center mb-10"
          style={styles.strongSurface}
        >
          <LogOut size={20} color={colorTokens.status.error} />
          <Text className="text-action-destructive-bg font-bold ml-2">
            Log Out
          </Text>
        </TouchableOpacity>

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
