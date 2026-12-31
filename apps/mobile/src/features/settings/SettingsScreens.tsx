import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  InteractionManager,
} from "react-native";

import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MobileTabScreen } from "../../navigation/MobileTabScreen";
import { useTabContentBottomInset } from "../../lib/mobileWindowInsets";
import { FocusedScreenContent } from "../../navigation/FocusedScreenContent";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { clearInitialURL } from "expo-linking";
import { File } from "expo-file-system";
import { getInfoAsync } from "expo-file-system/legacy";
import { ProtectedAvatarImage } from "../../components/ProtectedAvatarImage";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { nativeMultipartFetch } from "../../lib/nativeMultipartFetch";
import {
  authFetch,
  authService,
  MAX_AVATAR_FILE_BYTES,
  userSettingsApi,
  type DictionarySourceSummary,
  type WordbookImportResponse,
  type WordbookSummary,
} from "@noquitlingo/api";
import { useAuthStore, useSettingsStore } from "@noquitlingo/store";
import {
  SUPPORTED_UI_LOCALES,
  UI_LOCALE_NAME_MESSAGE_KEYS,
  message as describeMessage,
  type MessageDescriptor,
  type MessageKey,
  type UiLocalePreference,
  type SupportedUiLocale,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { notificationService } from "../../services/NotificationService";
import { NanoPreparationRow } from "./NanoPreparationRow";
import { PodcastClipShakeCalibrationSheet } from "./PodcastClipShakeCalibrationSheet";
import { PodcastPlaybackCacheSummary } from "./PodcastPlaybackCacheSummary";
import { useAiFeaturePermission } from "../ai-consent/useAiPermissions";
import { useMobileAssistantToolSelection } from "../voice/mobileAssistantToolSelection";
import {
  useAssistantSettingsDockClearance,
  useMobileAssistantEnabled,
  useMobileAssistantTextChat,
} from "../voice/mobileLiveAssistantEntry";
import {
  Bell,
  FlaskConical,
  ShieldCheck,
  Volume2,
  Clock,
  Gauge,
  Vibrate,
  SlidersHorizontal,
  Cloud,
  Upload,
  BookOpen,
  Trash2,
  RefreshCw,
  User,
  Key,
  Plus,
  LogIn,
  LogOut,
  ListChecks,
  Database,
  Camera,
  Palette,
  Languages,
  AudioLines,
  Mic,
  WholeWord,
  Highlighter,
  Zap,
  Link2,
  MessagesSquare,
  Repeat2,
  Eye,
  Info,
  ChevronDown,
  ChevronUp,
} from "lucide-react-native";
import { Redirect, useIsFocused, useRouter } from "expo-router";
import {
  memo,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  SUPPORTED_EXPLANATION_LOCALES,
  LOOKUP_PRONUNCIATION_SOURCES,
  useSpeechSynthesisProviders,
  getDefaultDictionarySourceIds,
  getServerHostLabel,
  normalizeDictionaryRuntimeState,
  useCacheAdmission,
  useLocalSnapshotQuery,
  useLocalWordbooks,
  useReauthenticationEpisode,
  type AccountProfile,
  type CollocationDisplayLevel,
  type ExplanationLocale,
  type ThemePreference,
} from "@noquitlingo/shared";
import {
  allTools,
  clientTools,
  canUseLiveAssistant,
  serverTools,
  useLiveAssistantModels,
} from "@noquitlingo/shared/assistant";
import { dictionarySourcesResource } from "@noquitlingo/shared/client-cache";
import { featureReleaseStatus } from "@noquitlingo/shared/feature-release";
import { useDeviceDictionaryCatalog } from "@noquitlingo/shared/local-dictionaries/view-model";
import {
  isLocalDictionaryAvailable,
  localDictionaryPort,
} from "../../../modules/local-dictionaries";
import {
  useBetaOptInAvailable,
  useClientCapabilities,
  useClientPolicyReady,
  usePodcastAudioRelayAllowed,
} from "@noquitlingo/shared/client-policy";
import {
  NANO_VOICES,
  DEFAULT_NANO_VOICE,
  isNanoVoice,
} from "@noquitlingo/shared/speech/nano/catalog";
import {
  activateMobileAccountById,
  readMobileAccountRegistry,
  removeMobileAccountById,
} from "../../lib/platform-init";
import {
  clearPodcastPlaybackCache,
  getPodcastPlaybackCacheInfo,
  type PodcastPlaybackCacheInfo,
} from "../podcast/podcastPlaybackCache";
import { mobileRoutes } from "../../navigation/routes";
import { OFFICIAL_MOBILE_API_ORIGIN } from "../auth/signInServer";
import { holdNativeLookupProjection } from "../dictionary/nativeLookupProjection";
import {
  confirmNativeDialog,
  showNativeAlert,
} from "../../components/ui/nativeDialog";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { ReadFailureRow } from "../../components/ui/ReadFailureRow";
import { AccountServerAddress } from "./AccountServerAddress";
import { DesignSystemSettingsRow } from "./DesignSystemSettingsRow";
import { DictionarySourceSettingsSection } from "./DictionarySourceSettingsSection";
import { DeviceDictionarySettings } from "./DeviceDictionarySettings";
import { resolveDictionarySourceSelection } from "./dictionarySourceSelection";
import { getIosDictationLanguages } from "../contextualLookup/iosDictationLanguages";
import { ClientCacheSettingsPanel } from "./ClientCacheSettingsPanel";
import { UsageAnalyticsPanel } from "./UsageAnalyticsPanel";
import { DeleteOnlineAccount } from "./DeleteOnlineAccount";
import { canManageExtensions } from "./extension-pairing";
import { EmailVerificationStatus } from "./EmailVerificationCard";
import {
  ExpoSettingsCheckbox,
  ExpoSettingsPicker,
  ExpoSettingsSegmentedControl,
  type ExpoSettingsPickerOption,
  ExpoSettingsSwitch,
  SettingsActionButton,
} from "./ExpoSettingsControls";
import {
  detachActiveWordbookSnapshot,
  refreshActiveWordbookSnapshot,
} from "../../lib/activeWordbookSnapshot";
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
import { ForwardChevronIcon } from "../../components/ui/DirectionalIcons";
import { HeaderBackButton } from "../../components/ui/HeaderBackButton";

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
    marginEnd: 12,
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
    end: -4,
    width: 30,
  },
  avatarPicker: {
    position: "relative",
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
  | "beta"
  | "learning"
  | "wordbooks"
  | "dictionaries"
  | "backend"
  | "podcast";

type AvatarUploadAttempt = {
  controller: AbortController;
  isCurrent: () => boolean;
};

/** Native prompts cannot be cancelled, but their results belong to one admission. */
function useAvatarUploadAttempt() {
  const cache = getMobileClientCache();
  const admission = useCacheAdmission(cache);
  const owner = useMemo(
    () => ({
      mounted: false,
      runtimeCurrent: authService.captureRuntimeGuard(),
    }),
    [admission],
  );
  const currentAttempt = useRef<AvatarUploadAttempt | null>(null);
  const [pending, setPending] = useState<AvatarUploadAttempt | null>(null);

  useLayoutEffect(() => {
    owner.mounted = true;
    const retire = (publish = true) => {
      const attempt = currentAttempt.current;
      if (!attempt || attempt.isCurrent()) return;
      currentAttempt.current = null;
      attempt.controller.abort();
      if (publish) setPending((value) => (value === attempt ? null : value));
    };
    const onOwnershipChange = () => {
      if (owner.mounted) retire();
    };
    const unsubscribeCache = cache.subscribe(onOwnershipChange);
    const unsubscribeToken =
      authService.subscribeAccessToken(onOwnershipChange);
    return () => {
      owner.mounted = false;
      retire(false);
      unsubscribeCache();
      unsubscribeToken();
    };
  }, [cache, owner]);

  const begin = () => {
    if (
      !owner.mounted ||
      !owner.runtimeCurrent() ||
      !admission.scope ||
      cache.getAdmission() !== admission ||
      currentAttempt.current?.isCurrent()
    )
      return null;
    currentAttempt.current?.controller.abort();
    const controller = new AbortController();
    const attempt: AvatarUploadAttempt = {
      controller,
      isCurrent: () =>
        owner.mounted &&
        owner.runtimeCurrent() &&
        cache.getAdmission() === admission &&
        currentAttempt.current === attempt &&
        !controller.signal.aborted,
    };
    // The ref closes same-tick duplicate presses before React publishes busy.
    currentAttempt.current = attempt;
    setPending(attempt);
    return attempt;
  };
  const finish = (attempt: AvatarUploadAttempt) => {
    if (attempt.isCurrent()) {
      currentAttempt.current = null;
      setPending((value) => (value === attempt ? null : value));
    }
    attempt.controller.abort();
  };
  return { begin, finish, busy: pending?.isCurrent() ?? false };
}

const EMPTY_DICTIONARY_SOURCES: DictionarySourceSummary[] = [];

const ttsSpeedValues = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
const podcastSpeedPresets = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

const buildPodcastSpeedValues = (currentSpeed: number): number[] =>
  podcastSpeedPresets.includes(
    currentSpeed as (typeof podcastSpeedPresets)[number],
  )
    ? [...podcastSpeedPresets]
    : [...podcastSpeedPresets, currentSpeed].sort(
        (left, right) => left - right,
      );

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
      <Text className="self-start text-text-primary text-lg font-serif font-bold mb-4">
        {title}
      </Text>
      <View style={themedStyles.sectionShell}>{children}</View>
    </View>
  );
};

