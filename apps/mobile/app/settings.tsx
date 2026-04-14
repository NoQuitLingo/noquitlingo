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
  podcastApi,
  userSettingsApi,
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
  Moon,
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

const styles = StyleSheet.create({
  sectionShell: {
    backgroundColor: "rgba(249, 250, 251, 0.96)",
    borderRadius: 24,
    padding: 6,
    borderWidth: 1,
    borderColor: "#e8ebf0",
    shadowColor: "#1b1f24",
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 3,
  },
  rowShell: {
    backgroundColor: "rgba(244, 245, 247, 0.6)",
    borderRadius: 12,
    marginBottom: 6,
    borderWidth: 1,
    borderColor: "#eef1f5",
  },
  textInputShell: {
    backgroundColor: "rgba(244, 245, 247, 0.8)",
    borderWidth: 1,
    borderColor: "#eef1f5",
  },
  strongSurface: {
    backgroundColor: "rgba(249, 250, 251, 0.96)",
    borderWidth: 1,
    borderColor: "#e8ebf0",
    shadowColor: "#1b1f24",
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 3,
  },
});

export default function SettingsScreen() {
  const { logout, user, changePassword, isLoading, refreshUser } =
    useAuthStore();
  const {
    theme,
    ttsRate,
    podcastSpeed,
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
    transcriptionRemoteEnabled,
    transcriptionRemoteProvider,
    transcriptionRemoteUrl,
    transcriptionRemoteApiKey,
    transcriptionRemoteAliyunApiKey,
    transcriptionRemoteModel,
    setTheme,
    setTtsRate,
    setPodcastSpeed,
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
    setTranscriptionRemoteEnabled,
    setTranscriptionRemoteProvider,
    setTranscriptionRemoteUrl,
    setTranscriptionRemoteApiKey,
    setTranscriptionRemoteAliyunApiKey,
    setTranscriptionRemoteModel,
  } = useSettingsStore();
  const router = useRouter();

  const [passwordModalVisible, setPasswordModalVisible] = useState(false);
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [probeLoading, setProbeLoading] = useState(false);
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

  const activeWordbooks = wordbooks.filter((book) => book.is_active);
  const activeAccount =
    accounts.find((account) => account.id === activeAccountId) || null;

  const refreshAccounts = async () => {
    const registry = await readMobileAccountRegistry();
    setAccounts(registry.accounts);
    setActiveAccountId(registry.activeAccountId);
  };

  const refreshWordbooks = async () => {
    const response = await userSettingsApi.getWordbooks();
    setWordbooks(Array.isArray(response?.items) ? response.items : []);
  };

  const syncActiveWordbookWords = async () => {
    const response = await userSettingsApi.getActiveWordbookWords();
    setActiveWordbookWords(
      Array.isArray(response?.words) ? response.words : [],
    );
  };

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        await Promise.all([refreshWordbooks(), syncActiveWordbookWords()]);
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
    router.push("/auth/login?mode=add-account");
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

  const toggleTheme = () => {
    setTheme(theme === "dark" ? "light" : "dark");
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

  const cyclePodcastKeymapMode = () => {
    setPodcastKeymapMode(podcastKeymapMode === "vim" ? "standard" : "vim");
  };

  const handleProbeTranscription = async () => {
    const provider = transcriptionRemoteProvider || "aliyun_official";
    const remoteUrl = transcriptionRemoteUrl?.trim();
    const apiKey = transcriptionRemoteApiKey?.trim();
    const aliyunApiKey = transcriptionRemoteAliyunApiKey?.trim();
    const remoteModel = transcriptionRemoteModel?.trim();

    if (provider === "custom" && !remoteUrl) {
      Alert.alert(
        "Missing URL",
        "Please enter remote transcription server URL.",
      );
      return;
    }

    if (provider === "aliyun_official" && !aliyunApiKey) {
      Alert.alert("Missing API Key", "Please enter Aliyun API Key.");
      return;
    }

    try {
      setProbeLoading(true);
      const result = await podcastApi.probeTranscriptionService(
        provider === "custom" ? (remoteUrl ?? null) : null,
        provider === "aliyun_official"
          ? (aliyunApiKey ?? null)
          : provider === "custom"
            ? (apiKey ?? null)
            : null,
        provider,
        provider === "aliyun_official" ? (remoteModel ?? null) : null,
      );
      Alert.alert(result.ok ? "Probe Success" : "Probe Failed", result.message);
    } catch (e: any) {
      Alert.alert(
        "Probe Failed",
        e?.message || "Cannot connect to remote server.",
      );
    } finally {
      setProbeLoading(false);
    }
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
      <Text className="text-text-muted text-xs font-bold uppercase tracking-wider mb-2 ml-4">
        {title}
      </Text>
      <View className="bg-bg-surface" style={styles.sectionShell}>
        {children}
      </View>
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
      className="flex-row items-center justify-between p-4 rounded-xl"
      style={styles.rowShell}
    >
      <View className="flex-row items-center">
        <Icon size={20} color="#6b7280" />
        <Text className="text-text-primary ml-3 font-medium">{label}</Text>
      </View>
      <View className="flex-row items-center">
        {isSwitch ? (
          <Switch
            trackColor={{ false: "#333", true: "#1b1f24" }}
            thumbColor={switchValue ? "#ffffff" : "#f4f3f4"}
            onValueChange={onSwitch}
            value={switchValue}
          />
        ) : (
          <>
            {value && (
              <Text className="text-text-secondary text-sm mr-2">{value}</Text>
            )}
            <ChevronRight size={16} color="#6b7280" />
          </>
        )}
      </View>
    </TouchableOpacity>
  );

  const formInputClass = "rounded-xl p-3 text-text-primary";

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-bg-base"
    >
      <ScrollView className="flex-1 px-4 pt-4">
        <Text className="text-text-primary text-3xl font-serif font-bold mb-8">
          Settings
        </Text>

        <Section title="Account">
          <View
            className="flex-row items-center p-4 rounded-xl"
            style={styles.rowShell}
          >
            <View className="w-12 h-12 rounded-full bg-accent-primary/20 items-center justify-center">
              <Text className="text-accent-primary font-bold text-lg">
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
            className="flex-row items-center justify-between p-4 rounded-xl"
            style={styles.rowShell}
          >
            <View className="flex-row items-center">
              <Plus size={20} color="#6b7280" />
              <Text className="text-text-primary ml-3 font-medium">
                Add Account
              </Text>
            </View>
            <ChevronRight size={16} color="#6b7280" />
          </TouchableOpacity>

          {accounts.length > 0 ? (
            <View className="px-2 pb-2">
              {accounts.map((account) => {
                const isActive = account.id === activeAccountId;
                const isSwitching = switchingAccountId === account.id;
                const isRemoving = removingAccountId === account.id;
                return (
                  <View
                    key={account.id}
                    className="flex-row items-center justify-between rounded-xl px-3 py-3 mb-2"
                    style={styles.rowShell}
                  >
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
                        <View className="rounded-full border border-accent-primary/30 bg-accent-primary/10 px-2.5 py-1">
                          <Text className="text-accent-primary text-[10px] font-bold uppercase">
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
                          className="rounded-full border border-border-default bg-bg-base px-2.5 py-1"
                        >
                          <View className="flex-row items-center">
                            <ArrowLeftRight size={12} color="#1b1f24" />
                            <Text className="text-text-primary text-[10px] font-bold uppercase ml-1">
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
                        className="rounded-full border border-border-default bg-bg-base px-2.5 py-1"
                      >
                        <View className="flex-row items-center">
                          <Trash2 size={12} color="#FF0055" />
                          <Text className="text-accent-danger text-[10px] font-bold uppercase ml-1">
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
          <Item
            icon={Moon}
            label="Appearance"
            value={theme === "dark" ? "Dark" : "Light"}
            onPress={toggleTheme}
            isLast
          />
        </Section>

        <Section title="Learning & Intensive Player">
          <Item
            icon={Gauge}
            label="Reading Calibration"
            value="5-step check"
            onPress={() => router.push("/lab/calibration")}
          />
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
                className="flex-1 rounded-xl border border-accent-primary/30 bg-accent-primary/10 px-3 py-3"
              >
                <View className="flex-row items-center justify-center">
                  {wordbookBusy ? (
                    <ActivityIndicator size="small" color="#1b1f24" />
                  ) : (
                    <Upload size={14} color="#1b1f24" />
                  )}
                  <Text className="ml-2 text-accent-primary text-xs font-bold uppercase">
                    {wordbookBusy ? "Working..." : "Import File"}
                  </Text>
                </View>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => {
                  void handleRefreshWordbooks();
                }}
                disabled={wordbookBusy}
                className="rounded-xl border border-border-subtle bg-bg-base px-3 py-3"
              >
                <RefreshCw size={14} color="#6b7280" />
              </TouchableOpacity>
            </View>

            <Text className="text-text-muted text-xs leading-5">
              Import a txt/csv word list. The file name becomes the wordbook
              name, and active books highlight matching words in mobile reading
              and intensive player.
            </Text>

            {activeWordbooks.length > 0 ? (
              <View className="rounded-xl border border-border-subtle bg-bg-base px-3 py-2">
                <Text className="text-text-secondary text-xs leading-5">
                  {activeWordbooks.length} active wordbook
                  {activeWordbooks.length > 1 ? "s" : ""}: {"\n"}
                  {activeWordbooks.map((book) => book.name).join(", ")}
                </Text>
              </View>
            ) : null}

            <View className="rounded-xl border border-border-subtle bg-bg-base overflow-hidden">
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
                  >
                    <View className="flex-row items-start justify-between gap-3">
                      <View className="flex-1">
                        <View className="flex-row items-center">
                          <BookOpen
                            size={14}
                            color={book.is_active ? "#1b1f24" : "#6b7280"}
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
                              ? "border-accent-primary/30 bg-accent-primary/10"
                              : "border-border-subtle bg-bg-surface"
                          }`}
                        >
                          <Text
                            className={`text-[10px] font-bold uppercase ${
                              book.is_active
                                ? "text-accent-primary"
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
                          className="rounded-lg border border-border-subtle bg-bg-surface px-2.5 py-1.5"
                        >
                          <Trash2 size={12} color="#6b7280" />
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
              <Text className="text-accent-primary text-xs leading-5">
                {wordbookMessage}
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
                  placeholderTextColor="#6b7280"
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Text className="text-text-muted text-xs mt-2">
                  Use ingress origin only. Do not include /api.
                </Text>
              </View>
            </View>
          )}
        </Section>

        <Section title="Podcast & Transcription">
          <Item
            icon={Gauge}
            label="Default Podcast Speed"
            value={`${podcastSpeed}x`}
            onPress={cyclePodcastSpeed}
          />
          <Item
            icon={Cloud}
            label="Remote Transcription"
            isSwitch
            switchValue={transcriptionRemoteEnabled}
            onSwitch={setTranscriptionRemoteEnabled}
            isLast={!transcriptionRemoteEnabled}
          />
          {transcriptionRemoteEnabled && (
            <View className="p-4 gap-3">
              <View>
                <Text className="text-text-muted text-xs uppercase mb-2 font-bold">
                  Provider
                </Text>
                <View className="flex-row gap-2">
                  <TouchableOpacity
                    onPress={() => setTranscriptionRemoteProvider("custom")}
                    className={`px-3 py-2 rounded-lg border ${
                      transcriptionRemoteProvider === "custom"
                        ? "bg-accent-primary/20 border-accent-primary/40"
                        : "bg-bg-base border-border-subtle"
                    }`}
                  >
                    <Text
                      className={
                        transcriptionRemoteProvider === "custom"
                          ? "text-accent-primary font-bold text-xs"
                          : "text-text-secondary text-xs"
                      }
                    >
                      Custom Server
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() =>
                      setTranscriptionRemoteProvider("aliyun_official")
                    }
                    className={`px-3 py-2 rounded-lg border ${
                      transcriptionRemoteProvider === "aliyun_official"
                        ? "bg-accent-primary/20 border-accent-primary/40"
                        : "bg-bg-base border-border-subtle"
                    }`}
                  >
                    <Text
                      className={
                        transcriptionRemoteProvider === "aliyun_official"
                          ? "text-accent-primary font-bold text-xs"
                          : "text-text-secondary text-xs"
                      }
                    >
                      Aliyun Official
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() =>
                      setTranscriptionRemoteProvider("faster_whisper")
                    }
                    className={`px-3 py-2 rounded-lg border ${
                      transcriptionRemoteProvider === "faster_whisper"
                        ? "bg-accent-primary/20 border-accent-primary/40"
                        : "bg-bg-base border-border-subtle"
                    }`}
                  >
                    <Text
                      className={
                        transcriptionRemoteProvider === "faster_whisper"
                          ? "text-accent-primary font-bold text-xs"
                          : "text-text-secondary text-xs"
                      }
                    >
                      Faster Whisper
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              {transcriptionRemoteProvider === "custom" && (
                <View>
                  <Text className="text-text-muted text-xs uppercase mb-2 font-bold">
                    Server URL
                  </Text>
                  <TextInput
                    value={transcriptionRemoteUrl}
                    onChangeText={setTranscriptionRemoteUrl}
                    className={formInputClass}
                    style={styles.textInputShell}
                    placeholder="http://server:port/transcribe"
                    placeholderTextColor="#6b7280"
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                </View>
              )}
              <View>
                {transcriptionRemoteProvider !== "faster_whisper" && (
                  <>
                    <Text className="text-text-muted text-xs uppercase mb-2 font-bold">
                      {transcriptionRemoteProvider === "aliyun_official"
                        ? "API Key"
                        : "API Key (Optional)"}
                    </Text>
                    <TextInput
                      value={
                        transcriptionRemoteProvider === "aliyun_official"
                          ? transcriptionRemoteAliyunApiKey || ""
                          : transcriptionRemoteApiKey || ""
                      }
                      onChangeText={
                        transcriptionRemoteProvider === "aliyun_official"
                          ? setTranscriptionRemoteAliyunApiKey
                          : setTranscriptionRemoteApiKey
                      }
                      className={formInputClass}
                      style={styles.textInputShell}
                      placeholder="sk-..."
                      placeholderTextColor="#6b7280"
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                  </>
                )}
              </View>
              {transcriptionRemoteProvider === "aliyun_official" && (
                <View>
                  <Text className="text-text-muted text-xs uppercase mb-2 font-bold">
                    ASR Model
                  </Text>
                  <TextInput
                    value={transcriptionRemoteModel || "fun-asr"}
                    onChangeText={setTranscriptionRemoteModel}
                    className={formInputClass}
                    style={styles.textInputShell}
                    placeholder="fun-asr"
                    placeholderTextColor="#6b7280"
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                </View>
              )}
              <TouchableOpacity
                onPress={handleProbeTranscription}
                disabled={probeLoading}
                className="mt-2 bg-accent-primary/20 border border-accent-primary/40 rounded-xl py-3 items-center"
              >
                <Text className="text-accent-primary font-bold">
                  {probeLoading ? "Checking..." : "Check Connection"}
                </Text>
              </TouchableOpacity>
            </View>
          )}
        </Section>

        <TouchableOpacity
          onPress={handleLogout}
          className="bg-bg-surface p-4 rounded-2xl flex-row items-center justify-center mb-10"
          style={styles.strongSurface}
        >
          <LogOut size={20} color="#FF0055" />
          <Text className="text-accent-danger font-bold ml-2">Log Out</Text>
        </TouchableOpacity>

        <Text className="text-text-muted text-xs text-center font-mono mb-8">
          LumoraLingo v1.0.0 (Mobile)
        </Text>
      </ScrollView>

      {/* Password Modal */}
      <Modal
        animationType="slide"
        transparent={true}
        visible={passwordModalVisible}
        onRequestClose={() => setPasswordModalVisible(false)}
      >
        <View className="flex-1 justify-center items-center bg-black/80 p-4">
          <View
            className="bg-bg-surface w-full max-w-sm rounded-2xl p-6"
            style={styles.strongSurface}
          >
            <View className="flex-row justify-between items-center mb-6">
              <Text className="text-xl font-bold text-text-primary">
                Change Password
              </Text>
              <TouchableOpacity onPress={() => setPasswordModalVisible(false)}>
                <X size={24} color="#6b7280" />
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
                  placeholderTextColor="#6b7280"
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
                  placeholderTextColor="#6b7280"
                />
              </View>
            </View>

            <TouchableOpacity
              onPress={handleChangePassword}
              disabled={isLoading}
              className="bg-accent-primary py-4 rounded-xl items-center"
            >
              <Text className="text-bg-base font-bold">
                {isLoading ? "Updating..." : "Update Password"}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}