const Item = memo(function SettingsItem({
  icon: Icon,
  label,
  hint,
  subordinate = false,
  compactPicker = false,
  value,
  onPress,
  showChevron = true,
  expanded,
  isSwitch,
  switchValue,
  onSwitch,
  pickerValue,
  pickerOptions,
  pickerPlaceholder,
  onPickerChange,
  segmentedValue,
  segmentedOptions,
  onSegmentedChange,
  syncSelectionWithTheme,
  testID,
  controlTestID,
}: any) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const Chevron =
    expanded === undefined
      ? ForwardChevronIcon
      : expanded
        ? ChevronUp
        : ChevronDown;
  const hasNativeControl = Boolean(
    pickerOptions || segmentedOptions || isSwitch,
  );
  if (segmentedOptions) {
    return (
      <View className="py-4" style={themedStyles.rowShell} testID={testID}>
        <View className="flex-row items-center pe-3">
          <Icon size={20} color={colors.text.muted} />
          <Text className="text-text-primary ms-3 font-medium shrink">
            {label}
          </Text>
        </View>
        <View style={themedStyles.segmentedControlSlot}>
          <ExpoSettingsSegmentedControl
            onValueChange={onSegmentedChange}
            options={segmentedOptions}
            syncSelectionWithTheme={syncSelectionWithTheme}
            testID={controlTestID}
            value={segmentedValue}
          />
        </View>
      </View>
    );
  }

  return (
    <TouchableOpacity
      onPress={onPress}
      accessibilityRole={onPress && !hasNativeControl ? "button" : undefined}
      accessibilityLabel={onPress && !hasNativeControl ? label : undefined}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      accessibilityValue={
        expanded === undefined || !value ? undefined : { text: value }
      }
      disabled={hasNativeControl}
      accessible={
        Platform.OS === "ios" && hasNativeControl
          ? false
          : onPress
            ? true
            : undefined
      }
      className="flex-row items-center justify-between py-4"
      style={[themedStyles.rowShell, subordinate && { marginStart: 24 }]}
      testID={testID}
    >
      <View className="flex-1 flex-row items-center pe-3">
        <Icon size={20} color={colors.text.muted} />
        <View className="flex-1 ms-3 items-start">
          <Text className="text-text-primary font-medium">{label}</Text>
          {hint ? (
            <Text className="text-text-muted text-xs leading-5 mt-1">
              {hint}
            </Text>
          ) : null}
        </View>
      </View>
      <View
        style={[
          themedStyles.controlSlot,
          pickerOptions
            ? [
                themedStyles.pickerControlSlot,
                compactPicker && Platform.OS === "ios" && { width: 120 },
              ]
            : themedStyles.valueControlSlot,
        ]}
      >
        {isSwitch ? (
          <ExpoSettingsSwitch
            label={label}
            onValueChange={onSwitch}
            testID={controlTestID}
            value={Boolean(switchValue)}
          />
        ) : pickerOptions ? (
          <ExpoSettingsPicker
            accessibilityLabel={label}
            onValueChange={onPickerChange}
            options={pickerOptions}
            placeholder={pickerPlaceholder}
            testID={controlTestID}
            value={pickerValue}
          />
        ) : (
          <>
            {value && (
              <Text
                className="text-text-secondary text-sm me-2"
                numberOfLines={1}
              >
                {value}
              </Text>
            )}
            {showChevron ? (
              <Chevron size={16} color={colors.text.muted} />
            ) : null}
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
  testID,
}: {
  icon: any;
  label: string;
  summary?: string;
  onPress: () => void;
  testID?: string;
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  return (
    <TouchableOpacity
      accessibilityRole="button"
      onPress={onPress}
      className="flex-row items-center justify-between py-4"
      style={themedStyles.categoryRowShell}
      testID={testID}
    >
      <View className="flex-1 flex-row items-center pe-3">
        <Icon size={20} color={colors.text.muted} />
        <View className="flex-1 ms-3 items-start">
          <Text
            className="text-text-primary font-medium"
            numberOfLines={summary ? 2 : 1}
          >
            {label}
          </Text>
          {summary ? (
            <Text className="text-text-muted text-xs mt-0.5" numberOfLines={2}>
              {summary}
            </Text>
          ) : null}
        </View>
      </View>
      <ForwardChevronIcon size={16} color={colors.text.muted} />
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
      <Text className="self-start text-text-muted text-xs font-semibold uppercase mb-1">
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
  const { formatter, t } = useI18n();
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
            <Text className="ms-2 text-text-primary font-medium">
              {book.name}
            </Text>
          </View>
          <Text className="text-text-muted text-xs mt-1">
            {t("settings:wordbooks.entries", {
              count: book.entry_count,
              formattedCount: formatter.formatNumber(book.entry_count),
            })}
          </Text>
        </View>
        <View className="flex-row items-center gap-2">
          <ExpoSettingsCheckbox
            accessibilityLabel={t("settings:wordbooks.label", {
              name: book.name,
            })}
            disabled={disabled}
            onValueChange={() => onToggle(book.id)}
            value={book.is_active}
          />
          <SettingsActionButton
            accessibilityLabel={t("settings:wordbooks.deleteNamed", {
              name: book.name,
            })}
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

function PodcastClipShakeSetting() {
  const { allowed, canUse } = useAiFeaturePermission("clip");
  return allowed ? <PermittedPodcastClipShakeSettings canUse={canUse} /> : null;
}

function PermittedPodcastClipShakeSettings({
  canUse,
}: {
  canUse: () => boolean;
}) {
  const { t } = useI18n();
  const isFocused = useIsFocused();
  const [calibrationOpen, setCalibrationOpen] = useState(false);
  const enabled = useSettingsStore((state) => state.podcastClipShakeEnabled);
  const setEnabled = useSettingsStore(
    (state) => state.setPodcastClipShakeEnabled,
  );
  const strength = useSettingsStore((state) => state.podcastClipShakeStrength);
  const setStrength = useSettingsStore(
    (state) => state.setPodcastClipShakeStrength,
  );
  return (
    <>
      <Item
        icon={Vibrate}
        label={t("settings:podcast.shakeToClip")}
        isSwitch
        switchValue={enabled}
        onSwitch={(next: boolean) => {
          if (canUse()) setEnabled(next);
        }}
      />
      <Item
        icon={SlidersHorizontal}
        label={t("settings:podcast.shakeCalibration.title")}
        onPress={() => {
          if (canUse()) setCalibrationOpen(true);
        }}
      />
      {calibrationOpen && isFocused ? (
        <PodcastClipShakeCalibrationSheet
          strength={strength}
          canUse={canUse}
          onDismiss={() => setCalibrationOpen(false)}
          onStrengthChange={(next) => {
            if (canUse()) setStrength(next);
          }}
        />
      ) : null}
    </>
  );
}

function BetaFeaturesLink() {
  const { t } = useI18n();
  const router = useRouter();
  if (!useBetaOptInAvailable()) return null;
  return (
    <Item
      icon={FlaskConical}
      label={t("settings:betaFeatures.title")}
      onPress={() => router.push("/settings/beta")}
      testID="settings-beta-features"
    />
  );
}

function ComicsBetaSetting() {
  const { t } = useI18n();
  // Comics keeps its account preference, independent of the Assistant opt-in.
  const enabled = useSettingsStore((state) => state.betaFeaturesEnabled);
  const setEnabled = useSettingsStore((state) => state.setBetaFeaturesEnabled);
  const offered = useBetaOptInAvailable();
  if (!enabled && !offered) return null;
  return (
    <Item
      icon={BookOpen}
      label={t("navigation:dashboard.collections.visualReading.title")}
      isSwitch
      switchValue={enabled}
      onSwitch={(next) => {
        if (!next || offered) setEnabled(next);
      }}
      controlTestID="settings-beta-comics"
    />
  );
}

function LiveAssistantBetaSetting({ scope }: { scope: string }) {
  const { t } = useI18n();
  const [enabled, setEnabled] = useMobileAssistantEnabled(scope);
  return (
    <>
      <Item
        icon={AudioLines}
        label={t("settings:liveAssistant.title")}
        isSwitch
        switchValue={enabled}
        onSwitch={setEnabled}
        controlTestID="settings-beta-live-assistant"
      />
      <LiveAssistantModelSetting />
      {enabled && <LiveAssistantSettings scope={scope} />}
    </>
  );
}

function LiveAssistantModelSetting() {
  const { t } = useI18n();
  const savedModel = useSettingsStore((state) => state.liveAssistantModel);
  const setModel = useSettingsStore((state) => state.setLiveAssistantModel);
  const { status, models, selectedModel, isSelectable } =
    useLiveAssistantModels(savedModel);
  if (status !== "ready") return null;
  const title = t("settings:liveAssistant.modelTitle");
  if (models.length > 0) {
    return (
      <Item
        icon={Cloud}
        label={title}
        pickerValue={selectedModel?.id ?? ""}
        pickerPlaceholder={t("settings:liveAssistant.chooseModel")}
        pickerOptions={models.map((model) => ({
          value: model.id,
          label: model.name,
        }))}
        onPickerChange={(value: unknown) => {
          if (isSelectable(value)) setModel(value);
        }}
        controlTestID="settings-live-assistant-model-picker"
      />
    );
  }

  return (
    <View className="py-3 gap-2">
      <Text className="text-text-primary font-medium">{title}</Text>
      <Text
        className="text-text-muted text-sm"
        accessibilityLiveRegion="polite"
      >
        {t("settings:liveAssistant.noModels")}
      </Text>
    </View>
  );
}

function LiveAssistantToolsSetting({ scope }: { scope: string }) {
  const { t, formatter } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const { selected, setSelected, setEnabled } =
    useMobileAssistantToolSelection(scope);
  const groups = [
    { label: t("settings:liveAssistant.appTools"), names: clientTools },
    { label: t("settings:liveAssistant.studyTools"), names: serverTools },
  ];
  return (
    <>
      <Item
        icon={ListChecks}
        label={t("settings:liveAssistant.toolTitle")}
        value={t("settings:liveAssistant.toolCount", {
          selected: formatter.formatNumber(selected.length),
          total: formatter.formatNumber(allTools.length),
        })}
        expanded={expanded}
        onPress={() => setExpanded(!expanded)}
        testID="settings-live-assistant-tools"
      />
      {expanded ? (
        <View className="gap-3 py-3">
          <Text className="text-sm text-text-secondary">
            {t("settings:liveAssistant.toolsHint")}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <SettingsActionButton
              label={t("settings:liveAssistant.selectAllTools")}
              disabled={selected.length === allTools.length}
              onPress={() => setSelected(allTools)}
            />
            <SettingsActionButton
              label={t("settings:liveAssistant.selectNoTools")}
              disabled={!selected.length}
              onPress={() => setSelected([])}
              variant="ghost"
            />
          </View>
          {groups.map(({ label, names }) => (
            <View key={label} className="gap-1">
              <Text
                accessibilityRole="header"
                className="font-semibold text-text-secondary"
              >
                {label}
              </Text>
              {names.map((name) => {
                const checked = selected.includes(name);
                const toolLabel = t(`settings:liveAssistant.tools.${name}`);
                return (
                  <Pressable
                    key={name}
                    accessibilityRole="checkbox"
                    accessibilityLabel={toolLabel}
                    accessibilityState={{ checked }}
                    onPress={() => setEnabled(name, !checked)}
                    testID={`settings-live-assistant-tool-${name}`}
                    className="min-h-12 flex-row items-center justify-between gap-2 px-2 active:bg-surface-subtle"
                  >
                    <Text className="flex-1 text-text-primary">
                      {toolLabel}
                    </Text>
                    <View
                      pointerEvents="none"
                      accessibilityElementsHidden
                      importantForAccessibility="no-hide-descendants"
                    >
                      <ExpoSettingsCheckbox
                        value={checked}
                        onValueChange={(on) => setEnabled(name, on)}
                      />
                    </View>
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>
      ) : null}
    </>
  );
}

function LiveAssistantSettings({ scope }: { scope: string }) {
  const { t } = useI18n();
  const [textChat, setTextChat] = useMobileAssistantTextChat(scope);
  const showLiveAssistantShortcut = useSettingsStore(
    (state) => state.showLiveAssistantShortcut,
  );
  const setShowLiveAssistantShortcut = useSettingsStore(
    (state) => state.setShowLiveAssistantShortcut,
  );

  return (
    <View className="ms-4" testID="settings-live-assistant-options">
      <Item
        icon={Mic}
        label={t("settings:liveAssistant.showBrowseShortcut")}
        isSwitch
        switchValue={showLiveAssistantShortcut}
        onSwitch={setShowLiveAssistantShortcut}
        controlTestID="settings-live-assistant-shortcut"
      />
      <LiveAssistantToolsSetting scope={scope} />
      <Item
        icon={MessagesSquare}
        label={t("settings:liveAssistant.textChat")}
        isSwitch
        switchValue={textChat}
        onSwitch={setTextChat}
        controlTestID="settings-live-assistant-text-chat"
      />
    </View>
  );
}

function PodcastProxyAudioSetting() {
  const { t } = useI18n();
  const allowed = usePodcastAudioRelayAllowed();
  const enabled = useSettingsStore(
    (state) => state.podcastProxyPlaybackEnabled,
  );
  const setEnabled = useSettingsStore(
    (state) => state.setPodcastProxyPlaybackEnabled,
  );
  if (!allowed) return null;

  return (
    <Item
      icon={Cloud}
      label={t("settings:podcast.proxyAudio")}
      isSwitch
      switchValue={enabled}
      onSwitch={setEnabled}
    />
  );
}

// Captions can change the dock height as speech starts. Only update the
// scroll range, not every settings row, on that timing-sensitive path.
function SettingsScroll({
  scrollRef,
  onContentSizeChange,
  tabBarInset,
  children,
}: {
  onContentSizeChange?: () => void;
  scrollRef: Ref<ScrollView>;
  tabBarInset: number;
  children: ReactNode;
}) {
  const clearance = useAssistantSettingsDockClearance();
  const paddingBottom = Math.max(tabBarInset ? tabBarInset + 16 : 0, clearance);
  return (
    <ScrollView
      ref={scrollRef}
      onContentSizeChange={onContentSizeChange}
      className="flex-1 px-6 pt-6"
      contentContainerStyle={{ paddingBottom }}
      scrollIndicatorInsets={tabBarInset ? { bottom: tabBarInset } : undefined}
    >
      {children}
    </ScrollView>
  );
}

function SettingsScreen({
  screen = "index",
  backToPrevious = false,
}: {
  screen?: SettingsRouteScreen;
  backToPrevious?: boolean;
}) {
  const { formatter, t } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const { bottom } = useSafeAreaInsets();
  const tabInset = useTabContentBottomInset(bottom);
  const tabBarInset = backToPrevious
    ? Math.max(0, bottom)
    : screen === "index"
      ? tabInset
      : 0;
  const themedStyles = useThemedStyles(styles);
  const auth = useAuthStore();
  const { logout, user, sessionScope, refreshUser } = auth;
  const betaCapabilities = useClientCapabilities(screen === "beta");
  // The runtime binds the API URL before publishing the account scope.
  // Do not show the device-wide sign-in override between account bindings.
  const activeServerAddress = sessionScope
    ? authService.getBaseUrl()
    : undefined;
  const logoutPending = useRef(false);
  const reauthenticationEpisode = useReauthenticationEpisode();
  const {
    theme,
    uiLocalePreference,
    iosDictationLocale = "explanation",
    setIosDictationLocale,
    explanationLocale,
    ttsRate,
    podcastSpeed,
    notificationsEnabled,
    reminderTime,
    autoPronounce,
    lookupPronunciationSource = "client",
    lookupPronunciationServerProvider = "default",
    lookupPronunciationClientVoice = DEFAULT_NANO_VOICE,
    setLookupPronunciationSource,
    setLookupPronunciationServerProvider,
    setLookupPronunciationClientVoice,
    markerModePrefetchExplanation,
    readingWordWiseEnabled,
    readingWordWiseIncludeUnhighlightedCollocations,
    collocationDisplayLevel,
    unclearMarkAutoReplayCount,
    unclearMarkRevealContextOnFinalReplay,
    enabledDictionarySourceIds,
    enabledDictionarySourceSelectionExplicit,
    contextualLookupMaxTurns,
    setTheme,
    setUiLocalePreference,
    setExplanationLocale,
    setTtsRate,
    setPodcastSpeed,
    setNotificationsEnabled,
    setReminderTime,
    setAutoPronounce,
    setMarkerModePrefetchExplanation,
    setReadingWordWiseEnabled,
    setReadingWordWiseIncludeUnhighlightedCollocations,
    setCollocationDisplayLevel,
    setUnclearMarkAutoReplayCount,
    setUnclearMarkRevealContextOnFinalReplay,
    setActiveWordbookWords,
    setActiveWordbookPhrases,
    setEnabledDictionarySourceIds,
    setContextualLookupMaxTurns,
  } = useSettingsStore();
  const speechProviders = useSpeechSynthesisProviders({
    cache: getMobileClientCache(),
    enabled: screen === "learning" && lookupPronunciationSource === "server",
    savedProvider: lookupPronunciationServerProvider,
  });
  const router = useRouter();
  const [iosDictationLanguages, setIosDictationLanguages] = useState<
    SupportedUiLocale[] | null
  >(null);
  useEffect(() => {
    if (Platform.OS !== "ios" || screen !== "learning") return;
    let active = true;
    setIosDictationLanguages(null);
    void getIosDictationLanguages().then(
      (languages) => {
        if (active) setIosDictationLanguages(languages);
      },
      () => {
        if (!active) return;
        setIosDictationLanguages([]);
        showNativeNotice({
          message: describeMessage("settings:dictationLanguage.loadFailed"),
          tone: "warning",
          dedupeKey: "dictation-languages-load-failed",
        });
      },
    );
    return () => {
      active = false;
    };
  }, [screen]);
  const iosDictationLocaleOptions: ExpoSettingsPickerOption<
    "explanation" | SupportedUiLocale
  >[] = [
    {
      label: t("settings:dictationLanguage.followExplanation"),
      value: "explanation",
    },
    // Preserve a saved choice while loading, or label it unavailable rather
    // than changing it or giving the native picker an untagged selection.
    ...(iosDictationLocale !== "explanation" &&
    !(iosDictationLanguages ?? []).includes(iosDictationLocale)
      ? [
          {
            label:
              iosDictationLanguages === null
                ? t(UI_LOCALE_NAME_MESSAGE_KEYS[iosDictationLocale])
                : t("settings:dictationLanguage.unavailable", {
                    language: t(
                      UI_LOCALE_NAME_MESSAGE_KEYS[iosDictationLocale],
                    ),
                  }),
            value: iosDictationLocale,
          },
        ]
      : []),
    ...(iosDictationLanguages ?? []).map((value) => ({
      label: t(UI_LOCALE_NAME_MESSAGE_KEYS[value]),
      value,
    })),
  ];
  const uiLocaleOptions: ExpoSettingsPickerOption<UiLocalePreference>[] = [
    { label: t("settings:language.options.system"), value: "system" },
    ...SUPPORTED_UI_LOCALES.map((value) => ({
      label: t(UI_LOCALE_NAME_MESSAGE_KEYS[value]),
      value,
    })),
  ];
  const explanationLocaleOptions: ExpoSettingsPickerOption<ExplanationLocale>[] =
    SUPPORTED_EXPLANATION_LOCALES.map((value) => ({
      label: t(UI_LOCALE_NAME_MESSAGE_KEYS[value]),
      value,
    }));
  const themeOptions: ExpoSettingsPickerOption<ThemePreference>[] = [
    { label: t("settings:theme.system"), value: "system" },
    { label: t("settings:theme.light"), value: "light" },
    { label: t("settings:theme.dark"), value: "dark" },
  ];
  const collocationDisplayLevelOptions: ExpoSettingsPickerOption<CollocationDisplayLevel>[] =
    [
      { label: t("settings:learning.collocation.basic"), value: "basic" },
      { label: t("settings:learning.collocation.core"), value: "core" },
      { label: t("settings:learning.collocation.full"), value: "full" },
    ];
  const contextualLookupTurnOptions: ExpoSettingsPickerOption<number>[] =
    Array.from({ length: 10 }, (_, index) => index + 1).map((value) => ({
      label: t("settings:learning.questions", { count: value }),
      value,
    }));
  const unclearReplayCountOptions: ExpoSettingsPickerOption<number>[] = [
    { label: t("settings:learning.replayOff"), value: 0 },
    ...Array.from({ length: 5 }, (_, index) => index + 1).map((value) => ({
      label: t("settings:learning.totalPlays", { count: value }),
      value,
    })),
  ];
  const ttsSpeedOptions: ExpoSettingsPickerOption<number>[] =
    ttsSpeedValues.map((value) => ({
      label: t("settings:preferences.speedValue", {
        speed: formatter.formatNumber(value, { maximumFractionDigits: 2 }),
      }),
      value,
    }));
  const podcastSpeedOptions: ExpoSettingsPickerOption<number>[] =
    buildPodcastSpeedValues(podcastSpeed).map((value) => ({
      label: t("settings:preferences.speedValue", {
        speed: formatter.formatNumber(value, { maximumFractionDigits: 2 }),
      }),
      value,
    }));
  const resolveFailure = useCallback(
    (
      failure: unknown,
      titleId: MessageKey,
      messageId: MessageKey,
      operation: string,
    ) =>
      getMobileActionFailureFeedback(
        failure,
        {
          title: t(titleId),
          message: t(messageId),
          titleDescriptor: describeMessage(titleId),
          messageDescriptor: describeMessage(messageId),
        },
        { operation },
      ),
    [t],
  );
  const showFailureAlert = useCallback(
    (
      failure: unknown,
      titleId: MessageKey,
      messageId: MessageKey,
      operation: string,
    ) => {
      const feedback = resolveFailure(failure, titleId, messageId, operation);
      return showNativeAlert({
        title: feedback.titleDescriptor,
        message: feedback.messageDescriptor,
      });
    },
    [resolveFailure],
  );

  const avatarAttempt = useAvatarUploadAttempt();
  const avatarBusy = avatarAttempt.busy;
  const {
    data: wordbookRecords,
    availability: wordbooksAvailability,
    failure: wordbooksFailure,
    isLoading: wordbooksLoading,
    refresh: refreshWordbookRecords,
    refreshStatus: wordbooksRefreshStatus,
  } = useLocalWordbooks();
  const wordbooks = wordbookRecords?.items ?? [];
  const wordbooksRefreshing = wordbooksRefreshStatus === "running";
  const wordbooksFailed =
    Boolean(wordbooksFailure) || wordbooksRefreshStatus === "failed";
  const wordbookAction = useRef(false);
  const [wordbookOperation, setWordbookOperation] = useState<
    "import" | "refresh" | "delete" | null
  >(null);
  const wordbookActionBusy = wordbookOperation !== null;
  // An operation owns its indicator even when it triggers a resource refresh.
  // Only a load without an initiating action uses the list spinner.
  const wordbooksListLoading =
    !wordbookActionBusy &&
    !wordbooksFailed &&
    wordbooks.length === 0 &&
    wordbooksLoading;
  const wordbooksEmpty =
    wordbooksAvailability === "ready" &&
    wordbooks.length === 0 &&
    !wordbooksFailed &&
    !wordbookActionBusy &&
    !wordbooksRefreshing;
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
    useState<PodcastPlaybackCacheInfo | null>(null);
  const [playbackCacheBusy, setPlaybackCacheBusy] = useState(false);
  const playbackCacheAction = useRef(false);
  const playbackCacheReadId = useRef(0);
  const dictionarySourceQuery = useLocalSnapshotQuery({
    feature: "saved-results",
    cache: getMobileClientCache(),
    resource: dictionarySourcesResource(authFetch),
  });
  const dictionarySources =
    dictionarySourceQuery.data?.items ?? EMPTY_DICTIONARY_SOURCES;
  const dictionaryRuntimeState = dictionarySourceQuery.data
    ? normalizeDictionaryRuntimeState(
        dictionarySourceQuery.data.runtime?.state,
        dictionarySources,
      )
    : dictionarySourceQuery.isLoading
      ? undefined
      : "unavailable";
  useEffect(() => {
    if (dictionarySourceQuery.error) {
      reportMobileActionFailure(dictionarySourceQuery.error, {
        operation: "settings.dictionary_sources.load",
        severity: "warning",
      });
    }
  }, [dictionarySourceQuery.error]);
  const settingsScrollViewRef = useRef<ScrollView>(null);
  const revealReplayOption = useRef(false);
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
  const defaultDictionarySourceIds = useMemo(
    () => getDefaultDictionarySourceIds(dictionarySources),
    [dictionarySources],
  );
  const selectedDictionarySourceIds =
    enabledDictionarySourceSelectionExplicit ||
    enabledDictionarySourceIds.length > 0
      ? enabledDictionarySourceIds
      : defaultDictionarySourceIds;
  const deviceDictionaryAvailable =
    screen === "index" && isLocalDictionaryAvailable();
  const {
    data: { catalog: deviceDictionaryCatalog },
  } = useDeviceDictionaryCatalog(
    deviceDictionaryAvailable ? localDictionaryPort : undefined,
  );
  const enabledDictionaryCount =
    dictionarySourceQuery.isLoading ||
    (deviceDictionaryAvailable && !deviceDictionaryCatalog)
      ? undefined
      : resolveDictionarySourceSelection(
          selectedDictionarySourceIds,
          dictionaryRuntimeState === "ready"
            ? dictionarySources
                .filter(
                  (source) =>
                    source.status === "ready" &&
                    source.capabilities.includes("entry"),
                )
                .map((source) => source.source_id)
            : [],
        ).length +
        new Set(
          deviceDictionaryCatalog?.sources
            .filter((source) => source.enabled && source.status === "ready")
            .map((source) => source.installationId),
        ).size;
  const renderAvatar = (size: "small" | "large") => {
    const containerStyle =
      size === "large"
        ? themedStyles.avatarLarge
        : themedStyles.accountHeroAvatar;
    return (
      <View style={containerStyle}>
        <ProtectedAvatarImage
          avatarUrl={user?.avatar_url}
          size={containerStyle.width}
          style={themedStyles.avatarImage}
          testID="settings-profile-picture"
          fallback={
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
          }
        />
      </View>
    );
  };

  const handleChooseAvatar = async () => {
    const attempt = avatarAttempt.begin();
    if (!attempt) return;
    const { isCurrent, controller } = attempt;
    try {
      const permission =
        await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!isCurrent()) return;
      if (!permission.granted) {
        const openSettings = await confirmNativeDialog({
          title: describeMessage("auth:account.avatar.accessRequiredTitle"),
          message: describeMessage("auth:account.avatar.accessRequiredMessage"),
          confirmLabel: describeMessage("common:actions.openSettings"),
          cancelLabel: describeMessage("common:actions.notNow"),
          signal: controller.signal,
        });
        if (!isCurrent()) return;
        if (openSettings) await Linking.openSettings();
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        allowsEditing: true,
        aspect: [1, 1],
        exif: false,
        mediaTypes: ["images"],
        quality: 1,
      });
      if (!isCurrent() || result.canceled || !result.assets[0]) return;

      const asset = result.assets[0];
      const fileInfo =
        asset.fileSize == null ? await getInfoAsync(asset.uri) : null;
      if (!isCurrent()) return;
      const fileSize =
        asset.fileSize ?? (fileInfo?.exists ? fileInfo.size : undefined);
      if (fileSize != null && fileSize > MAX_AVATAR_FILE_BYTES) {
        showNativeNotice({
          message: describeMessage("auth:account.avatar.tooLargeNotice"),
          tone: "warning",
        });
        return;
      }

      const formData = new FormData();
      formData.append("file", new File(asset.uri));
      if (!isCurrent()) return;
      await authService.uploadAvatar(formData, { signal: controller.signal });
      if (!isCurrent()) return;
      await refreshUser();
      if (!isCurrent()) return;
    } catch (error) {
      if (!isCurrent()) return;
      const feedback = resolveFailure(
        error,
        "auth:account.errors.avatarTitle",
        "auth:account.errors.avatarMessage",
        "settings.profile_picture.update",
      );
      if (!isCurrent()) return;
      await showNativeAlert({
        title: feedback.titleDescriptor,
        message: feedback.messageDescriptor,
        signal: controller.signal,
      });
    } finally {
      avatarAttempt.finish(attempt);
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
    try {
      const result = await refreshWordbookRecords();
      if (result.error) throw result.error;
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "settings.wordbooks.refresh",
        severity: "warning",
      });
    }
  }, [refreshWordbookRecords]);

  const syncActiveWordbookWords = async () => {
    try {
      await refreshActiveWordbookSnapshot();
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "settings.active_wordbook.load",
        severity: "warning",
      });
    }
  };

  useRefreshDashboardOnFocus({
    enabled: screen === "index",
    refetch: refreshWordbooks,
  });

  const refreshPlaybackCacheInfo = async (showBusy = true) => {
    if (playbackCacheAction.current) return;
    const readId = ++playbackCacheReadId.current;
    if (showBusy) {
      playbackCacheAction.current = true;
      setPlaybackCacheBusy(true);
    }
    try {
      const info = await getPodcastPlaybackCacheInfo();
      if (readId !== playbackCacheReadId.current) return;
      setPlaybackCacheInfo(info);
      if (info.error) {
        reportMobileActionFailure(info.error, {
          operation: "settings.podcast_cache.read",
          severity: "warning",
        });
      }
      if (showBusy && !info.available) {
        showNativeNotice({
          message: describeMessage("settings:podcast.cache.unavailableTitle"),
          tone: "warning",
        });
      }
    } catch (error) {
      if (readId !== playbackCacheReadId.current) return;
      reportMobileActionFailure(error, {
        operation: "settings.podcast_cache.read",
        severity: "warning",
      });
      setPlaybackCacheInfo(
        (current) =>
          current ?? {
            available: false,
            maxSizeBytes: 0,
            sizeBytes: 0,
          },
      );
      if (showBusy) {
        showNativeNotice({
          message: describeMessage("settings:podcast.cache.unavailableTitle"),
          tone: "warning",
        });
      }
    } finally {
      if (showBusy) {
        playbackCacheAction.current = false;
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

    void refreshWordbooks();
    void syncActiveWordbookWords();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (screen !== "podcast") return;
    const task = InteractionManager.runAfterInteractions(() => {
      void refreshPlaybackCacheInfo(false);
    });
    return () => task.cancel();
  }, [screen]);

  useEffect(() => cancelPendingScrollUnlock, [cancelPendingScrollUnlock]);

  const handleLogout = () => {
    if (logoutPending.current) return;
    logoutPending.current = true;
    const releaseLookup = holdNativeLookupProjection();
    detachActiveWordbookSnapshot();
    void (async () => {
      try {
        const { audiobookDownloadService } =
          await import("../../services/AudiobookDownloadService");
        await audiobookDownloadService.revokeOfflineAdmission();
        // The root auth guard owns the signed-out transition.
        await logout();
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "settings.account.logout",
        });
      } finally {
        releaseLookup();
        logoutPending.current = false;
      }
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
      setActiveWordbookWords([]);
      setActiveWordbookPhrases([]);
      await Promise.all([refreshUser(), refreshAccounts()]);
      await Promise.all([refreshWordbooks(), syncActiveWordbookWords()]);
    } catch (error) {
      void showFailureAlert(
        error,
        "auth:account.errors.switchTitle",
        "auth:account.errors.switchMessage",
        "settings.account.switch",
      );
    } finally {
      setSwitchingAccountId(null);
    }
  };

  const handleRemoveAccount = async (account: AccountProfile) => {
    const confirmed = await confirmNativeDialog({
      title: describeMessage("auth:account.remove.title"),
      message: describeMessage("auth:account.remove.message", {
        email: account.email,
      }),
      confirmLabel: describeMessage("auth:account.actions.remove"),
      role: "destructive",
    });
    if (!confirmed) return;

    setRemovingAccountId(account.id);
    try {
      const registry = await removeMobileAccountById(account.id);
      setAccounts(registry.accounts);
      setActiveAccountId(registry.activeAccountId);
      if (registry.activeAccountId === activeAccountId) return;

      detachActiveWordbookSnapshot();
      setActiveWordbookWords([]);
      setActiveWordbookPhrases([]);
      await refreshUser();
      if (registry.activeAccountId) {
        await Promise.all([refreshWordbooks(), syncActiveWordbookWords()]);
      } else {
        router.replace("/auth/login");
      }
    } catch (error) {
      void showFailureAlert(
        error,
        "auth:account.errors.removeTitle",
        "auth:account.errors.removeMessage",
        "settings.account.remove_from_device",
      );
    } finally {
      setRemovingAccountId(null);
    }
  };

  const handleAddAccount = () => {
    router.push(mobileRoutes.authAddAccount() as never);
  };

  const toggleNotifications = async (value: boolean) => {
    const success = await notificationService.syncDailyReminder(
      reminderTime,
      value,
    );

    if (!success && value) {
      void showNativeAlert({
        title: describeMessage("settings:notifications.unavailableTitle"),
        message: describeMessage("settings:notifications.unavailableMessage"),
      });
      setNotificationsEnabled(false);
      return;
    }

    setNotificationsEnabled(value);
  };

  const handleClearPlaybackCache = async () => {
    if (playbackCacheAction.current) return;
    playbackCacheAction.current = true;
    setPlaybackCacheBusy(true);
    try {
      const confirmed = await confirmNativeDialog({
        title: describeMessage("settings:podcast.cache.clearTitle"),
        message: describeMessage("settings:podcast.cache.clearMessage"),
        confirmLabel: describeMessage("common:actions.clear"),
        role: "destructive",
      });
      if (!confirmed) return;

      ++playbackCacheReadId.current;
      const info = await clearPodcastPlaybackCache();
      setPlaybackCacheInfo(info);
      if (info.error) {
        reportMobileActionFailure(info.error, {
          operation: "settings.podcast_cache.clear",
        });
      }
      showNativeNotice({
        message: describeMessage(
          info.cleared
            ? "settings:podcast.cache.cleared"
            : "settings:podcast.cache.clearErrorMessage",
        ),
        tone: info.cleared ? "success" : "warning",
      });
    } catch (error) {
      const { messageDescriptor } = resolveFailure(
        error,
        "settings:podcast.cache.clearErrorTitle",
        "settings:podcast.cache.clearErrorMessage",
        "settings.podcast_cache.clear",
      );
      showNativeNotice({ message: messageDescriptor, tone: "warning" });
    } finally {
      playbackCacheAction.current = false;
      setPlaybackCacheBusy(false);
    }
  };

  const handleRefreshWordbooks = async () => {
    if (wordbookAction.current || wordbooksRefreshing) return;
    wordbookAction.current = true;
    setWordbookOperation("refresh");
    try {
      await Promise.allSettled([refreshWordbooks(), syncActiveWordbookWords()]);
    } finally {
      wordbookAction.current = false;
      setWordbookOperation(null);
    }
  };

  const showWordbookOperationFailure = (
    error: unknown,
    titleId: MessageKey,
    messageId: MessageKey,
    operation: string,
  ) => {
    const { messageDescriptor } = resolveFailure(
      error,
      titleId,
      messageId,
      operation,
    );
    showNativeNotice({
      message: messageDescriptor,
      tone: "warning",
      dedupeKey: operation,
    });
  };

  const handleImportWordbook = async () => {
    if (wordbookAction.current) return;
    const isCurrent = authService.captureRuntimeGuard();
    wordbookAction.current = true;
    let importResult: WordbookImportResponse;
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["text/plain", "text/csv", "text/comma-separated-values"],
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (!isCurrent() || result.canceled || !result.assets?.[0]?.uri) {
        return;
      }

      const asset = result.assets[0];

      setWordbookOperation("import");
      importResult = await userSettingsApi.importWordbook(
        {
          uri: asset.uri,
          name: asset.name || t("settings:wordbooks.importedFileName"),
          type: asset.mimeType || "text/plain",
        },
        undefined,
        { fetchImplementation: nativeMultipartFetch },
      );
      if (!isCurrent()) return;
      // The import is already accepted. Finish both best-effort updates before
      // ending the busy state, without turning a failed refresh into a failed import.
      await Promise.allSettled([refreshWordbooks(), syncActiveWordbookWords()]);
    } catch (error) {
      if (isCurrent()) {
        showWordbookOperationFailure(
          error,
          "settings:wordbooks.importErrorTitle",
          "settings:wordbooks.importErrorMessage",
          "settings.wordbook.import",
        );
      }
      return;
    } finally {
      wordbookAction.current = false;
      setWordbookOperation(null);
    }

    if (!isCurrent()) return;
    const importedCount = formatter.formatNumber(importResult.imported_count);
    const skippedCount =
      importResult.duplicate_count + importResult.skipped_count;
    showNativeNotice({
      message:
        skippedCount > 0
          ? describeMessage("settings:wordbooks.importWithSkippedNotice", {
              importedCount,
              skippedCount: formatter.formatNumber(skippedCount),
            })
          : describeMessage("settings:wordbooks.importedNotice", {
              count: importResult.imported_count,
              formattedCount: importedCount,
            }),
      tone: "success",
    });
  };

  const handleToggleWordbook = async (bookId: number) => {
    if (updatingWordbookIdsRef.current.has(bookId)) return;

    const current = wordbooks.find((book) => book.id === bookId);
    if (!current) return;

    const isCurrent = authService.captureRuntimeGuard();
    updatingWordbookIdsRef.current.add(bookId);
    try {
      await userSettingsApi.setWordbookActive(
        bookId,
        current.lifetime_id,
        !current.is_active,
      );
      if (isCurrent()) await syncActiveWordbookWords();
    } catch (error) {
      if (isCurrent()) {
        showWordbookOperationFailure(
          error,
          "settings:wordbooks.updateErrorTitle",
          "settings:wordbooks.updateErrorMessage",
          "settings.wordbook.toggle",
        );
      }
    } finally {
      updatingWordbookIdsRef.current.delete(bookId);
    }
  };

  const handleDeleteWordbook = async (book: WordbookSummary) => {
    if (wordbookAction.current) return;
    const isCurrent = authService.captureRuntimeGuard();
    wordbookAction.current = true;
    try {
      const confirmed = await confirmNativeDialog({
        title: describeMessage("settings:wordbooks.deleteTitle", {
          name: book.name,
        }),
        message: describeMessage("settings:wordbooks.deleteMessage"),
        confirmLabel: describeMessage("common:actions.delete"),
        role: "destructive",
      });
      if (!confirmed || !isCurrent()) return;

      setWordbookOperation("delete");
      await userSettingsApi.deleteWordbook(book.id, book.lifetime_id);
      if (isCurrent())
        await Promise.all([refreshWordbooks(), syncActiveWordbookWords()]);
    } catch (error) {
      if (isCurrent()) {
        showWordbookOperationFailure(
          error,
          "settings:wordbooks.deleteErrorTitle",
          "settings:wordbooks.deleteErrorNotice",
          "settings.wordbook.delete",
        );
      }
    } finally {
      wordbookAction.current = false;
      setWordbookOperation(null);
    }
  };

  const renderHeader = (title: string | null) => (
    <View className={title ? "mb-8" : "mb-2"}>
      <HeaderBackButton
        accessibilityLabel={t("common:actions.back")}
        className="self-start mb-4 -ms-2"
        onPress={() => {
          if (router.canGoBack()) router.back();
          else router.replace(mobileRoutes.tabHome() as never);
        }}
        testID="settings-back"
      />
      {title && (
        <Text className="self-start text-text-primary text-3xl font-serif font-bold">
          {title}
        </Text>
      )}
    </View>
  );

  const activeAccountServerLabel = activeAccount
    ? activeAccount.backendBaseUrl === OFFICIAL_MOBILE_API_ORIGIN
      ? null
      : getServerHostLabel(
          activeAccount.backendBaseUrl,
          t("auth:account.unknownServer"),
        )
    : t("auth:account.noServerSelected");

  const renderAccountSummary = () => {
    const identity =
      user?.username ||
      user?.email ||
      activeAccount?.email ||
      t("auth:account.noActiveSession");
    const labelParts = [t("settings:account.title"), identity];
    if (activeAccountServerLabel) labelParts.push(activeAccountServerLabel);

    return (
      <TouchableOpacity
        accessibilityLabel={formatter.formatList(labelParts, { type: "unit" })}
        accessibilityRole="button"
        className="mb-6"
        onPress={() => router.push("/settings/account" as never)}
        style={themedStyles.accountHero}
        testID="settings-category-account"
      >
        {renderAvatar("small")}
        <View className="flex-1 pe-3 items-start">
          <Text
            className="text-text-primary font-semibold text-base"
            numberOfLines={1}
          >
            {identity}
          </Text>
          {activeAccountServerLabel ? (
            <Text className="text-text-muted text-xs mt-1" numberOfLines={1}>
              {activeAccountServerLabel}
            </Text>
          ) : null}
        </View>
        <ForwardChevronIcon size={16} color={colors.text.muted} />
      </TouchableOpacity>
    );
  };

  const renderAccountProfileHeader = () => (
    <View className="items-center mb-8">
      <Pressable
        accessibilityLabel={t("auth:account.avatar.choose")}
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
      {user?.username ? (
        <Text
          className="text-text-primary font-semibold text-lg mt-4 text-center"
          numberOfLines={1}
        >
          {user.username}
        </Text>
      ) : null}
      <View
        className={`min-h-6 max-w-full flex-row items-center justify-center gap-1 ${user?.username ? "mt-1" : "mt-4"}`}
      >
        <Text
          className={
            user?.username
              ? "min-w-0 shrink text-sm text-text-secondary text-center"
              : "min-w-0 shrink text-lg font-semibold text-text-primary text-center"
          }
          numberOfLines={1}
        >
          {user?.email ||
            activeAccount?.email ||
            t("auth:account.noActiveSession")}
        </Text>
        {user?.email &&
        typeof user.is_verified === "boolean" &&
        sessionScope ? (
          <EmailVerificationStatus
            key={sessionScope}
            scope={sessionScope}
            email={user.email}
            verified={user.is_verified}
            onVerified={refreshUser}
          />
        ) : null}
      </View>
      {activeAccountServerLabel ? (
        <Text
          className="text-text-muted text-sm mt-1 text-center"
          numberOfLines={1}
        >
          {activeAccountServerLabel}
        </Text>
      ) : null}
      {avatarBusy ? (
        <Text className="text-text-muted text-xs mt-2 text-center">
          {t("auth:account.avatar.uploading")}
        </Text>
      ) : null}
    </View>
  );

  const renderIndex = () => (
    <>
      {renderHeader(null)}
      {renderAccountSummary()}
      <View className="mb-8">
        <CategoryGroup title={t("settings:screen.groups.appUi")}>
          <CategoryRow
            icon={Palette}
            label={t("settings:screen.categories.preferences")}
            summary={t("settings:screen.categories.preferencesSummary")}
            onPress={() => router.push("/settings/preferences" as never)}
            testID="settings-category-preferences"
          />
        </CategoryGroup>
        <CategoryGroup title={t("settings:screen.groups.learning")}>
          <CategoryRow
            icon={ListChecks}
            label={t("settings:screen.categories.learning")}
            summary={t("settings:screen.categories.learningSummary")}
            onPress={() => router.push("/settings/learning" as never)}
            testID="settings-category-learning"
          />
          <CategoryRow
            icon={BookOpen}
            label={t("settings:screen.categories.wordbooks")}
            summary={t("settings:wordbooks.count", {
              count: wordbooks.length,
              formattedCount: formatter.formatNumber(wordbooks.length),
            })}
            onPress={() => router.push("/settings/wordbooks" as never)}
            testID="settings-category-wordbooks"
          />
          <CategoryRow
            icon={Database}
            label={t("settings:screen.categories.dictionaries")}
            summary={
              enabledDictionaryCount === undefined
                ? undefined
                : t("settings:dictionaries.enabled", {
                    count: enabledDictionaryCount,
                    formattedCount: formatter.formatNumber(
                      enabledDictionaryCount,
                    ),
                  })
            }
            onPress={() => router.push("/settings/dictionaries" as never)}
            testID="settings-category-dictionaries"
          />
        </CategoryGroup>
        <CategoryGroup title={t("settings:screen.groups.contentPlayback")}>
          <CategoryRow
            icon={Gauge}
            label={t("settings:screen.categories.podcast")}
            summary={t("settings:podcast.speedSummary", {
              speed: formatter.formatNumber(podcastSpeed, {
                maximumFractionDigits: 2,
              }),
            })}
            onPress={() => router.push("/settings/podcast" as never)}
            testID="settings-category-podcast"
          />
          {user && (
            <CategoryRow
              icon={ShieldCheck}
              label={t("settings:aiConsent.title")}
              onPress={() =>
                router.push(mobileRoutes.settingsAiConsent() as never)
              }
              testID="settings-category-ai-consent"
            />
          )}
        </CategoryGroup>
        <CategoryGroup title={t("settings:screen.groups.system")}>
          <CategoryRow
            icon={Info}
            label={t("settings:screen.categories.about")}
            onPress={() => router.push(mobileRoutes.settingsAbout() as never)}
            testID="settings-category-about"
          />
          {activeServerAddress ? (
            <DesignSystemSettingsRow
              onNavigate={(path) => router.push(path as never)}
            />
          ) : null}
        </CategoryGroup>
      </View>
    </>
  );

  const renderAccount = () => (
    <>
      {renderHeader(t("settings:account.title"))}
      {renderAccountProfileHeader()}
      {renderSavedAccountsList()}

      <Section title={t("settings:account.actionsTitle")}>
        {reauthenticationEpisode !== null && user ? (
          <Item
            icon={LogIn}
            label={t("auth:session.signInAgain")}
            onPress={() =>
              router.push(
                mobileRoutes.authReauthenticate("/settings/account") as never,
              )
            }
            testID="settings-account-sign-in"
          />
        ) : null}
        {canManageExtensions(auth) ? (
          <Item
            icon={Link2}
            label={t("auth:extension.title")}
            onPress={() => router.push(mobileRoutes.settingsExtensions())}
          />
        ) : null}
        <Item
          icon={Plus}
          label={t("auth:account.actions.addAccount")}
          onPress={handleAddAccount}
          testID="settings-account-add"
        />
        <Item
          icon={LogOut}
          label={t("auth:account.actions.logOut")}
          onPress={handleLogout}
          showChevron={false}
          testID="settings-account-logout"
        />
        {!user?.passwordless_provider && (
          <Item
            icon={Key}
            label={t("auth:account.actions.changePassword")}
            onPress={() => router.push(mobileRoutes.settingsChangePassword())}
          />
        )}
        {user?.email && activeAccount ? (
          <DeleteOnlineAccount
            key={sessionScope}
            email={user.email}
            server={activeAccount.backendBaseUrl}
            provider={user.passwordless_provider}
          />
        ) : null}
      </Section>
    </>
  );

  const renderSavedAccountsList = () =>
    accountsLoaded && otherSavedAccounts.length > 0 ? (
      <Section title={t("settings:account.savedTitle")}>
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
                accessibilityLabel={t("settings:account.switchTo", {
                  email: account.email,
                })}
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
                    ? t("settings:account.switching")
                    : getServerHostLabel(
                        account.backendBaseUrl,
                        t("auth:account.unknownServer"),
                      )}
                </Text>
              </Pressable>
              <SettingsActionButton
                accessibilityLabel={t(
                  "auth:account.actions.removeNamedFromDevice",
                  { email: account.email },
                )}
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
      {renderHeader(t("settings:screen.categories.preferences"))}
      <UntitledSection>
        <Item
          icon={Languages}
          label={t("settings:language.uiTitle")}
          pickerValue={uiLocalePreference}
          pickerOptions={uiLocaleOptions}
          onPickerChange={(value: UiLocalePreference) => {
            // Expo Linking retains even warm URLs across a direction restart.
            // This explicit Settings action supersedes the old launch intent;
            // don't discard a cold link during locale bootstrap or a later link
            // received while the preference is being persisted.
            if (Platform.OS === "ios" && value !== uiLocalePreference) {
              clearInitialURL();
            }
            setUiLocalePreference(value);
          }}
          testID="settings-ui-locale-row"
          controlTestID="settings-ui-locale-picker"
        />
        <Item
          icon={Palette}
          label={t("settings:theme.title")}
          segmentedValue={theme}
          segmentedOptions={themeOptions}
          onSegmentedChange={setTheme}
          syncSelectionWithTheme
          controlTestID="settings-theme-control"
        />
        <BetaFeaturesLink />
        <Item
          icon={Volume2}
          label={t("settings:preferences.autoPronounce")}
          isSwitch
          switchValue={autoPronounce}
          onSwitch={setAutoPronounce}
        />
        <Item
          icon={Clock}
          label={t("settings:preferences.speechSpeed")}
          pickerValue={ttsRate}
          pickerOptions={ttsSpeedOptions}
          onPickerChange={setTtsRate}
        />
        <Item
          icon={Bell}
          label={t("settings:notifications.dailyReminder")}
          isSwitch
          switchValue={notificationsEnabled}
          onSwitch={toggleNotifications}
        />
      </UntitledSection>
      <UsageAnalyticsPanel />
      <ClientCacheSettingsPanel />
    </>
  );

  const renderBetaFeatures = () => (
    <>
      {renderHeader(t("settings:betaFeatures.title"))}
      <UntitledSection>
        {featureReleaseStatus.comics === "beta" && <ComicsBetaSetting />}
        {user &&
        sessionScope &&
        activeServerAddress &&
        canUseLiveAssistant(betaCapabilities, activeServerAddress) ? (
          <LiveAssistantBetaSetting key={sessionScope} scope={sessionScope} />
        ) : null}
      </UntitledSection>
    </>
  );

  const renderLearning = () => (
    <>
      {renderHeader(t("settings:screen.groups.learning"))}
      <UntitledSection>
        <Item
          icon={Volume2}
          label={t("settings:lookupPronunciation.sourceTitle")}
          pickerValue={lookupPronunciationSource}
          pickerOptions={LOOKUP_PRONUNCIATION_SOURCES.map((value) => ({
            value,
            label: t(
              value === "client"
                ? "settings:lookupPronunciation.client"
                : "settings:lookupPronunciation.server",
            ),
          }))}
          onPickerChange={setLookupPronunciationSource}
        />
        {lookupPronunciationSource === "client" && (
          <>
            <Item
              icon={Volume2}
              label={t("settings:lookupPronunciation.clientVoiceTitle")}
              pickerValue={lookupPronunciationClientVoice}
              pickerOptions={NANO_VOICES.map((voice) => ({
                value: voice.id,
                label: voice.name,
              }))}
              onPickerChange={(value: unknown) => {
                if (isNanoVoice(value))
                  setLookupPronunciationClientVoice(value);
              }}
              testID="settings-client-pronunciation-voice-row"
              controlTestID="settings-client-pronunciation-voice-picker"
            />
            <NanoPreparationRow />
          </>
        )}
        {lookupPronunciationSource === "server" &&
          speechProviders.status === "ready" && (
            <>
              {speechProviders.providers.length > 0 ? (
                <Item
                  icon={Cloud}
                  label={t("settings:lookupPronunciation.providerTitle")}
                  pickerValue={speechProviders.selectedProvider ?? ""}
                  pickerPlaceholder={t(
                    "settings:lookupPronunciation.chooseProvider",
                  )}
                  pickerOptions={speechProviders.providers.map((value) => ({
                    value,
                    label:
                      value === "worker"
                        ? t("settings:lookupPronunciation.worker")
                        : value === "edge"
                          ? "Edge"
                          : value === "kitten"
                            ? "Kitten"
                            : "Deepgram",
                  }))}
                  onPickerChange={(value: unknown) => {
                    if (speechProviders.isSelectable(value))
                      setLookupPronunciationServerProvider(value);
                  }}
                />
              ) : (
                <View className="px-4 py-3 gap-2">
                  <Text className="text-text-primary font-medium">
                    {t("settings:lookupPronunciation.providerTitle")}
                  </Text>
                  <Text
                    className="text-text-muted text-sm"
                    accessibilityLiveRegion="polite"
                  >
                    {t("settings:lookupPronunciation.noProviders")}
                  </Text>
                </View>
              )}
              {speechProviders.unavailableSelection && (
                <Text
                  className="text-text-muted text-xs leading-5 px-4 pt-2"
                  accessibilityLiveRegion="polite"
                >
                  {t("settings:lookupPronunciation.providerUnavailable")}
                </Text>
              )}
            </>
          )}
        <Item
          icon={Languages}
          label={t("settings:language.explanationTitle")}
          pickerValue={explanationLocale ?? "en-US"}
          pickerOptions={explanationLocaleOptions}
          onPickerChange={setExplanationLocale}
        />
        {Platform.OS === "ios" ? (
          <Item
            icon={Mic}
            label={t("settings:dictationLanguage.title")}
            pickerValue={iosDictationLocale}
            pickerOptions={iosDictationLocaleOptions}
            onPickerChange={setIosDictationLocale}
            testID="settings-dictation-language-row"
            controlTestID="settings-dictation-language-picker"
          />
        ) : null}
        <Item
          icon={WholeWord}
          label={t("settings:learning.wordWiseTitle")}
          hint={t("settings:learning.wordWiseHint")}
          controlTestID="wordwise-switch"
          isSwitch
          switchValue={readingWordWiseEnabled}
          onSwitch={setReadingWordWiseEnabled}
        />
        {readingWordWiseEnabled && (
          <Item
            subordinate
            icon={Highlighter}
            label={t("settings:learning.wordWisePhrases")}
            isSwitch
            controlTestID="wordwise-unhighlighted-collocations-switch"
            switchValue={
              readingWordWiseIncludeUnhighlightedCollocations === true
            }
            onSwitch={setReadingWordWiseIncludeUnhighlightedCollocations}
          />
        )}
        <Item
          icon={Zap}
          label={t("settings:learning.markerPrefetch")}
          isSwitch
          switchValue={markerModePrefetchExplanation}
          onSwitch={setMarkerModePrefetchExplanation}
        />
        <Item
          icon={Link2}
          label={t("settings:learning.collocationLevel")}
          segmentedValue={collocationDisplayLevel}
          segmentedOptions={collocationDisplayLevelOptions}
          onSegmentedChange={setCollocationDisplayLevel}
        />
        <Item
          compactPicker
          icon={MessagesSquare}
          label={t("settings:learning.lookupLimit")}
          pickerValue={contextualLookupMaxTurns}
          pickerOptions={contextualLookupTurnOptions}
          onPickerChange={setContextualLookupMaxTurns}
        />
        <Item
          compactPicker
          icon={Repeat2}
          label={t("settings:learning.replayAfterMark")}
          pickerValue={unclearMarkAutoReplayCount}
          pickerOptions={unclearReplayCountOptions}
          onPickerChange={(count: number) => {
            revealReplayOption.current =
              unclearMarkAutoReplayCount === 0 && count > 0;
            setUnclearMarkAutoReplayCount(count);
          }}
        />
        {unclearMarkAutoReplayCount > 0 && (
          <Item
            subordinate
            icon={Eye}
            label={t("settings:learning.revealContext")}
            isSwitch
            switchValue={unclearMarkRevealContextOnFinalReplay}
            onSwitch={setUnclearMarkRevealContextOnFinalReplay}
          />
        )}
      </UntitledSection>
    </>
  );

  const renderWordbooks = () => (
    <>
      {renderHeader(t("settings:wordbooks.title"))}
      <UntitledSection>
        <View className="p-4 gap-3">
          <View className="flex-row gap-2">
            <View className="flex-1">
              <SettingsActionButton
                disabled={wordbookActionBusy}
                icon={<Upload size={14} color={colors.text.primary} />}
                label={
                  wordbookOperation === "import"
                    ? t("settings:wordbooks.working")
                    : t("settings:wordbooks.importFile")
                }
                loading={wordbookOperation === "import"}
                onPress={handleImportWordbook}
                variant="secondary"
              />
            </View>
            <SettingsActionButton
              accessibilityLabel={t("settings:wordbooks.refresh")}
              disabled={wordbookActionBusy || wordbooksRefreshing}
              loading={wordbookOperation === "refresh"}
              icon={<RefreshCw size={18} color={colors.text.primary} />}
              onPress={() => void handleRefreshWordbooks()}
              variant="secondary"
            />
          </View>
          {wordbooksFailed ||
          wordbooksListLoading ||
          wordbooksEmpty ||
          wordbooks.length > 0 ? (
            <View
              className="rounded-xl border border-border-subtle bg-surface-canvas overflow-hidden"
              style={nativeWindFallbacks.borderSubtle}
            >
              {wordbooksFailed ? (
                <ReadFailureRow
                  message={t(
                    wordbooks.length
                      ? "settings:wordbooks.mobile.refreshFailed"
                      : "settings:wordbooks.mobile.loadFailed",
                  )}
                />
              ) : null}
              {wordbooksListLoading ? (
                <View className="px-3 py-3">
                  <ActivityIndicator
                    accessible
                    accessibilityLabel={t("common:status.loading")}
                    accessibilityRole="progressbar"
                    color={colors.text.muted}
                    size="small"
                  />
                </View>
              ) : null}
              {wordbooksEmpty ? (
                <View className="px-3 py-3">
                  <Text className="text-text-muted text-sm">
                    {t("settings:wordbooks.empty")}
                  </Text>
                </View>
              ) : null}
              {wordbooks.map((book, index) => (
                <WordbookRow
                  key={book.id}
                  book={book}
                  disabled={wordbookActionBusy}
                  isLast={index >= wordbooks.length - 1}
                  onDelete={handleDeleteWordbook}
                  onToggle={(bookId) => void handleToggleWordbook(bookId)}
                />
              ))}
            </View>
          ) : null}
        </View>
      </UntitledSection>
    </>
  );

  const renderDictionaries = () => (
    <>
      {renderHeader(null)}
      <UntitledSection>
        <DeviceDictionarySettings
          onDragActiveChange={handleDictionaryDragActiveChange}
          onlineSources={{
            hasSources:
              dictionarySources.length > 0 &&
              (!dictionaryRuntimeState || dictionaryRuntimeState === "ready"),
            content: () => (
              <DictionarySourceSettingsSection
                embedded
                dictionaryMessage=""
                dictionaryRuntimeState={dictionaryRuntimeState}
                dictionarySources={dictionarySources}
                enabledDictionarySourceIds={selectedDictionarySourceIds}
                onDragActiveChange={handleDictionaryDragActiveChange}
                onSetEnabledDictionarySourceIds={setEnabledDictionarySourceIds}
              />
            ),
          }}
        />
      </UntitledSection>
    </>
  );

  const renderBackend = () => (
    <>
      {renderHeader(t("settings:server.title"))}
      {activeServerAddress ? (
        <UntitledSection>
          <AccountServerAddress address={activeServerAddress} />
        </UntitledSection>
      ) : null}
    </>
  );

  const renderPodcast = () => (
    <>
      {renderHeader(t("settings:podcast.title"))}
      <UntitledSection>
        <Item
          icon={Gauge}
          label={t("settings:podcast.speed")}
          pickerValue={podcastSpeed}
          pickerOptions={podcastSpeedOptions}
          onPickerChange={setPodcastSpeed}
        />
        <PodcastClipShakeSetting />
        <PodcastProxyAudioSetting />
        <View
          className="py-4"
          style={themedStyles.rowShell}
          testID="podcast-playback-cache-row"
        >
          <PodcastPlaybackCacheSummary
            busy={playbackCacheBusy}
            cacheInfo={playbackCacheInfo}
          />
          <View className="flex-row gap-2 mt-4">
            <View className="flex-1">
              <SettingsActionButton
                disabled={playbackCacheBusy}
                icon={<RefreshCw size={14} color={colors.text.primary} />}
                label={t("common:actions.refresh")}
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
                label={t("common:actions.clear")}
                onPress={handleClearPlaybackCache}
                variant={playbackCacheAvailable ? "danger" : "secondary"}
              />
            </View>
          </View>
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
      case "beta":
        return renderBetaFeatures();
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
    <MobileTabScreen testID={`settings-screen-${screen}`}>
      <SettingsScroll
        scrollRef={settingsScrollViewRef}
        tabBarInset={tabBarInset}
        onContentSizeChange={
          screen === "learning"
            ? () => {
                // Only a user restoring replay needs the newly inserted last row brought into view.
                if (!revealReplayOption.current || !unclearMarkAutoReplayCount)
                  return;
                revealReplayOption.current = false;
                requestAnimationFrame(() =>
                  settingsScrollViewRef.current?.scrollToEnd({
                    animated: true,
                  }),
                );
              }
            : undefined
        }
      >
        {renderScreenContent()}
      </SettingsScroll>
    </MobileTabScreen>
  );
}

export default function SettingsIndexScreen({
  backToPrevious = false,
}: {
  backToPrevious?: boolean;
} = {}) {
  // Scope withdrawal must unmount stale views even while the tab is frozen.
  const admission = useCacheAdmission(getMobileClientCache());
  return (
    <FocusedScreenContent key={admission.epoch}>
      <SettingsScreen screen="index" backToPrevious={backToPrevious} />
    </FocusedScreenContent>
  );
}

export function AccountSettingsScreen() {
  return <SettingsScreen screen="account" />;
}

export function PreferencesSettingsScreen() {
  return <SettingsScreen screen="preferences" />;
}

export function BetaFeaturesSettingsScreen() {
  const ready = useClientPolicyReady();
  const available = useBetaOptInAvailable("beta-settings");
  if (!ready) return null;
  if (!available) return <Redirect href="/settings/preferences" />;
  return <SettingsScreen screen="beta" />;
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
