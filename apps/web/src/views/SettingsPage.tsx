import type { ChangeEvent, ComponentType } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  SUPPORTED_UI_LOCALES,
  UI_LOCALE_NAME_MESSAGE_KEYS,
  isSupportedUiLocale,
  isUiLocalePreference,
  message as describeMessage,
  type MessageDescriptor,
  type MessageKey,
  type UiLocalePreference,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  type DragEndEvent,
  type DragStartEvent,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  BookOpen,
  Gauge,
  Cloud,
  Database,
  FolderOpen,
  GripVertical,
  FileUp,
  Info,
  RefreshCw,
  Check,
  User,
  ListChecks,
  Copy,
  Palette,
} from "lucide-react";
import type {
  LocalDictionaryImportCapabilitiesResponse,
  LocalDictionaryImportJobResponse,
  LocalDictionaryImportPlanResponse,
  DictionarySourceSummary,
} from "@lumoralingo/api";
import { authService } from "@lumoralingo/api";
import { dictionaryApi } from "../api/dictionary";
import { dictionarySourcesResource } from "@lumoralingo/shared/client-cache";
import { useDeviceDictionaryCatalog } from "@lumoralingo/shared/local-dictionaries/view-model";
import {
  useBetaOptInAvailable,
  usePodcastAudioRelayAllowed,
} from "@lumoralingo/shared/client-policy";
import {
  NANO_VOICES,
  DEFAULT_NANO_VOICE,
  isNanoVoice,
  type NanoVoiceId,
} from "@lumoralingo/shared/speech/nano/catalog";
import { getWebClientCache } from "../lib/webClientCache";
import { DeviceDictionarySettings } from "./settings/DeviceDictionarySettings";
import {
  SUPPORTED_EXPLANATION_LOCALES,
  LOOKUP_PRONUNCIATION_SOURCES,
  useSpeechSynthesisProviders,
  isLookupPronunciationSource,
  type LookupPronunciationSource,
  type LookupPronunciationServerProvider,
  getServerHostLabel,
  isExplanationLocale,
  isThemePreference,
  normalizeBackendOrigin,
  normalizeDictionaryRuntimeState,
  THEME_PREFERENCES,
  useLocalWordbooks,
  useLocalSnapshotQuery,
  type CollocationDisplayLevel,
  type ExplanationLocale,
  type ThemePreference,
} from "@lumoralingo/shared";
import { isLocalAssistantOrigin } from "@lumoralingo/shared/assistant";
import { useGlobalState } from "../context/GlobalContext";
import { useOptionalDesktopRuntime } from "../context/DesktopRuntimeContext";
import { authFetch, getAuthBaseUrl } from "../api/auth";
import { resolveBackendOrigin } from "../utils/backendEndpoint";
import {
  deleteWordbook,
  getActiveWordbookEntries,
  getWordbooks,
  importWordbook,
  setWordbookActive,
  type WordbookSummary,
} from "../api/userSettings";
import {
  exportDesktopDiagnosticsBundle,
  getDesktopRuntimeInfo,
  isDesktopRuntime,
  loadDesktopSettingsSnapshot,
  pickDesktopDirectory,
  openDesktopLogDirectory,
  patchDesktopSettingsSnapshot,
  saveBlobWithDesktopDialog,
  writeDesktopClipboardText,
  type DesktopLocalBackupPayload,
  type DesktopProviderConfig,
  type DesktopProviderDomain,
  type DesktopProviderMode,
  type DesktopSettingsSnapshot,
} from "../utils/desktopBridge";
import { getDesktopLocalBackupPayloadFromApi } from "../api/desktopLocalBackup";
import AppTopNav from "../components/layout/AppTopNav";
import LocalRecoveryControls from "../components/desktop/LocalRecoveryControls";
import { ConfirmDialog, useOptionalToast } from "../components/ui";
import {
  BackChevronIcon,
  ForwardChevronIcon,
} from "../components/ui/DirectionalIcons";
import { AccountMenu } from "../components/layout/AccountMenu";
import { SettingsAccountDeletion } from "../components/layout/DeleteOnlineAccount";
import {
  readAccountRegistry,
  type AccountProfile,
} from "../auth/accountProfiles";
import { useAuth } from "../context/AuthContext";
import { shouldShowStorybookOpener } from "./settingsStorybookOpener";
import { useDictionarySourceSelection } from "./settings/useDictionarySourceSelection";
import { WordbookManagerPanel } from "./settings/WordbookManagerPanel";
import { DictionaryImportPanel } from "./settings/DictionaryImportPanel";
import { ClientCacheSettingsPanel } from "./settings/ClientCacheSettingsPanel";
import { LiveAssistantProviderSetting } from "./settings/LiveAssistantProviderSetting";
import { NanoPreparationRow } from "./settings/NanoPreparationRow";
import { UsageAnalyticsPanel } from "./settings/UsageAnalyticsPanel";
import { AiPermissionsPanel } from "./settings/AiPermissionsPanel";
import {
  AboutLegalFooter,
  AboutSettingsContent,
} from "./settings/AboutSettingsContent";
import {
  Select,
  SettingsRow,
  SettingsSection,
  Toggle,
} from "./settings/SettingsControls";
import { useProtectedAvatarUrl } from "../hooks/useProtectedAvatarUrl";
import { useDetailedActivitySource } from "../currentActivity/useDetailedActivitySource";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../utils/actionFailureReporting";

const EMPTY_DICTIONARY_SOURCES: DictionarySourceSummary[] = [];

// --- Reusable Components for Scalability ---

type MobileSettingsGroup =
  | "account"
  | "preferences"
  | "learning"
  | "wordbooks"
  | "dictionaries"
  | "podcast"
  | "backend";

const DESKTOP_SETTINGS_SECTIONS = [
  { id: "account", labelKey: "settings:web.accountSettings" },
  { id: "preferences", labelKey: "settings:screen.groups.appUi" },
  { id: "ai-permissions", labelKey: "settings:aiConsent.title" },
  { id: "cache", labelKey: "settings:clientCache.title" },
  { id: "learning", labelKey: "settings:screen.groups.learning" },
  { id: "wordbooks", labelKey: "settings:screen.categories.wordbooks" },
  { id: "dictionaries", labelKey: "settings:screen.categories.dictionaries" },
  { id: "podcast", labelKey: "settings:web.podcast.sectionTitle" },
  { id: "backend", labelKey: "settings:web.server.sectionTitle" },
  { id: "about", labelKey: "settings:screen.categories.about" },
] as const;

type DesktopSettingsSectionId =
  (typeof DESKTOP_SETTINGS_SECTIONS)[number]["id"];

// A drill-down unmounts Settings. Restore About only for the originating
// history entry, not for a new visit to Settings from the top navigation.
let inlineAboutReturnKey: string | null = null;

const useIsMobileSettingsViewport = () => {
  const getSnapshot = () =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(max-width: 767px)").matches;
  const [isMobile, setIsMobile] = useState(getSnapshot);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }

    const query = window.matchMedia("(max-width: 767px)");
    const handleChange = () => setIsMobile(query.matches);
    handleChange();
    query.addEventListener?.("change", handleChange);
    return () => query.removeEventListener?.("change", handleChange);
  }, []);

  return isMobile;
};

const MobileCategoryRow = ({
  icon: Icon,
  title,
  summary,
  ...action
}: {
  icon: ComponentType<{ className?: string }>;
  title: string;
  summary?: string;
} & ({ onClick: () => void } | { to: string })) => {
  const className =
    "flex w-full items-center justify-between gap-3 py-4 text-start";
  const content = (
    <>
      <span className="flex min-w-0 flex-1 items-center gap-3">
        <Icon className="h-5 w-5 shrink-0 text-text-muted" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-text-primary">
            {title}
          </span>
          {summary ? (
            <span className="mt-1 block truncate text-xs text-text-muted">
              {summary}
            </span>
          ) : null}
        </span>
      </span>
      <ForwardChevronIcon className="h-4 w-4 shrink-0 text-text-muted" />
    </>
  );
  return "to" in action ? (
    <Link to={action.to} className={className}>
      {content}
    </Link>
  ) : (
    <button type="button" onClick={action.onClick} className={className}>
      {content}
    </button>
  );
};

function CompactDictionaryCategory({
  backendCount,
  onClick,
}: {
  backendCount: number | undefined;
  onClick: () => void;
}) {
  const { formatter, t } = useI18n();
  const port = window.lumoraDesktop?.localDictionaries;
  const {
    data: { catalog },
  } = useDeviceDictionaryCatalog(port?.available ? port : undefined);
  const linkedReady = new Set(
    catalog?.sources
      .filter((source) => source.enabled && source.status === "ready")
      .map((source) => source.installationId),
  );
  const count =
    backendCount === undefined || (port?.available && !catalog)
      ? undefined
      : backendCount + linkedReady.size;
  return (
    <MobileCategoryRow
      icon={Database}
      title={t("settings:screen.categories.dictionaries")}
      summary={
        count === undefined
          ? undefined
          : t("settings:dictionaries.enabled", {
              count,
              formattedCount: formatter.formatNumber(count),
            })
      }
      onClick={onClick}
    />
  );
}

const MobileAccountSummaryRow = ({ onClick }: { onClick: () => void }) => {
  const { formatter, t } = useI18n();
  const { user } = useAuth() as {
    user?: {
      username?: string;
      email?: string;
      avatar_url?: string | null;
    } | null;
  };
  const [activeAccount, setActiveAccount] = useState<AccountProfile | null>(
    null,
  );

  useEffect(() => {
    const registry = readAccountRegistry();
    setActiveAccount(
      registry.accounts.find(
        (account) => account.id === registry.activeAccountId,
      ) || null,
    );
  }, []);

  const displayName =
    user?.username ||
    user?.email ||
    activeAccount?.email ||
    t("auth:account.noActiveSession");
  const serverLabel = activeAccount
    ? getServerHostLabel(
        activeAccount.backendBaseUrl,
        t("auth:account.unknownServer"),
      )
    : t("auth:account.noServerSelected");
  const profileInitial = displayName[0]?.toUpperCase() || "U";
  const avatarUrl = useProtectedAvatarUrl(user?.avatar_url);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={formatter.formatList(
        [t("settings:account.title"), displayName, serverLabel],
        { type: "unit" },
      )}
      className="mb-6 flex w-full items-center gap-3 text-start"
    >
      <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-text-primary text-lg font-bold text-text-inverse">
        {avatarUrl ? (
          <img alt="" src={avatarUrl} className="h-full w-full object-cover" />
        ) : (
          profileInitial
        )}
      </span>
      <span className="min-w-0 flex-1 pe-3">
        <span className="block truncate text-base font-semibold text-text-primary">
          {displayName}
        </span>
        <span className="mt-1 block truncate text-xs text-text-muted">
          {serverLabel}
        </span>
      </span>
      <ForwardChevronIcon className="h-4 w-4 shrink-0 text-text-muted" />
    </button>
  );
};

const THEME_OPTIONS: ThemePreference[] = [...THEME_PREFERENCES];
const UI_LOCALE_OPTIONS: UiLocalePreference[] = [
  "system",
  ...SUPPORTED_UI_LOCALES,
];
const EXPLANATION_LOCALE_OPTIONS: ExplanationLocale[] = [
  ...SUPPORTED_EXPLANATION_LOCALES,
];

const COLLOCATION_DISPLAY_LEVEL_OPTIONS: CollocationDisplayLevel[] = [
  "basic",
  "core",
  "full",
];

interface WebSettings {
  enabledDictionarySourceSelectionExplicit?: boolean;
  betaFeaturesEnabled: boolean;
  showLiveAssistantShortcut: boolean;
  theme: ThemePreference;
  uiLocalePreference: UiLocalePreference;
  explanationLocale: ExplanationLocale;
  autoPronounce: boolean;
  lookupPronunciationSource?: LookupPronunciationSource;
  lookupPronunciationServerProvider?: LookupPronunciationServerProvider;
  lookupPronunciationClientVoice?: NanoVoiceId;
  markerModePrefetchExplanation: boolean;
  readingWordWiseEnabled: boolean;
  readingWordWiseIncludeUnhighlightedCollocations: boolean;
  collocationDisplayLevel: CollocationDisplayLevel;
  activeWordbookWords?: string[];
  podcastSpeed: number;
  podcastProxyPlaybackEnabled?: boolean;
  podcastKeymapMode?: "standard" | "vim";
  focusListeningQuickMarkEnabled?: boolean;
  unclearMarkAutoReplayCount?: number;
  unclearMarkRevealContextOnFinalReplay?: boolean;
  focusListeningTranscriptRevealOnDemand?: boolean;
  backendOverrideEnabled?: boolean;
  backendBaseUrl?: string;
  transcriptionRemoteUrl?: string;
  enabledDictionarySourceIds?: string[];
  contextualLookupMaxTurns?: number;
  desktopContentDownloadDir?: string;
}

interface DesktopRuntimeInfo {
  platform: string;
  appVersion: string;
  desktopRuntimeMode?: "unset" | "cloud" | "local-only" | "self-hosted";
  cloudSyncEnabled?: boolean;
  localMergeRequired?: boolean;
  recoveryFallback?: boolean;
  backendMode: string;
  backendBaseUrl: string;
  backendIsLocal: boolean;
  contentRoot?: string;
  dictionaryMode: "external" | "managed" | "sidecar" | "off";
  dictionaryBaseUrl: string;
  dictionaryIsLocal: boolean;
  appUrl: string;
  logPath: string;
}

const ACTIVE_DICTIONARY_IMPORT_STATUSES = new Set([
  "queued",
  "running",
  "cancelling",
]);

const DESKTOP_PROVIDER_ROWS: Array<{
  domain: DesktopProviderDomain;
  labelKey: MessageKey;
  descriptionKey: MessageKey;
  endpointPlaceholder: string;
}> = [
  {
    domain: "ai",
    labelKey: "settings:web.desktop.providers.domains.ai.label",
    descriptionKey: "settings:web.desktop.providers.domains.ai.description",
    endpointPlaceholder: "http://127.0.0.1:11434",
  },
  {
    domain: "voice",
    labelKey: "settings:web.desktop.providers.domains.voice.label",
    descriptionKey: "settings:web.desktop.providers.domains.voice.description",
    endpointPlaceholder: "ws://127.0.0.1:8765",
  },
  {
    domain: "ocr",
    labelKey: "settings:web.desktop.providers.domains.ocr.label",
    descriptionKey: "settings:web.desktop.providers.domains.ocr.description",
    endpointPlaceholder: "http://127.0.0.1:9001",
  },
  {
    domain: "transcription",
    labelKey: "settings:web.desktop.providers.domains.transcription.label",
    descriptionKey:
      "settings:web.desktop.providers.domains.transcription.description",
    endpointPlaceholder: "http://127.0.0.1:9000/api/transcribe",
  },
  {
    domain: "realtime_caption",
    labelKey: "settings:web.desktop.providers.domains.realtimeCaption.label",
    descriptionKey:
      "settings:web.desktop.providers.domains.realtimeCaption.description",
    endpointPlaceholder: "ws://127.0.0.1:8001/v1/realtime",
  },
];

const DESKTOP_PROVIDER_MODE_OPTIONS: DesktopProviderMode[] = [
  "disabled",
  "local",
  "remote",
];

const isQueryableDictionarySource = (source: DictionarySourceSummary) =>
  source.status === "ready" && source.capabilities.includes("entry");

const createDefaultDesktopSettingsSnapshot = (
  desktopInfo: DesktopRuntimeInfo | null,
): DesktopSettingsSnapshot => ({
  desktopRuntimeMode: desktopInfo?.desktopRuntimeMode || "unset",
  backendBaseUrl: desktopInfo?.backendBaseUrl || "",
  backendOverrideEnabled: false,
  cloudSyncEnabled: desktopInfo?.cloudSyncEnabled ?? false,
  localMergeRequired: desktopInfo?.localMergeRequired ?? false,
  dictionaryArtifactDir: "",
  providerSettings: {},
});

const isLoopbackHttpOrigin = (rawUrl: string): boolean => {
  if (!rawUrl.trim()) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (hostname === "localhost" ||
        hostname === "127.0.0.1" ||
        hostname === "::1")
    );
  } catch {
    return false;
  }
};

const getActiveApiOrigin = (): string => {
  const authBaseUrl = getAuthBaseUrl().trim();
  if (authBaseUrl) {
    return authBaseUrl;
  }
  return resolveBackendOrigin();
};

const areBackendOriginsEqual = (left: string, right: string): boolean => {
  try {
    return normalizeBackendOrigin(left) === normalizeBackendOrigin(right);
  } catch {
    return false;
  }
};

const buildSafeEnvironmentInfo = (
  desktopInfo: DesktopRuntimeInfo | null,
  settings: WebSettings,
) => ({
  capturedAt: new Date().toISOString(),
  runtime: desktopInfo
    ? {
        isDesktop: true,
        platform: desktopInfo.platform,
        appVersion: desktopInfo.appVersion,
        desktopRuntimeMode: desktopInfo.desktopRuntimeMode || "unset",
        backendMode: desktopInfo.backendMode,
        backendBaseUrl: desktopInfo.backendBaseUrl,
        backendIsLocal: desktopInfo.backendIsLocal,
        dictionaryMode: desktopInfo.dictionaryMode,
        dictionaryBaseUrl: desktopInfo.dictionaryBaseUrl,
        dictionaryIsLocal: desktopInfo.dictionaryIsLocal,
        appUrl: desktopInfo.appUrl,
        contentRoot: desktopInfo.contentRoot || "",
        cloudSyncEnabled: desktopInfo.cloudSyncEnabled ?? false,
        localMergeRequired: desktopInfo.localMergeRequired ?? false,
        recoveryFallback: desktopInfo.recoveryFallback ?? false,
      }
    : {
        isDesktop: false,
      },
  webSettings: {
    activeApiOrigin: getActiveApiOrigin(),
    backendOverrideEnabled: settings.backendOverrideEnabled ?? false,
    backendBaseUrl: settings.backendBaseUrl || "",
    transcriptionRemoteUrlConfigured: Boolean(
      settings.transcriptionRemoteUrl?.trim(),
    ),
  },
});

const normalizeDesktopProviderConfig = (
  config: Partial<DesktopProviderConfig> = {},
): DesktopProviderConfig => {
  const mode = DESKTOP_PROVIDER_MODE_OPTIONS.includes(config.mode || "disabled")
    ? config.mode || "disabled"
    : "disabled";
  const provider =
    typeof config.provider === "string" ? config.provider.trim() : "";
  const endpointUrl =
    typeof config.endpointUrl === "string" ? config.endpointUrl.trim() : "";
  return {
    mode,
    provider,
    endpointUrl,
    configured: mode !== "disabled" && Boolean(provider || endpointUrl),
  };
};

const getDesktopProviderConfig = (
  snapshot: DesktopSettingsSnapshot | null,
  domain: DesktopProviderDomain,
): DesktopProviderConfig =>
  normalizeDesktopProviderConfig(snapshot?.providerSettings?.[domain]);

const areDesktopProviderConfigsEqual = (
  left: DesktopProviderConfig,
  right: DesktopProviderConfig,
): boolean =>
  left.mode === right.mode &&
  left.provider === right.provider &&
  left.endpointUrl === right.endpointUrl &&
  left.configured === right.configured;

type DesktopProviderTextField = "provider" | "endpointUrl";

const createUnavailableDictionaryImportCapabilities = (
  message: string,
): LocalDictionaryImportCapabilitiesResponse => ({
  enabled: false,
  available: false,
  mode: "server-side",
  profile: "unknown",
  reason_code: "request_failed",
  message,
  allowed_roots_configured: false,
  allowed_roots: [],
  root_statuses: [],
  can_scan_server_paths: false,
  can_build_runtime_artifacts: false,
  artifact_dir: "",
  output_root: "",
  work_dir: "",
  output_root_writable: false,
  work_dir_writable: false,
  max_concurrent_jobs: 0,
});

type DictionarySourceListMode = "mobile" | "desktop";

interface SortableDictionarySourceRowProps {
  source: DictionarySourceSummary;
  enabled: boolean;
  lockedOn: boolean;
  queryable: boolean;
  rowMode: DictionarySourceListMode;
  activeDictionarySourceCount: number;
  draggingSourceId: string | null;
  onToggle: (sourceId: string, nextEnabled: boolean) => void;
}

const SortableDictionarySourceRow = ({
  source,
  enabled,
  lockedOn,
  queryable,
  rowMode,
  activeDictionarySourceCount,
  draggingSourceId,
  onToggle,
}: SortableDictionarySourceRowProps) => {
  const { formatter, t } = useI18n();
  const canReorder = enabled && activeDictionarySourceCount > 1;
  const rowInteractionDisabled = !queryable || lockedOn;
  const rowVisuallyDisabled = !queryable;
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: source.source_id, disabled: !canReorder });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 1 : undefined,
  };
  const handleProps = canReorder ? { ...attributes, ...listeners } : {};
  const rowDisabledClass =
    isDragging || draggingSourceId === source.source_id
      ? "opacity-70"
      : rowVisuallyDisabled
        ? rowMode === "desktop"
          ? "opacity-50"
          : "opacity-55"
        : "";

  if (rowMode === "mobile") {
    return (
      <div
        ref={setNodeRef}
        style={style}
        className={`flex items-start gap-2 bg-surface-card px-3 py-3 hover:bg-surface-raisedHover ${rowDisabledClass}`}
      >
        <button
          type="button"
          ref={setActivatorNodeRef}
          aria-label={t("settings:web.dictionary.source.reorder", {
            name: source.display_name,
          })}
          disabled={!canReorder}
          className="inline-flex h-10 w-8 shrink-0 touch-none cursor-grab items-center justify-center rounded-lg text-text-muted transition hover:bg-surface-cardHover hover:text-text-secondary active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-35"
          title={t("settings:web.dictionary.source.dragToReorder")}
          {...handleProps}
        >
          <GripVertical className="h-4 w-4" />
        </button>
        <button
          type="button"
          role="checkbox"
          aria-description={t("dictionary:sources.online")}
          aria-checked={enabled}
          aria-disabled={rowInteractionDisabled}
          aria-label={t("settings:web.dictionary.source.label", {
            name: source.display_name,
          })}
          onClick={() => onToggle(source.source_id, !enabled)}
          disabled={!queryable}
          className={`flex min-w-0 flex-1 items-start justify-between gap-3 text-start ${
            rowInteractionDisabled ? "cursor-not-allowed" : "cursor-pointer"
          }`}
        >
          <span className="min-w-0 flex-1">
            <span className="flex items-start gap-2">
              <span className="flex h-5 shrink-0 items-center">
                <Cloud
                  aria-hidden="true"
                  className="h-3.5 w-3.5 text-text-muted"
                />
              </span>
              <span className="break-words text-sm font-medium text-text-primary">
                {source.display_name}
              </span>
            </span>
            <span className="mt-1 block text-xs text-text-muted">
              {source.kind}
              {typeof source.entry_count === "number"
                ? ` - ${t("settings:web.dictionary.source.entries", {
                    count: source.entry_count,
                    formattedCount: formatter.formatNumber(source.entry_count),
                  })}`
                : ""}
            </span>
          </span>
          <span
            aria-hidden="true"
            className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border transition-colors ${
              enabled
                ? "border-text-primary bg-text-primary text-text-inverse"
                : "border-border-default bg-surface-card text-transparent"
            } ${rowVisuallyDisabled ? "opacity-60" : ""}`}
          >
            {enabled ? <Check className="h-4 w-4" /> : null}
          </span>
        </button>
        <span aria-hidden="true" className="h-10 w-10 shrink-0" />
      </div>
    );
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`flex w-full items-center gap-2 bg-surface-card px-3 py-2.5 transition-colors ${
        queryable && !lockedOn ? "hover:bg-surface-raisedHover" : ""
      } ${rowDisabledClass}`}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        aria-label={t("settings:web.dictionary.source.reorder", {
          name: source.display_name,
        })}
        disabled={!canReorder}
        className="inline-flex h-10 w-8 shrink-0 touch-none cursor-grab items-center justify-center rounded-lg text-text-muted transition hover:bg-surface-raisedHover hover:text-text-secondary active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-35"
        title={t("settings:web.dictionary.source.dragToReorder")}
        {...handleProps}
      >
        <GripVertical className="h-4 w-4" />
      </button>
      <button
        type="button"
        role="checkbox"
        aria-checked={enabled}
        aria-disabled={rowInteractionDisabled}
        aria-label={t("settings:web.dictionary.source.label", {
          name: source.display_name,
        })}
        onClick={() => onToggle(source.source_id, !enabled)}
        disabled={!queryable}
        title={
          lockedOn
            ? t("settings:web.dictionary.source.mustStayActive")
            : queryable
              ? enabled
                ? t("settings:web.dictionary.source.turnOff")
                : t("settings:web.dictionary.source.turnOn")
              : t("settings:web.dictionary.source.notReady")
        }
        className={`flex min-w-0 flex-1 items-center gap-3 rounded-md text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/50 ${
          queryable && !lockedOn ? "cursor-pointer" : "cursor-not-allowed"
        }`}
      >
        <div className="min-w-0 flex-1 px-1 py-1">
          <div className="truncate text-sm text-text-primary">
            {source.display_name}
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-2 gap-y-1 text-xs text-text-muted">
            <span>{source.source_id}</span>
            <span>{source.kind}</span>
            <span>{source.status}</span>
            {typeof source.entry_count === "number" ? (
              <span>
                {t("settings:web.dictionary.source.entries", {
                  count: source.entry_count,
                  formattedCount: formatter.formatNumber(source.entry_count),
                })}
              </span>
            ) : null}
          </div>
        </div>
        <span
          aria-hidden="true"
          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border transition-colors ${
            enabled
              ? "border-text-primary bg-text-primary text-text-inverse"
              : "border-border-default bg-surface-card text-transparent"
          } ${rowVisuallyDisabled ? "opacity-60" : ""}`}
        >
          {enabled ? <Check className="h-4 w-4" /> : null}
        </span>
      </button>
    </div>
  );
};

// --- Main Page ---

const SettingsPage = () => {
  const { formatMessage, formatter, t } = useI18n();
  const { key: historyKey } = useLocation();
  const { isAuthenticated, revalidateUserProfile } = useAuth();
  const desktopRuntime = useOptionalDesktopRuntime();
  const toast = useOptionalToast();
  const betaOptInAvailable = useBetaOptInAvailable();
  const podcastAudioRelayAllowed = usePodcastAudioRelayAllowed();
  const profileRevalidationStartedRef = useRef(false);
  const [desktopInfoLoading, setDesktopInfoLoading] = useState(true);
  const [desktopInfo, setDesktopInfo] = useState<DesktopRuntimeInfo | null>(
    null,
  );
  const [desktopSettingsSnapshot, setDesktopSettingsSnapshot] =
    useState<DesktopSettingsSnapshot | null>(null);
  const [desktopActionMessage, setDesktopActionMessage] =
    useState<MessageDescriptor | null>(null);
  const [desktopLogsOpening, setDesktopLogsOpening] = useState(false);
  const [environmentCopyStatus, setEnvironmentCopyStatus] = useState<
    "idle" | "copied" | "failed"
  >("idle");
  const [providerSettingsSaving, setProviderSettingsSaving] = useState(false);
  const [localBackupPreview, setLocalBackupPreview] =
    useState<DesktopLocalBackupPayload | null>(null);
  const [localBackupLoading, setLocalBackupLoading] = useState(false);
  const [localBackupExportBusy, setLocalBackupExportBusy] = useState(false);
  const wordbookRecords = useLocalWordbooks();
  const wordbooks = wordbookRecords.data?.items ?? [];
  const [wordbookMessage, setWordbookMessage] =
    useState<MessageDescriptor | null>(null);
  const [wordbookBusy, setWordbookBusy] = useState(false);
  const [wordbookImportBusy, setWordbookImportBusy] = useState(false);
  const [wordbookRefreshBusy, setWordbookRefreshBusy] = useState(false);
  const wordbookListReady =
    wordbooks.length > 0 || wordbookRecords.coverage === "complete";
  const wordbookListState = wordbookListReady
    ? "ready"
    : wordbookRefreshBusy ||
        wordbookRecords.isLoading ||
        wordbookRecords.refreshStatus === "running"
      ? "loading"
      : "unavailable";
  const [wordbookDeleteBusy, setWordbookDeleteBusy] = useState(false);
  const [wordbookDeleteTarget, setWordbookDeleteTarget] =
    useState<WordbookSummary | null>(null);
  const dictionarySourceQuery = useLocalSnapshotQuery({
    feature: "saved-results",
    cache: getWebClientCache(),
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
  const [dictionaryMessage, setDictionaryMessage] =
    useState<MessageDescriptor | null>(null);
  const [dictionaryImportCapabilities, setDictionaryImportCapabilities] =
    useState<LocalDictionaryImportCapabilitiesResponse | null>(null);
  const [
    dictionaryImportCapabilityLoading,
    setDictionaryImportCapabilityLoading,
  ] = useState(false);
  const [dictionaryImportRoot, setDictionaryImportRoot] = useState("");
  const [dictionaryImportPlan, setDictionaryImportPlan] =
    useState<LocalDictionaryImportPlanResponse | null>(null);
  const [selectedImportSourceIds, setSelectedImportSourceIds] = useState<
    string[]
  >([]);
  const [dictionaryImportJobs, setDictionaryImportJobs] = useState<
    LocalDictionaryImportJobResponse[]
  >([]);
  const [dictionaryImportBusy, setDictionaryImportBusy] = useState(false);
  const [dictionaryImportMessage, setDictionaryImportMessage] =
    useState<MessageDescriptor | null>(null);
  const environmentCopyResetTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const persistedDesktopSettingsSnapshotRef =
    useRef<DesktopSettingsSnapshot | null>(null);
  const {
    state: { settings },
    actions: { updateSetting },
  } = useGlobalState() as {
    state: { settings: WebSettings };
    actions: { updateSetting: (key: string, value: unknown) => void };
  };

  const SPEED_OPTIONS: number[] = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const KEYMAP_OPTIONS: Array<"standard" | "vim"> = ["standard", "vim"];
  const REPLAY_COUNT_OPTIONS: number[] = [0, 1, 2, 3, 4, 5];
  const CONTEXTUAL_LOOKUP_TURN_OPTIONS: number[] = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
  ];
  const getLanguageOptionLabel = (value: number | string) => {
    if (value === "system") return t("settings:language.options.system");
    return isSupportedUiLocale(value)
      ? t(UI_LOCALE_NAME_MESSAGE_KEYS[value])
      : String(value);
  };
  const getThemeLabel = (value: number | string) => {
    if (value === "system") return t("settings:theme.system");
    return value === "dark"
      ? t("settings:theme.dark")
      : t("settings:theme.light");
  };
  const getCollocationDisplayLevelLabel = (value: number | string) => {
    if (value === "basic") return t("settings:learning.collocation.basic");
    if (value === "full") return t("settings:learning.collocation.full");
    return t("settings:learning.collocation.core");
  };
  const getKeymapLabel = (value: number | string) =>
    value === "vim"
      ? t("settings:learning.shortcut.vim")
      : t("settings:learning.shortcut.standard");
  const getSpeedLabel = (value: number | string) =>
    t("settings:preferences.speedValue", {
      speed:
        typeof value === "number"
          ? formatter.formatNumber(value, { maximumFractionDigits: 2 })
          : value,
    });
  const getProviderModeLabel = (mode: DesktopProviderMode) => {
    if (mode === "local") {
      return t("settings:web.desktop.providers.modes.local");
    }
    if (mode === "remote") {
      return t("settings:web.desktop.providers.modes.remote");
    }
    return t("settings:web.desktop.providers.modes.disabled");
  };
  const getDesktopServiceModeLabel = (mode: string) => {
    if (mode === "sidecar") {
      return t("settings:web.desktop.serviceModes.sidecar");
    }
    if (mode === "managed") {
      return t("settings:web.desktop.serviceModes.managed");
    }
    if (mode === "external") {
      return t("settings:web.desktop.serviceModes.external");
    }
    if (mode === "off") {
      return t("settings:web.desktop.serviceModes.off");
    }
    return t("settings:web.desktop.serviceModes.unknown");
  };
  const resolveSettingsActionFailure = (
    failure: unknown,
    operation: string,
    messageId: MessageKey,
  ) =>
    resolveWebActionFailure(
      failure,
      {
        title: t("settings:web.actionFailure.title"),
        message: t(messageId),
        titleDescriptor: describeMessage("settings:web.actionFailure.title"),
        messageDescriptor: describeMessage(messageId),
      },
      { operation },
    ).messageDescriptor;

  useEffect(() => {
    if (profileRevalidationStartedRef.current) {
      return;
    }
    profileRevalidationStartedRef.current = true;
    void revalidateUserProfile();
  }, [revalidateUserProfile]);

  useEffect(() => {
    return () => {
      if (environmentCopyResetTimerRef.current) {
        clearTimeout(environmentCopyResetTimerRef.current);
      }
    };
  }, []);

  const getReplayCountLabel = (value: number | string) => {
    const count =
      typeof value === "number" ? value : Number.parseInt(String(value), 10);
    if (!Number.isFinite(count) || count <= 0) {
      return t("settings:learning.replayOff");
    }
    return t("settings:learning.totalPlays", { count });
  };
  const {
    data: {
      activeSourceIds: activeDictionarySourceIds,
      orderedSources: orderedDictionarySources,
      readySources: readyDictionarySources,
    },
    actions: {
      moveSourceTo: moveDictionarySourceTo,
      setSourceEnabled: setDictionarySourceEnabled,
    },
  } = useDictionarySourceSelection({
    sources: dictionarySources,
    configuredSourceIds:
      settings.enabledDictionarySourceSelectionExplicit ||
      settings.enabledDictionarySourceIds?.length
        ? settings.enabledDictionarySourceIds
        : undefined,
    updateSelection: (sourceIds) =>
      updateSetting("enabledDictionarySourceIds", sourceIds),
  });
  const dictionaryUnavailable = dictionaryRuntimeState
    ? dictionaryRuntimeState !== "ready"
    : readyDictionarySources.length === 0;
  const dictionaryImportAvailable =
    dictionaryImportCapabilities?.available === true;
  const activeDictionaryImportJobs = dictionaryImportJobs.filter((job) =>
    ACTIVE_DICTIONARY_IMPORT_STATUSES.has(job.status),
  );
  const isDesktopApp = Boolean(desktopInfo);
  const desktopLocalOnlyMode = desktopInfo?.desktopRuntimeMode === "local-only";
  const showLiveAssistantSetting =
    import.meta.env.DEV &&
    isAuthenticated &&
    !desktopRuntime?.loading &&
    (desktopRuntime?.desktopRuntimeMode ?? desktopInfo?.desktopRuntimeMode) !==
      "local-only" &&
    isLocalAssistantOrigin(resolveBackendOrigin());
  const desktopBackendIsLocal = desktopInfo?.backendIsLocal === true;
  const activeApiOrigin = getActiveApiOrigin();
  const activeApiIsLocal = isLoopbackHttpOrigin(activeApiOrigin);
  const canUseDesktopLocalApi = desktopBackendIsLocal && activeApiIsLocal;
  const canUseDesktopLocalBackup =
    isDesktopApp && desktopLocalOnlyMode && canUseDesktopLocalApi;
  const desktopBackendIsManaged =
    desktopInfo?.backendMode === "managed" ||
    desktopInfo?.backendMode === "sidecar";
  const activeApiUsesManagedLocalBackend =
    desktopBackendIsManaged &&
    desktopBackendIsLocal &&
    activeApiIsLocal &&
    areBackendOriginsEqual(activeApiOrigin, desktopInfo?.backendBaseUrl || "");
  const canConfigureDesktopLocalProviders =
    isDesktopApp && desktopLocalOnlyMode && activeApiUsesManagedLocalBackend;
  const desktopDictionaryIsLocal = desktopInfo?.dictionaryIsLocal === true;
  const canConfigureDesktopDictionaryArtifacts =
    isDesktopApp && desktopDictionaryIsLocal;
  const shouldProbeLocalDictionaryImportService =
    isDesktopApp && canUseDesktopLocalApi && desktopDictionaryIsLocal;
  const canUseLocalDictionaryImportService =
    dictionaryImportAvailable && shouldProbeLocalDictionaryImportService;
  const canUseDesktopLocalDictionaryImport = canUseLocalDictionaryImportService;
  const canUseServerDictionaryImport =
    dictionaryImportAvailable && !canUseDesktopLocalDictionaryImport;
  const canShowDictionaryImportBuilder =
    canUseDesktopLocalDictionaryImport || canUseServerDictionaryImport;
  const dictionaryImportRootPlaceholder = canUseDesktopLocalDictionaryImport
    ? t("settings:web.dictionary.import.localRootPlaceholder")
    : t("settings:web.dictionary.import.serverRootPlaceholder");
  const dictionaryImportRowTitle = canUseDesktopLocalDictionaryImport
    ? t("settings:web.dictionary.import.localTitle")
    : canUseServerDictionaryImport
      ? t("settings:web.dictionary.import.serverTitle")
      : t("settings:web.dictionary.import.customTitle");
  const dictionaryImportRowDescription = canUseDesktopLocalDictionaryImport
    ? t("settings:web.dictionary.import.localDescription")
    : canUseServerDictionaryImport
      ? t("settings:web.dictionary.import.serverDescription")
      : t("settings:web.dictionary.import.customDescription");
  const dictionaryImportUnavailableDescriptor = dictionaryImportCapabilities
    ? describeMessage("settings:web.dictionary.import.unavailable")
    : describeMessage("settings:web.dictionary.import.notChecked");
  const dictionaryImportUnavailableMessage = formatMessage(
    dictionaryImportUnavailableDescriptor,
  );
  const desktopDictionaryArtifactDir =
    typeof desktopSettingsSnapshot?.dictionaryArtifactDir === "string"
      ? desktopSettingsSnapshot.dictionaryArtifactDir.trim()
      : "";
  const localBackupSummaryItems = localBackupPreview
    ? [
        {
          label: t("settings:web.desktop.backup.pendingChanges"),
          value: formatter.formatNumber(
            localBackupPreview.mergePreview.pendingMutationCount,
          ),
        },
        {
          label: t("settings:web.desktop.backup.mergeableMetadata"),
          value: formatter.formatNumber(
            localBackupPreview.mergePreview.metadataOnly.count,
          ),
        },
        {
          label: t("settings:web.desktop.backup.localOnlyMedia"),
          value: formatter.formatNumber(
            localBackupPreview.mergePreview.localOnly.count,
          ),
        },
        {
          label: t("settings:web.desktop.backup.conflicts"),
          value: formatter.formatNumber(
            localBackupPreview.mergePreview.conflictCount,
          ),
        },
        {
          label: t("settings:web.desktop.backup.mediaExcluded"),
          value: t("settings:web.desktop.backup.mediaValue", {
            count: formatter.formatNumber(
              localBackupPreview.excludedMedia.resourceCount,
            ),
            size: formatter.formatFileSize(
              localBackupPreview.excludedMedia.bytes,
            ),
          }),
        },
      ]
    : [];

  const openDesignSystemStorybook = () => {
    window.open("http://localhost:6006", "_blank", "noopener,noreferrer");
  };

  const syncActiveWordsToGlobal = async (
    isCurrent = authService.captureRuntimeGuard(),
  ) => {
    const activeEntries = await getActiveWordbookEntries();
    if (!isCurrent()) return;
    const nextWords = Array.isArray(activeEntries.snapshot?.words)
      ? activeEntries.snapshot.words
      : [];
    const nextPhrases = Array.isArray(activeEntries.snapshot?.phrases)
      ? activeEntries.snapshot.phrases
      : [];
    updateSetting("activeWordbookWords", nextWords);
    updateSetting("activeWordbookPhrases", nextPhrases);
  };

  const refreshWordbooks = async (
    isCurrent = authService.captureRuntimeGuard(),
  ) => {
    await getWordbooks();
    if (!isCurrent()) return;
    const result = await wordbookRecords.reread();
    if (result.error) throw result.error;
  };

  const handleRefreshWordbooks = async () => {
    setWordbookRefreshBusy(true);
    setWordbookMessage(null);
    try {
      const result = await wordbookRecords.refresh();
      if (result.error) throw result.error;
    } catch (error) {
      const message = resolveSettingsActionFailure(
        error,
        "settings.wordbooks.refresh",
        "settings:wordbooks.refreshError",
      );
      if (wordbookListReady) toast?.addToast(formatMessage(message), "warning");
    } finally {
      setWordbookRefreshBusy(false);
    }
  };

  const refreshDictionarySources = async () => {
    setDictionaryMessage(null);
    const result = await dictionarySourceQuery.refetch();
    if (result.isError) {
      reportWebActionFailure(result.error, {
        operation: "settings.dictionary_sources.load",
        severity: "warning",
      });
    }
  };

  const refreshDictionaryImportCapabilities = async () => {
    setDictionaryImportCapabilityLoading(true);
    try {
      if (shouldProbeLocalDictionaryImportService) {
        const capabilities = await dictionaryApi.getLocalImportCapabilities();
        setDictionaryImportCapabilities(capabilities);
        return capabilities;
      }

      const capabilities = await dictionaryApi.getLocalImportCapabilities();
      setDictionaryImportCapabilities(capabilities);
      return capabilities;
    } catch (error) {
      const message = resolveSettingsActionFailure(
        error,
        "settings.dictionary_import.capability",
        "settings:web.dictionary.import.capabilityError",
      );
      const unavailable = createUnavailableDictionaryImportCapabilities(
        formatMessage(message),
      );
      setDictionaryImportCapabilities(unavailable);
      return unavailable;
    } finally {
      setDictionaryImportCapabilityLoading(false);
    }
  };

  const refreshDictionaryImportJobs = async (
    options: { silent?: boolean } = {},
  ) => {
    if (!options.silent) {
      setDictionaryImportBusy(true);
    }
    try {
      const jobs = await dictionaryApi.listLocalImportJobs();
      setDictionaryImportJobs(Array.isArray(jobs) ? jobs : []);
      if (!options.silent) {
        setDictionaryImportMessage(
          jobs.length > 0
            ? describeMessage("settings:web.dictionary.import.jobsLoaded", {
                count: jobs.length,
              })
            : describeMessage("settings:web.dictionary.import.noJobs"),
        );
      }
    } catch (error) {
      if (!options.silent) {
        setDictionaryImportMessage(
          resolveSettingsActionFailure(
            error,
            "settings.dictionary_import.jobs.load",
            "settings:web.dictionary.import.jobsLoadError",
          ),
        );
      } else {
        reportWebActionFailure(error, {
          operation: "settings.dictionary_import.jobs.poll",
          severity: "warning",
        });
      }
    } finally {
      if (!options.silent) {
        setDictionaryImportBusy(false);
      }
    }
  };

  const handleChooseDictionaryImportRoot = async () => {
    if (!canUseDesktopLocalDictionaryImport) {
      setDictionaryImportMessage(
        describeMessage("settings:web.dictionary.import.localFolderOnly"),
      );
      return;
    }
    const selected = await pickDesktopDirectory(
      t("settings:web.dictionary.import.chooseFolder"),
    );
    if (!selected) {
      return;
    }
    setDictionaryImportRoot(selected);
    setDictionaryImportPlan(null);
    setSelectedImportSourceIds([]);
    setDictionaryImportMessage(
      describeMessage("settings:web.dictionary.import.folderSelected"),
    );
  };

  const handlePlanDictionaryImport = async () => {
    if (!canShowDictionaryImportBuilder) {
      setDictionaryImportMessage(dictionaryImportUnavailableDescriptor);
      return;
    }
    setDictionaryImportBusy(true);
    setDictionaryImportMessage(null);
    try {
      const trimmedRoot = dictionaryImportRoot.trim();
      const plan = await dictionaryApi.planLocalImport({
        roots: trimmedRoot ? [trimmedRoot] : undefined,
      });
      const sources = Array.isArray(plan.sources) ? plan.sources : [];
      setDictionaryImportPlan(plan);
      setSelectedImportSourceIds(sources.map((source) => source.source_id));
      const issueCount = Number(plan.validation?.issue_count || 0);
      const sourceCount = Number(plan.summary?.source_count || sources.length);
      setDictionaryImportMessage(
        issueCount > 0
          ? describeMessage("settings:web.dictionary.import.blockingIssues", {
              count: issueCount,
            })
          : describeMessage("settings:web.dictionary.import.sourcesFound", {
              count: sourceCount,
            }),
      );
    } catch (error) {
      setDictionaryImportPlan(null);
      setSelectedImportSourceIds([]);
      setDictionaryImportMessage(
        resolveSettingsActionFailure(
          error,
          "settings.dictionary_import.scan",
          "settings:web.dictionary.import.scanError",
        ),
      );
    } finally {
      setDictionaryImportBusy(false);
    }
  };

  const toggleImportPlanSource = (sourceId: string) => {
    setSelectedImportSourceIds((current) =>
      current.includes(sourceId)
        ? current.filter((item) => item !== sourceId)
        : [...current, sourceId],
    );
  };

  const handleStartDictionaryImportJob = async () => {
    if (!canShowDictionaryImportBuilder) {
      setDictionaryImportMessage(dictionaryImportUnavailableDescriptor);
      return;
    }
    if (selectedImportSourceIds.length === 0) {
      setDictionaryImportMessage(
        describeMessage("settings:web.dictionary.import.selectSource"),
      );
      return;
    }
    setDictionaryImportBusy(true);
    try {
      const trimmedRoot = dictionaryImportRoot.trim();
      const job = await dictionaryApi.startLocalImportJob({
        roots: trimmedRoot ? [trimmedRoot] : undefined,
        source_ids: selectedImportSourceIds,
        resource_policy: "mdd-under-limit",
        max_mdd_bytes: 50 * 1024 * 1024,
        write_registry: true,
        progress_every: 1000,
      });
      setDictionaryImportJobs((current) => [job, ...current]);
      setDictionaryImportMessage(
        describeMessage("settings:web.dictionary.import.buildStarted"),
      );
    } catch (error) {
      setDictionaryImportMessage(
        resolveSettingsActionFailure(
          error,
          "settings.dictionary_import.start",
          "settings:web.dictionary.import.startError",
        ),
      );
    } finally {
      setDictionaryImportBusy(false);
    }
  };

  const handleCancelDictionaryImportJob = async (jobId: string) => {
    setDictionaryImportBusy(true);
    try {
      const job = await dictionaryApi.cancelLocalImportJob(jobId);
      setDictionaryImportJobs((current) =>
        current.map((item) => (item.job_id === job.job_id ? job : item)),
      );
      setDictionaryImportMessage(
        describeMessage("settings:web.dictionary.import.cancelRequested"),
      );
    } catch (error) {
      setDictionaryImportMessage(
        resolveSettingsActionFailure(
          error,
          "settings.dictionary_import.cancel",
          "settings:web.dictionary.import.cancelError",
        ),
      );
    } finally {
      setDictionaryImportBusy(false);
    }
  };

  const handleRetryDictionaryImportJob = async (jobId: string) => {
    setDictionaryImportBusy(true);
    try {
      const job = await dictionaryApi.retryLocalImportJob(jobId);
      setDictionaryImportJobs((current) => [job, ...current]);
      setDictionaryImportMessage(
        describeMessage("settings:web.dictionary.import.rebuildStarted"),
      );
    } catch (error) {
      setDictionaryImportMessage(
        resolveSettingsActionFailure(
          error,
          "settings.dictionary_import.retry",
          "settings:web.dictionary.import.retryError",
        ),
      );
    } finally {
      setDictionaryImportBusy(false);
    }
  };

  const refreshDesktopLocalBackupPreview = async (
    options: { silent?: boolean } = {},
  ) => {
    if (!canUseDesktopLocalBackup) {
      setLocalBackupPreview(null);
      return;
    }

    setLocalBackupLoading(true);
    try {
      const payload = await getDesktopLocalBackupPayloadFromApi();
      setLocalBackupPreview(payload);
    } catch (error) {
      setLocalBackupPreview(null);
      if (!options.silent) {
        setDesktopActionMessage(
          resolveSettingsActionFailure(
            error,
            "settings.local_backup.preview",
            "settings:web.desktop.backup.previewError",
          ),
        );
      } else {
        reportWebActionFailure(error, {
          operation: "settings.local_backup.preview_silent",
          severity: "warning",
        });
      }
    } finally {
      setLocalBackupLoading(false);
    }
  };

  const handleExportDesktopLocalBackup = async () => {
    if (!canUseDesktopLocalBackup) {
      setDesktopActionMessage(
        describeMessage("settings:web.desktop.backup.onlyLocalMode"),
      );
      return;
    }

    setLocalBackupExportBusy(true);
    try {
      const payload = await getDesktopLocalBackupPayloadFromApi();
      const settingsSnapshot = await loadDesktopSettingsSnapshot();
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const exported = await saveBlobWithDesktopDialog({
        title: t("settings:web.desktop.backup.dialogTitle"),
        defaultFileName: `lumoralingo-local-backup-${timestamp}.json`,
        filters: [
          {
            name: t("settings:web.desktop.backup.jsonFiles"),
            extensions: ["json"],
          },
        ],
        blob: new Blob(
          [
            JSON.stringify(
              {
                ...payload,
                desktopSettings: settingsSnapshot ?? {},
              },
              null,
              2,
            ),
          ],
          { type: "application/json" },
        ),
      });
      if (exported) {
        setDesktopActionMessage(
          describeMessage("settings:web.desktop.backup.exported"),
        );
        void refreshDesktopLocalBackupPreview({ silent: true });
      } else {
        setDesktopActionMessage(
          describeMessage("settings:web.desktop.backup.canceled"),
        );
      }
    } catch (error) {
      setDesktopActionMessage(
        resolveSettingsActionFailure(
          error,
          "settings.local_backup.export",
          "settings:web.desktop.backup.exportError",
        ),
      );
    } finally {
      setLocalBackupExportBusy(false);
    }
  };

  const handleCopyEnvironmentInfo = async () => {
    if (environmentCopyResetTimerRef.current) {
      clearTimeout(environmentCopyResetTimerRef.current);
    }
    const text = JSON.stringify(
      buildSafeEnvironmentInfo(desktopInfo, settings),
      null,
      2,
    );
    try {
      const copiedWithDesktop = await writeDesktopClipboardText(text);
      if (!copiedWithDesktop) {
        await navigator.clipboard.writeText(text);
      }
      setEnvironmentCopyStatus("copied");
    } catch (error) {
      setEnvironmentCopyStatus("failed");
      resolveSettingsActionFailure(
        error,
        "settings.environment_info.copy",
        "settings:web.desktop.diagnostics.copyError",
      );
    }
    environmentCopyResetTimerRef.current = setTimeout(() => {
      setEnvironmentCopyStatus("idle");
    }, 2500);
  };

  const handleOpenDesktopLogs = async () => {
    setDesktopLogsOpening(true);
    try {
      const opened = await openDesktopLogDirectory();
      setDesktopActionMessage(
        describeMessage(
          opened
            ? "settings:web.desktop.logs.opened"
            : "settings:web.desktop.logs.openError",
        ),
      );
    } catch (error) {
      setDesktopActionMessage(
        resolveSettingsActionFailure(
          error,
          "settings.desktop_logs.open",
          "settings:web.desktop.logs.openError",
        ),
      );
    } finally {
      setDesktopLogsOpening(false);
    }
  };

  const handleExportDiagnosticsBundle = async () => {
    try {
      const exportedPath = await exportDesktopDiagnosticsBundle();
      setDesktopActionMessage(
        describeMessage(
          exportedPath
            ? "settings:web.desktop.diagnostics.exported"
            : "settings:web.desktop.diagnostics.notExported",
        ),
      );
    } catch (error) {
      setDesktopActionMessage(
        resolveSettingsActionFailure(
          error,
          "settings.diagnostics.export",
          "settings:web.desktop.diagnostics.exportError",
        ),
      );
    }
  };

  const buildDesktopProviderSettingsSnapshot = (
    domain: DesktopProviderDomain,
    patch: Partial<DesktopProviderConfig>,
  ): DesktopSettingsSnapshot => {
    const base =
      desktopSettingsSnapshot ||
      createDefaultDesktopSettingsSnapshot(desktopInfo);
    const current = getDesktopProviderConfig(base, domain);
    const nextConfig = normalizeDesktopProviderConfig({
      ...current,
      ...patch,
    });
    return {
      ...base,
      providerSettings: {
        ...(base.providerSettings || {}),
        [domain]: nextConfig,
      },
    };
  };

  const updateDesktopProviderDraft = (
    domain: DesktopProviderDomain,
    patch: Partial<DesktopProviderConfig>,
  ) => {
    setDesktopSettingsSnapshot((current) => {
      const base = current || createDefaultDesktopSettingsSnapshot(desktopInfo);
      const currentConfig = getDesktopProviderConfig(base, domain);
      return {
        ...base,
        providerSettings: {
          ...(base.providerSettings || {}),
          [domain]: normalizeDesktopProviderConfig({
            ...currentConfig,
            ...patch,
          }),
        },
      };
    });
  };

  const saveDesktopProviderConfig = async (
    domain: DesktopProviderDomain,
    patch: Partial<DesktopProviderConfig> = {},
    blurredField?: DesktopProviderTextField,
  ) => {
    if (!canConfigureDesktopLocalProviders) {
      setDesktopActionMessage(
        describeMessage("settings:web.desktop.providers.unavailable"),
      );
      return;
    }

    const nextSnapshot = buildDesktopProviderSettingsSnapshot(domain, patch);
    const nextConfig = getDesktopProviderConfig(nextSnapshot, domain);
    const persistedConfig = getDesktopProviderConfig(
      persistedDesktopSettingsSnapshotRef.current,
      domain,
    );
    const hasEffectiveChange = blurredField
      ? nextConfig[blurredField] !== persistedConfig[blurredField]
      : !areDesktopProviderConfigsEqual(nextConfig, persistedConfig);
    if (!hasEffectiveChange) {
      return;
    }

    setDesktopSettingsSnapshot(nextSnapshot);
    setProviderSettingsSaving(true);
    try {
      const committed = await patchDesktopSettingsSnapshot({
        providerSettings: { [domain]: nextConfig },
      });
      if (committed) {
        persistedDesktopSettingsSnapshotRef.current = committed;
        setDesktopSettingsSnapshot(committed);
      }
      setDesktopActionMessage(
        describeMessage(
          committed
            ? "settings:web.desktop.providers.saved"
            : "settings:web.desktop.providers.notSaved",
        ),
      );
    } catch (error) {
      setDesktopActionMessage(
        resolveSettingsActionFailure(
          error,
          "settings.local_provider.save",
          "settings:web.desktop.providers.saveError",
        ),
      );
    } finally {
      setProviderSettingsSaving(false);
    }
  };

  const saveDesktopDictionaryArtifactDir = async (directory: string) => {
    if (!canConfigureDesktopDictionaryArtifacts) {
      toast?.addToast(t("settings:web.dictionary.folderLocalOnly"), "warning");
      return;
    }

    try {
      const committed = await patchDesktopSettingsSnapshot({
        dictionaryArtifactDir: directory.trim(),
      });
      toast?.addToast(
        committed
          ? t("settings:web.dictionary.folderSaved")
          : t("settings:web.dictionary.folderNotSaved"),
        committed ? "success" : "error",
      );
      if (committed) {
        persistedDesktopSettingsSnapshotRef.current = committed;
        setDesktopSettingsSnapshot(committed);
        void refreshDictionarySources();
        void refreshDictionaryImportCapabilities();
      }
    } catch (error) {
      const message = resolveSettingsActionFailure(
        error,
        "settings.dictionary_artifacts.save",
        "settings:web.dictionary.folderSaveError",
      );
      toast?.addToast(formatMessage(message), "error");
    }
  };

  const handleChooseDictionaryArtifactDir = async () => {
    if (!canConfigureDesktopDictionaryArtifacts) {
      toast?.addToast(t("settings:web.dictionary.folderLocalOnly"), "warning");
      return;
    }
    try {
      const selected = await pickDesktopDirectory(
        t("settings:web.dictionary.chooseProcessedFolder"),
      );
      if (selected) await saveDesktopDictionaryArtifactDir(selected);
    } catch (error) {
      const message = resolveSettingsActionFailure(
        error,
        "settings.dictionary_artifacts.choose_folder",
        "settings:web.dictionary.folderSaveError",
      );
      toast?.addToast(formatMessage(message), "error");
    }
  };

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const [runtimeInfo, settingsSnapshot] = await Promise.all([
          getDesktopRuntimeInfo(),
          loadDesktopSettingsSnapshot(),
        ]);
        if (!cancelled && runtimeInfo) {
          setDesktopInfo(runtimeInfo);
        }
        if (!cancelled) {
          persistedDesktopSettingsSnapshotRef.current = settingsSnapshot;
          setDesktopSettingsSnapshot(settingsSnapshot);
        }
      } finally {
        if (!cancelled) {
          setDesktopInfoLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!canUseDesktopLocalBackup) {
      setLocalBackupPreview(null);
      setLocalBackupLoading(false);
      return;
    }

    let cancelled = false;
    setLocalBackupLoading(true);

    (async () => {
      try {
        const payload = await getDesktopLocalBackupPayloadFromApi();
        if (!cancelled) {
          setLocalBackupPreview(payload);
        }
      } catch {
        if (!cancelled) {
          setLocalBackupPreview(null);
        }
      } finally {
        if (!cancelled) {
          setLocalBackupLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [canUseDesktopLocalBackup]);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        await refreshWordbooks();
        await syncActiveWordsToGlobal();
      } catch (error) {
        if (!cancelled) {
          reportWebActionFailure(error, {
            operation: "settings.wordbooks.load",
            severity: "warning",
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void refreshDictionaryImportCapabilities();
    // Import capability is checked once on settings load.
  }, [shouldProbeLocalDictionaryImportService]);

  useEffect(() => {
    if (!dictionaryImportAvailable) {
      setDictionaryImportJobs([]);
      return;
    }

    void refreshDictionaryImportJobs({ silent: true });
    // Build job discovery follows the service capability check.
  }, [dictionaryImportAvailable]);

  useEffect(() => {
    if (!dictionaryImportAvailable || activeDictionaryImportJobs.length === 0) {
      return;
    }

    const timer = window.setInterval(() => {
      void refreshDictionaryImportJobs({ silent: true });
    }, 1500);

    return () => window.clearInterval(timer);
  }, [activeDictionaryImportJobs.length]);

  useEffect(() => {
    if (!wordbookDeleteTarget) {
      return;
    }

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [wordbookDeleteTarget]);

  useEffect(() => {
    if (!wordbookDeleteTarget || wordbookBusy) {
      return;
    }

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setWordbookDeleteTarget(null);
      }
    };

    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [wordbookDeleteTarget, wordbookBusy]);

  const handleImportWordbookFile = async (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.currentTarget.value = "";
    if (!file) {
      return;
    }

    const isCurrent = authService.captureRuntimeGuard();
    setWordbookBusy(true);
    setWordbookImportBusy(true);
    setWordbookMessage(null);
    try {
      const result = await importWordbook(file);
      if (!isCurrent()) return;
      toast?.addToast(
        t("settings:wordbooks.importSummary", {
          duplicateCount: result.duplicate_count,
          importedCount: result.imported_count,
          name: result.item.name,
          skippedCount: result.skipped_count,
        }),
        "success",
      );

      try {
        await refreshWordbooks(isCurrent);
        if (isCurrent()) await syncActiveWordsToGlobal(isCurrent);
      } catch (error) {
        if (!isCurrent()) return;
        const warning = resolveSettingsActionFailure(
          error,
          "settings.wordbooks.refresh_after_import",
          "settings:wordbooks.refreshError",
        );
        toast?.addToast(formatMessage(warning), "warning");
      }
    } catch (error) {
      if (!isCurrent()) return;
      const failure = resolveSettingsActionFailure(
        error,
        "settings.wordbooks.import",
        "settings:web.wordbooks.importErrorMessage",
      );
      toast?.addToast(formatMessage(failure), "error");
    } finally {
      setWordbookImportBusy(false);
      setWordbookBusy(false);
    }
  };

  const handleToggleActiveWordbook = async (bookId: number) => {
    const current = wordbooks.find((book) => book.id === bookId);
    if (!current) return;

    setWordbookBusy(true);
    try {
      await setWordbookActive(bookId, current.lifetime_id, !current.is_active);
      await refreshWordbooks();
      await syncActiveWordsToGlobal();
      setWordbookMessage(null);
    } catch (error) {
      setWordbookMessage(
        resolveSettingsActionFailure(
          error,
          "settings.wordbooks.update_active",
          "settings:web.wordbooks.updateErrorMessage",
        ),
      );
    } finally {
      setWordbookBusy(false);
    }
  };

  const handleDeleteWordbook = async () => {
    if (!wordbookDeleteTarget) {
      return;
    }

    const target = wordbookDeleteTarget;
    setWordbookMessage(null);
    setWordbookBusy(true);
    setWordbookDeleteBusy(true);
    try {
      await deleteWordbook(target.id, target.lifetime_id);
      await refreshWordbooks();
      await syncActiveWordsToGlobal();
      setWordbookDeleteTarget(null);
    } catch (error) {
      setWordbookMessage(
        resolveSettingsActionFailure(
          error,
          "settings.wordbooks.delete",
          "settings:wordbooks.deleteErrorMessage",
        ),
      );
    } finally {
      setWordbookDeleteBusy(false);
      setWordbookBusy(false);
    }
  };

  const isMobileSettingsViewport = useIsMobileSettingsViewport();
  const [mobileSettingsGroup, setMobileSettingsGroup] =
    useState<MobileSettingsGroup | null>(null);
  const [draggingDictionarySourceId, setDraggingDictionarySourceId] = useState<
    string | null
  >(null);
  const isDesktopSettingsLayout = !isMobileSettingsViewport;
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const settingsContentRef = useRef<HTMLDivElement>(null);
  const [activeDesktopSection, setActiveDesktopSection] =
    useState<DesktopSettingsSectionId>("account");
  const [hasReachedDesktopAbout, setHasReachedDesktopAbout] = useState(false);
  const dictionarySortSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  useEffect(() => {
    if (!isMobileSettingsViewport) {
      setMobileSettingsGroup(null);
    }
  }, [isMobileSettingsViewport]);

  const activateDesktopSection = useCallback((id: DesktopSettingsSectionId) => {
    setActiveDesktopSection(id);
    if (id === "about") setHasReachedDesktopAbout(true);
  }, []);

  const jumpToDesktopSection = useCallback(
    (id: DesktopSettingsSectionId) => {
      const scrollContainer = scrollContainerRef.current;
      const target = Array.from(
        settingsContentRef.current?.querySelectorAll<HTMLElement>(
          "[data-settings-section]",
        ) ?? [],
      ).find((section) => section.dataset.settingsSection === id);
      if (!scrollContainer || !target) return;
      const top =
        scrollContainer.scrollTop +
        target.getBoundingClientRect().top -
        scrollContainer.getBoundingClientRect().top -
        24;
      scrollContainer.scrollTo({ top, behavior: "instant" });
      activateDesktopSection(id);
    },
    [activateDesktopSection],
  );

  useEffect(() => {
    if (!isDesktopSettingsLayout) return;
    const scrollContainer = scrollContainerRef.current;
    const content = settingsContentRef.current;
    if (!scrollContainer || !content) return;

    const sections = Array.from(
      content.querySelectorAll<HTMLElement>("[data-settings-section]"),
    );
    let frame = 0;
    const updateActiveSection = () => {
      frame = 0;
      if (!scrollContainer.clientHeight) return;
      if (!desktopInfoLoading && inlineAboutReturnKey === historyKey) {
        inlineAboutReturnKey = null;
        jumpToDesktopSection("about");
        return;
      }
      const anchor = scrollContainer.getBoundingClientRect().top + 32;
      let active = sections[0];
      for (const section of sections) {
        if (section.getBoundingClientRect().top <= anchor) active = section;
        else break;
      }
      if (
        scrollContainer.scrollHeight > scrollContainer.clientHeight &&
        scrollContainer.scrollHeight -
          scrollContainer.clientHeight -
          scrollContainer.scrollTop <=
          2
      ) {
        active = sections[sections.length - 1];
      }
      const id = active?.dataset.settingsSection as
        DesktopSettingsSectionId | undefined;
      if (id) activateDesktopSection(id);
    };
    const scheduleUpdate = () => {
      if (!frame) frame = window.requestAnimationFrame(updateActiveSection);
    };

    scrollContainer.addEventListener("scroll", scheduleUpdate, {
      passive: true,
    });
    window.addEventListener("resize", scheduleUpdate);
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(scheduleUpdate)
        : null;
    observer?.observe(content);
    scheduleUpdate();
    return () => {
      scrollContainer.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      observer?.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [
    activateDesktopSection,
    desktopInfoLoading,
    historyKey,
    isDesktopSettingsLayout,
    jumpToDesktopSection,
  ]);

  const showSettingsGroup = (group: MobileSettingsGroup) =>
    isDesktopSettingsLayout || mobileSettingsGroup === group;
  const showLearningSection =
    isDesktopSettingsLayout ||
    mobileSettingsGroup === "learning" ||
    mobileSettingsGroup === "wordbooks" ||
    mobileSettingsGroup === "dictionaries";
  const showLearningRows =
    isDesktopSettingsLayout || mobileSettingsGroup === "learning";
  const speechProviders = useSpeechSynthesisProviders({
    cache: getWebClientCache(),
    enabled:
      showLearningRows && settings.lookupPronunciationSource === "server",
    savedProvider: settings.lookupPronunciationServerProvider ?? "default",
  });
  const getSpeechProviderLabel = (value: string | number) =>
    value === "edge"
      ? "Edge"
      : value === "deepgram"
        ? "Deepgram"
        : value === "kitten"
          ? "Kitten"
          : value === "worker"
            ? t("settings:lookupPronunciation.worker")
            : t("settings:lookupPronunciation.chooseProvider");
  const showWordbookRows =
    isDesktopSettingsLayout || mobileSettingsGroup === "wordbooks";
  const showDictionaryRows =
    isDesktopSettingsLayout || mobileSettingsGroup === "dictionaries";
  const learningSectionTitle = isDesktopSettingsLayout
    ? t("settings:screen.groups.learning")
    : mobileSettingsGroup === "wordbooks"
      ? t("settings:wordbooks.title")
      : mobileSettingsGroup === "dictionaries"
        ? t("settings:dictionaries.title")
        : t("settings:learning.sectionTitle");
  const learningSectionIcon =
    mobileSettingsGroup === "wordbooks"
      ? BookOpen
      : mobileSettingsGroup === "dictionaries"
        ? Database
        : ListChecks;

  useDetailedActivitySource({
    ownerId: "web:settings",
    domain: "settings",
    activity: "configuring",
    title: t("settings:screen.title"),
    data: {
      layout: isDesktopSettingsLayout ? "desktop" : "mobile",
      activeCategory: isDesktopSettingsLayout
        ? "all"
        : mobileSettingsGroup || "categories",
      runtimeLoading: desktopInfoLoading,
      wordbookCount: wordbooks.length,
      dictionarySourceCount: dictionarySources.length,
      busy:
        providerSettingsSaving ||
        wordbookBusy ||
        dictionaryImportBusy ||
        localBackupLoading ||
        localBackupExportBusy,
    },
  });

  const handleDictionarySortStart = (event: DragStartEvent) => {
    setDraggingDictionarySourceId(String(event.active.id));
  };

  const handleDictionarySortEnd = (event: DragEndEvent) => {
    setDraggingDictionarySourceId(null);
    const activeSourceId = String(event.active.id);
    const overSourceId = event.over?.id ? String(event.over.id) : "";
    if (overSourceId) {
      moveDictionarySourceTo(activeSourceId, overSourceId);
    }
  };

  const handleDictionarySortCancel = () => {
    setDraggingDictionarySourceId(null);
  };

  const renderDictionarySourceList = (rowMode: DictionarySourceListMode) => (
    <DndContext
      sensors={dictionarySortSensors}
      collisionDetection={closestCenter}
      onDragStart={handleDictionarySortStart}
      onDragEnd={handleDictionarySortEnd}
      onDragCancel={handleDictionarySortCancel}
    >
      <SortableContext
        items={orderedDictionarySources.map((source) => source.source_id)}
        strategy={verticalListSortingStrategy}
      >
        <div
          className={
            rowMode === "desktop"
              ? `max-h-72 overscroll-contain divide-y divide-border ${
                  draggingDictionarySourceId
                    ? "overflow-hidden"
                    : "overflow-x-hidden overflow-y-auto"
                }`
              : `divide-y divide-border ${
                  draggingDictionarySourceId
                    ? "overflow-hidden"
                    : "overflow-x-hidden"
                }`
          }
        >
          {orderedDictionarySources.map((source) => {
            const queryable = isQueryableDictionarySource(source);
            const enabled =
              queryable && activeDictionarySourceIds.includes(source.source_id);
            const lockedOn = false;
            return (
              <SortableDictionarySourceRow
                key={source.source_id}
                source={source}
                enabled={enabled}
                lockedOn={lockedOn}
                queryable={queryable}
                rowMode={rowMode}
                activeDictionarySourceCount={activeDictionarySourceIds.length}
                draggingSourceId={draggingDictionarySourceId}
                onToggle={setDictionarySourceEnabled}
              />
            );
          })}
        </div>
      </SortableContext>
    </DndContext>
  );

  const renderMobileSettingsIndex = () => (
    <div className="space-y-7 md:hidden">
      <MobileAccountSummaryRow
        onClick={() => setMobileSettingsGroup("account")}
      />

      <div className="space-y-6">
        <div>
          <div className="mb-1 text-xs font-semibold uppercase text-text-muted">
            {t("settings:screen.groups.appUi")}
          </div>
          <MobileCategoryRow
            icon={Palette}
            title={t("settings:screen.categories.preferences")}
            summary={t("settings:screen.categories.preferencesSummary")}
            onClick={() => setMobileSettingsGroup("preferences")}
          />
        </div>
        <div>
          <div className="mb-1 text-xs font-semibold uppercase text-text-muted">
            {t("settings:screen.groups.learning")}
          </div>
          <MobileCategoryRow
            icon={ListChecks}
            title={t("settings:screen.categories.learning")}
            summary={t("settings:screen.categories.learningSummary")}
            onClick={() => setMobileSettingsGroup("learning")}
          />
          <MobileCategoryRow
            icon={BookOpen}
            title={t("settings:screen.categories.wordbooks")}
            summary={t("settings:wordbooks.count", {
              count: wordbooks.length,
              formattedCount: formatter.formatNumber(wordbooks.length),
            })}
            onClick={() => setMobileSettingsGroup("wordbooks")}
          />
          <CompactDictionaryCategory
            backendCount={
              dictionarySourceQuery.isLoading
                ? undefined
                : dictionaryUnavailable
                  ? 0
                  : activeDictionarySourceIds.length
            }
            onClick={() => setMobileSettingsGroup("dictionaries")}
          />
        </div>
        <div>
          <div className="mb-1 text-xs font-semibold uppercase text-text-muted">
            {t("settings:screen.groups.contentPlayback")}
          </div>
          <MobileCategoryRow
            icon={Gauge}
            title={t("settings:screen.categories.podcast")}
            summary={t("settings:podcast.speedSummary", {
              speed: formatter.formatNumber(settings.podcastSpeed, {
                maximumFractionDigits: 2,
              }),
            })}
            onClick={() => setMobileSettingsGroup("podcast")}
          />
        </div>
        <div>
          <div className="mb-1 text-xs font-semibold uppercase text-text-muted">
            {t("settings:screen.groups.system")}
          </div>
          <MobileCategoryRow
            icon={Cloud}
            title={t("settings:screen.categories.server")}
            summary={activeApiOrigin}
            onClick={() => setMobileSettingsGroup("backend")}
          />
          <MobileCategoryRow
            icon={Info}
            title={t("settings:screen.categories.about")}
            to="/settings/about"
          />
        </div>
      </div>
    </div>
  );

  const renderMobileBackHeader = () => (
    <button
      type="button"
      onClick={() => setMobileSettingsGroup(null)}
      className="mb-4 inline-flex items-center gap-2 text-sm font-medium text-text-primary md:hidden"
    >
      <BackChevronIcon className="h-5 w-5" />
      {t("common:actions.back")}
    </button>
  );

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-surface-canvas font-sans text-text-primary flex flex-col lg:bg-surface-desktopCanvas">
      <AppTopNav activeTab="settings" />
      <div
        ref={scrollContainerRef}
        className="relative flex-1 min-h-0 overflow-y-auto overscroll-y-contain"
      >
        {/* Background Ambience */}
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas lg:hidden" />
        <div className="fixed inset-0 opacity-30 pointer-events-none lg:hidden">
          <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-action-primary-bg/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-action-secondary-bg/15 via-transparent to-transparent blur-3xl" />
        </div>
        <div
          className="fixed inset-0 opacity-[0.02] pointer-events-none lg:hidden"
          style={{
            backgroundImage: `linear-gradient(color-mix(in srgb, var(--color-border-default) 50%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--color-border-default) 50%, transparent) 1px, transparent 1px)`,
            backgroundSize: "80px 80px",
          }}
        />

        <div className="relative z-10 mx-auto max-w-3xl px-6 pt-6 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:max-w-5xl md:p-12 md:pb-12 md:grid md:grid-cols-[11rem_minmax(0,1fr)] md:items-start md:gap-8">
          {isDesktopSettingsLayout ? (
            <nav
              aria-label={t("settings:screen.title")}
              className="sticky top-6 hidden max-h-[calc(100dvh-var(--lumoralingo-titlebar-height,0px)-9rem)] overflow-y-auto border-e border-border pe-3 md:block"
            >
              <p className="mb-3 ps-3 text-xs font-semibold uppercase tracking-wider text-text-muted">
                {t("settings:screen.title")}
              </p>
              <div className="space-y-1">
                {DESKTOP_SETTINGS_SECTIONS.map(({ id, labelKey }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => jumpToDesktopSection(id)}
                    aria-current={
                      activeDesktopSection === id ? "location" : undefined
                    }
                    className={`block w-full rounded-e-md border-s-2 px-3 py-2 text-start text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                      id === "wordbooks" || id === "dictionaries" ? "ps-5" : ""
                    } ${
                      activeDesktopSection === id
                        ? "border-action-primary-bg bg-surface-raised text-text-primary font-semibold"
                        : "border-transparent text-text-muted hover:bg-surface-raised hover:text-text-primary"
                    }`}
                  >
                    {t(labelKey)}
                  </button>
                ))}
              </div>
            </nav>
          ) : null}
          <div
            ref={settingsContentRef}
            className="min-w-0 space-y-8 animate-in slide-in-from-bottom-10 duration-700"
          >
            {isMobileSettingsViewport && !mobileSettingsGroup
              ? renderMobileSettingsIndex()
              : null}
            {isMobileSettingsViewport && mobileSettingsGroup
              ? renderMobileBackHeader()
              : null}

            {showSettingsGroup("account") ? (
              <SettingsSection
                navigationId="account"
                title={
                  isDesktopSettingsLayout
                    ? t("settings:web.accountSettings")
                    : t("settings:account.title")
                }
                icon={User}
              >
                <AccountMenu mode="settings" />
              </SettingsSection>
            ) : null}

            {showSettingsGroup("preferences") ? (
              <SettingsSection
                navigationId="preferences"
                title={
                  isDesktopSettingsLayout
                    ? t("settings:screen.groups.appUi")
                    : t("settings:screen.categories.preferences")
                }
                icon={Palette}
              >
                <SettingsRow
                  title={t("settings:language.uiTitle")}
                  description={t("settings:language.uiDescription")}
                >
                  <Select
                    options={UI_LOCALE_OPTIONS}
                    value={settings.uiLocalePreference}
                    mode="dropdown"
                    getOptionLabel={getLanguageOptionLabel}
                    onChange={(value) => {
                      if (isUiLocalePreference(value)) {
                        updateSetting("uiLocalePreference", value);
                      }
                    }}
                  />
                </SettingsRow>
                <SettingsRow
                  title={t("settings:theme.title")}
                  description={t("settings:web.preferences.themeDescription")}
                >
                  <Select
                    options={THEME_OPTIONS}
                    value={settings.theme}
                    getOptionLabel={getThemeLabel}
                    onChange={(value) => {
                      if (isThemePreference(value)) {
                        updateSetting("theme", value);
                      }
                    }}
                  />
                </SettingsRow>
                {betaOptInAvailable ? (
                  <SettingsRow
                    title={t("settings:betaFeatures.title")}
                    description={t("settings:betaFeatures.description")}
                    layout="inline"
                  >
                    <Toggle
                      ariaLabel={t("settings:betaFeatures.title")}
                      value={settings.betaFeaturesEnabled}
                      onChange={(value) =>
                        updateSetting("betaFeaturesEnabled", value)
                      }
                    />
                  </SettingsRow>
                ) : null}
                {showLiveAssistantSetting ? (
                  <>
                    <SettingsRow
                      title={t("settings:developer.showLiveAssistantShortcut")}
                      layout="inline"
                    >
                      <Toggle
                        ariaLabel={t(
                          "settings:developer.showLiveAssistantShortcut",
                        )}
                        value={settings.showLiveAssistantShortcut}
                        onChange={(visible) =>
                          updateSetting("showLiveAssistantShortcut", visible)
                        }
                      />
                    </SettingsRow>
                    <LiveAssistantProviderSetting />
                  </>
                ) : null}
                <SettingsRow
                  title={t("settings:preferences.autoPronounce")}
                  description={t(
                    "settings:web.preferences.autoPronounceDescription",
                  )}
                  layout="inline"
                >
                  <Toggle
                    value={settings.autoPronounce}
                    onChange={(val) => updateSetting("autoPronounce", val)}
                  />
                </SettingsRow>
              </SettingsSection>
            ) : null}

            {showSettingsGroup("preferences") ? <AiPermissionsPanel /> : null}
            {showSettingsGroup("preferences") ? <UsageAnalyticsPanel /> : null}

            {showSettingsGroup("preferences") ? (
              <div data-settings-section="cache">
                <ClientCacheSettingsPanel />
              </div>
            ) : null}

            {showLearningSection ? (
              <SettingsSection
                navigationId="learning"
                title={learningSectionTitle}
                icon={learningSectionIcon}
                showHeading={
                  !showDictionaryRows || showLearningRows || showWordbookRows
                }
              >
                {showLearningRows ? (
                  <>
                    <SettingsRow
                      title={t("settings:lookupPronunciation.sourceTitle")}
                    >
                      <Select
                        options={[...LOOKUP_PRONUNCIATION_SOURCES]}
                        value={settings.lookupPronunciationSource ?? "client"}
                        getOptionLabel={(value) =>
                          t(
                            value === "client"
                              ? "settings:lookupPronunciation.client"
                              : "settings:lookupPronunciation.server",
                          )
                        }
                        onChange={(value) => {
                          if (isLookupPronunciationSource(value))
                            updateSetting("lookupPronunciationSource", value);
                        }}
                      />
                    </SettingsRow>
                    {(settings.lookupPronunciationSource ?? "client") ===
                      "client" && (
                      <>
                        <SettingsRow
                          title={t(
                            "settings:lookupPronunciation.clientVoiceTitle",
                          )}
                        >
                          <Select
                            mode="dropdown"
                            options={NANO_VOICES.map((voice) => voice.id)}
                            value={
                              settings.lookupPronunciationClientVoice ??
                              DEFAULT_NANO_VOICE
                            }
                            getOptionLabel={(value) =>
                              NANO_VOICES.find((voice) => voice.id === value)
                                ?.name ?? String(value)
                            }
                            onChange={(value) => {
                              if (isNanoVoice(value))
                                updateSetting(
                                  "lookupPronunciationClientVoice",
                                  value,
                                );
                            }}
                          />
                        </SettingsRow>
                        <NanoPreparationRow />
                      </>
                    )}
                    {settings.lookupPronunciationSource === "server" && (
                      <SettingsRow
                        title={t("settings:lookupPronunciation.providerTitle")}
                      >
                        <div className="flex w-full flex-col gap-2 md:w-[240px]">
                          {speechProviders.status === "loading" && (
                            <p
                              role="status"
                              className="text-sm text-text-muted"
                            >
                              {t("common:status.loading")}
                            </p>
                          )}
                          {speechProviders.status === "error" && (
                            <>
                              <p
                                role="status"
                                className="text-sm text-text-muted"
                              >
                                {t(
                                  "settings:lookupPronunciation.providersLoadFailed",
                                )}
                              </p>
                              <button
                                type="button"
                                onClick={speechProviders.retry}
                                className="text-sm text-text-primary underline"
                              >
                                {t("common:actions.retry")}
                              </button>
                            </>
                          )}
                          {speechProviders.status === "ready" &&
                            (speechProviders.providers.length ? (
                              <>
                                {speechProviders.unavailableSelection && (
                                  <p
                                    role="status"
                                    className="text-sm text-text-muted"
                                  >
                                    {t(
                                      "settings:lookupPronunciation.providerUnavailable",
                                    )}
                                  </p>
                                )}
                                <Select
                                  mode="dropdown"
                                  options={speechProviders.providers}
                                  value={speechProviders.selectedProvider ?? ""}
                                  getOptionLabel={getSpeechProviderLabel}
                                  onChange={(value) => {
                                    if (speechProviders.isSelectable(value))
                                      updateSetting(
                                        "lookupPronunciationServerProvider",
                                        value,
                                      );
                                  }}
                                />
                              </>
                            ) : (
                              <p
                                role="status"
                                className="text-sm text-text-muted"
                              >
                                {t("settings:lookupPronunciation.noProviders")}
                              </p>
                            ))}
                        </div>
                      </SettingsRow>
                    )}
                    <SettingsRow
                      title={t("settings:language.explanationTitle")}
                      description={t(
                        "settings:language.explanationDescription",
                      )}
                    >
                      <Select
                        options={EXPLANATION_LOCALE_OPTIONS}
                        value={settings.explanationLocale}
                        mode="dropdown"
                        getOptionLabel={getLanguageOptionLabel}
                        onChange={(value) => {
                          if (isExplanationLocale(value)) {
                            updateSetting("explanationLocale", value);
                          }
                        }}
                      />
                    </SettingsRow>
                    <SettingsRow
                      title={t("reading:wordWise.toggle")}
                      description={t("reading:wordWise.description")}
                      layout="inline"
                    >
                      <Toggle
                        ariaLabel={t("reading:wordWise.toggle")}
                        value={settings.readingWordWiseEnabled}
                        onChange={(value) =>
                          updateSetting("readingWordWiseEnabled", value)
                        }
                      />
                    </SettingsRow>
                    <SettingsRow
                      title={t(
                        "reading:wordWise.includeUnhighlightedCollocations",
                      )}
                      description={t(
                        "reading:wordWise.includeUnhighlightedCollocationsDescription",
                      )}
                      layout="inline"
                    >
                      <Toggle
                        ariaLabel={t(
                          "reading:wordWise.includeUnhighlightedCollocations",
                        )}
                        value={
                          settings.readingWordWiseIncludeUnhighlightedCollocations ===
                          true
                        }
                        onChange={(value) =>
                          updateSetting(
                            "readingWordWiseIncludeUnhighlightedCollocations",
                            value,
                          )
                        }
                      />
                    </SettingsRow>
                    <SettingsRow
                      title={t("settings:learning.markerPrefetch")}
                      description={t(
                        "settings:web.learning.markerPrefetchDescription",
                      )}
                      layout="inline"
                    >
                      <Toggle
                        value={settings.markerModePrefetchExplanation}
                        onChange={(val) =>
                          updateSetting("markerModePrefetchExplanation", val)
                        }
                      />
                    </SettingsRow>
                    <SettingsRow
                      title={t("settings:learning.collocationLevel")}
                      description={t(
                        `settings:learning.levelHelp.${settings.collocationDisplayLevel || "core"}`,
                      )}
                    >
                      <Select
                        options={COLLOCATION_DISPLAY_LEVEL_OPTIONS}
                        value={settings.collocationDisplayLevel || "core"}
                        getOptionLabel={getCollocationDisplayLevelLabel}
                        onChange={(value) =>
                          updateSetting(
                            "collocationDisplayLevel",
                            value === "basic" || value === "full"
                              ? value
                              : "core",
                          )
                        }
                      />
                    </SettingsRow>
                    <SettingsRow
                      title={t("settings:learning.lookupLimit")}
                      description={t("settings:web.learning.lookupDescription")}
                    >
                      <Select
                        options={CONTEXTUAL_LOOKUP_TURN_OPTIONS}
                        value={settings.contextualLookupMaxTurns ?? 10}
                        mode="dropdown"
                        getOptionLabel={(value) =>
                          t("settings:learning.questions", { count: value })
                        }
                        onChange={(value) =>
                          updateSetting(
                            "contextualLookupMaxTurns",
                            typeof value === "number" ? value : 10,
                          )
                        }
                      />
                    </SettingsRow>
                  </>
                ) : null}
                {showLearningRows ? (
                  <>
                    <SettingsRow
                      title={t("settings:web.learning.shortcutTitle")}
                      description={t(
                        "settings:web.learning.shortcutDescription",
                      )}
                    >
                      <Select
                        options={KEYMAP_OPTIONS}
                        value={settings.podcastKeymapMode || "vim"}
                        getOptionLabel={getKeymapLabel}
                        onChange={(val) =>
                          updateSetting(
                            "podcastKeymapMode",
                            val === "vim" ? "vim" : "standard",
                          )
                        }
                      />
                    </SettingsRow>

                    <SettingsRow
                      title={t("settings:learning.replayAfterMark")}
                      description={t("settings:web.learning.replayDescription")}
                    >
                      <Select
                        options={REPLAY_COUNT_OPTIONS}
                        value={settings.unclearMarkAutoReplayCount ?? 2}
                        mode="dropdown"
                        getOptionLabel={getReplayCountLabel}
                        onChange={(val) =>
                          updateSetting(
                            "unclearMarkAutoReplayCount",
                            typeof val === "number" ? val : 2,
                          )
                        }
                      />
                    </SettingsRow>

                    <SettingsRow
                      title={t("settings:learning.revealContext")}
                      description={t("settings:web.learning.revealDescription")}
                      layout="inline"
                    >
                      <Toggle
                        value={
                          settings.unclearMarkRevealContextOnFinalReplay ?? true
                        }
                        onChange={(val) =>
                          updateSetting(
                            "unclearMarkRevealContextOnFinalReplay",
                            val,
                          )
                        }
                      />
                    </SettingsRow>

                    <SettingsRow
                      title={t("settings:web.learning.transcriptOnDemandTitle")}
                      description={t(
                        "settings:web.learning.transcriptOnDemandDescription",
                      )}
                      layout="inline"
                    >
                      <Toggle
                        value={
                          settings.focusListeningTranscriptRevealOnDemand ??
                          true
                        }
                        onChange={(val) =>
                          updateSetting(
                            "focusListeningTranscriptRevealOnDemand",
                            val,
                          )
                        }
                      />
                    </SettingsRow>
                  </>
                ) : null}
                {showWordbookRows ? (
                  <div
                    data-settings-section={
                      isDesktopSettingsLayout ? "wordbooks" : undefined
                    }
                  >
                    <WordbookManagerPanel
                      mode={isDesktopSettingsLayout ? "desktop" : "mobile"}
                      wordbooks={wordbooks}
                      listState={wordbookListState}
                      message={
                        wordbookMessage ? formatMessage(wordbookMessage) : ""
                      }
                      importBusy={wordbookImportBusy}
                      refreshBusy={wordbookRefreshBusy}
                      toggleBusy={wordbookBusy}
                      deleteBusy={wordbookDeleteBusy}
                      onImportFile={handleImportWordbookFile}
                      onRefresh={handleRefreshWordbooks}
                      onToggleActive={handleToggleActiveWordbook}
                      onRequestDelete={setWordbookDeleteTarget}
                    />
                  </div>
                ) : null}
                {showDictionaryRows ? (
                  <div data-settings-section="dictionaries">
                    <DeviceDictionarySettings
                      onlineSources={{
                        hasSources:
                          !dictionaryUnavailable &&
                          dictionarySources.length > 0,
                        content: () => (
                          <>
                            {!dictionaryUnavailable &&
                              renderDictionarySourceList("mobile")}
                            {dictionaryMessage && !dictionaryUnavailable ? (
                              <div className="px-3 py-2 text-xs text-action-primary-bg">
                                {formatMessage(dictionaryMessage)}
                              </div>
                            ) : null}
                          </>
                        ),
                      }}
                    />
                    {isDesktopSettingsLayout && (
                      <>
                        {canConfigureDesktopDictionaryArtifacts ? (
                          <SettingsRow
                            title={t("settings:web.dictionary.filesTitle")}
                            description={t(
                              "settings:web.dictionary.filesDescription",
                            )}
                            contentMode="full"
                          >
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                              <div className="min-h-10 flex-1 rounded-lg border border-border bg-surface-card px-3 py-2 font-mono text-sm text-text-primary">
                                {desktopDictionaryArtifactDir ||
                                  t(
                                    "settings:web.dictionary.defaultFilesFolder",
                                  )}
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  void handleChooseDictionaryArtifactDir();
                                }}
                                className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border bg-surface-card px-3 text-sm font-medium text-text-primary transition hover:bg-surface-raisedHover"
                              >
                                <FolderOpen className="h-4 w-4" />
                                {t("settings:web.dictionary.choose")}
                              </button>
                            </div>
                          </SettingsRow>
                        ) : null}

                        <DictionaryImportPanel
                          title={dictionaryImportRowTitle}
                          description={dictionaryImportRowDescription}
                          capabilities={dictionaryImportCapabilities}
                          capabilityLoading={dictionaryImportCapabilityLoading}
                          canShowBuilder={canShowDictionaryImportBuilder}
                          canUseServerImport={canUseServerDictionaryImport}
                          canUseDesktopLocalImport={
                            canUseDesktopLocalDictionaryImport
                          }
                          isDesktopApp={isDesktopApp}
                          desktopBackendIsLocal={desktopBackendIsLocal}
                          root={dictionaryImportRoot}
                          rootPlaceholder={dictionaryImportRootPlaceholder}
                          plan={dictionaryImportPlan}
                          selectedSourceIds={selectedImportSourceIds}
                          jobs={dictionaryImportJobs}
                          busy={dictionaryImportBusy}
                          message={
                            dictionaryImportMessage
                              ? formatMessage(dictionaryImportMessage)
                              : ""
                          }
                          unavailableMessage={
                            dictionaryImportUnavailableMessage
                          }
                          onRootChange={(value) => {
                            setDictionaryImportRoot(value);
                            setDictionaryImportPlan(null);
                            setSelectedImportSourceIds([]);
                          }}
                          onChooseRoot={handleChooseDictionaryImportRoot}
                          onScan={handlePlanDictionaryImport}
                          onSelectionChange={setSelectedImportSourceIds}
                          onToggleSource={toggleImportPlanSource}
                          onStart={handleStartDictionaryImportJob}
                          onRefresh={refreshDictionaryImportJobs}
                          onCancel={handleCancelDictionaryImportJob}
                          onRetry={handleRetryDictionaryImportJob}
                        />
                      </>
                    )}
                  </div>
                ) : null}
              </SettingsSection>
            ) : null}

            {showSettingsGroup("podcast") ? (
              <SettingsSection
                navigationId="podcast"
                title={
                  isDesktopSettingsLayout
                    ? t("settings:web.podcast.sectionTitle")
                    : t("settings:podcast.title")
                }
                icon={Gauge}
              >
                <SettingsRow
                  title={t("settings:web.podcast.defaultSpeedTitle")}
                  description={t(
                    "settings:web.podcast.defaultSpeedDescription",
                  )}
                >
                  <Select
                    options={SPEED_OPTIONS}
                    value={settings.podcastSpeed}
                    mode="dropdown"
                    getOptionLabel={getSpeedLabel}
                    onChange={(val) =>
                      updateSetting(
                        "podcastSpeed",
                        typeof val === "number" ? val : 1,
                      )
                    }
                  />
                </SettingsRow>

                {podcastAudioRelayAllowed ? (
                  <SettingsRow
                    title={t("settings:podcast.proxyAudio")}
                    description={t("settings:web.podcast.proxyDescription")}
                    layout="inline"
                  >
                    <Toggle
                      value={settings.podcastProxyPlaybackEnabled ?? false}
                      onChange={(val) =>
                        updateSetting("podcastProxyPlaybackEnabled", val)
                      }
                    />
                  </SettingsRow>
                ) : null}

                <SettingsRow
                  title={t("settings:web.podcast.transcriptionTitle")}
                  description={t(
                    "settings:web.podcast.transcriptionDescription",
                  )}
                >
                  <input
                    type="url"
                    value={settings.transcriptionRemoteUrl || ""}
                    onChange={(e) =>
                      updateSetting("transcriptionRemoteUrl", e.target.value)
                    }
                    placeholder={t(
                      "settings:web.podcast.transcriptionPlaceholder",
                    )}
                    className="bg-surface-card border border-border rounded-lg px-4 py-2 text-sm text-text-primary focus:outline-none focus:border-action-primary-bg w-full sm:max-w-xs font-mono"
                  />
                </SettingsRow>
              </SettingsSection>
            ) : null}

            {showSettingsGroup("backend") ? (
              <SettingsSection
                navigationId="backend"
                title={
                  isDesktopSettingsLayout
                    ? t("settings:web.server.sectionTitle")
                    : t("settings:server.title")
                }
                icon={Cloud}
              >
                <SettingsRow
                  title={t("settings:server.address")}
                  contentMode="full"
                >
                  <bdi
                    dir="ltr"
                    className="break-all font-mono text-sm text-text-primary"
                  >
                    {activeApiOrigin}
                  </bdi>
                </SettingsRow>

                {shouldShowStorybookOpener(import.meta.env) ? (
                  <SettingsRow
                    title={t("settings:web.server.designSystemTitle")}
                    description={t(
                      "settings:web.server.designSystemDescription",
                    )}
                  >
                    <button
                      type="button"
                      onClick={openDesignSystemStorybook}
                      className="w-full rounded-xl border border-border bg-surface-card px-4 py-2.5 text-sm font-semibold text-text-primary transition hover:border-action-primary-bg/40 hover:bg-surface-raisedHover"
                    >
                      {t("settings:web.server.openDesignSystem")}
                    </button>
                  </SettingsRow>
                ) : null}
                {desktopInfoLoading || desktopInfo ? (
                  <>
                    {desktopInfoLoading && (
                      <div className="pt-2 text-sm text-text-secondary">
                        {t("settings:web.desktop.loading")}
                      </div>
                    )}

                    {desktopInfo && (
                      <>
                        <SettingsRow
                          title={t("settings:web.desktop.operatingSystemTitle")}
                          description={t(
                            "settings:web.desktop.operatingSystemDescription",
                          )}
                        >
                          <span className="text-sm font-mono text-text-primary">
                            {desktopInfo.platform}
                          </span>
                        </SettingsRow>

                        <SettingsRow
                          title={t("settings:web.desktop.serviceModeTitle")}
                          description={t(
                            "settings:web.desktop.serviceModeDescription",
                          )}
                        >
                          <span className="text-sm font-mono text-text-primary">
                            {getDesktopServiceModeLabel(
                              desktopInfo.backendMode,
                            )}
                          </span>
                        </SettingsRow>

                        <SettingsRow
                          title={t("settings:web.desktop.logs.title")}
                          description={t(
                            "settings:web.desktop.logs.description",
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => void handleOpenDesktopLogs()}
                            disabled={desktopLogsOpening}
                            className="inline-flex items-center gap-2 bg-surface-card hover:bg-surface-raisedHover border border-border text-text-primary rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:cursor-wait disabled:opacity-60"
                          >
                            <FolderOpen className="w-4 h-4" />
                            {desktopLogsOpening
                              ? t("settings:web.desktop.logs.opening")
                              : t("settings:web.desktop.logs.open")}
                          </button>
                        </SettingsRow>

                        <SettingsRow
                          title={t("settings:web.desktop.diagnostics.title")}
                          description={t(
                            "settings:web.desktop.diagnostics.description",
                          )}
                        >
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => void handleCopyEnvironmentInfo()}
                              className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface-card px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-surface-raisedHover"
                            >
                              {environmentCopyStatus === "copied" ? (
                                <Check className="h-4 w-4" />
                              ) : (
                                <Copy className="h-4 w-4" />
                              )}
                              {environmentCopyStatus === "copied"
                                ? t("settings:web.desktop.diagnostics.copied")
                                : environmentCopyStatus === "failed"
                                  ? t(
                                      "settings:web.desktop.diagnostics.copyFailed",
                                    )
                                  : t(
                                      "settings:web.desktop.diagnostics.copyDetails",
                                    )}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void handleExportDiagnosticsBundle()
                              }
                              className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface-card px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-surface-raisedHover"
                            >
                              <FolderOpen className="h-4 w-4" />
                              {t(
                                "settings:web.desktop.diagnostics.exportBundle",
                              )}
                            </button>
                          </div>
                        </SettingsRow>

                        {isDesktopApp && desktopLocalOnlyMode ? (
                          <SettingsRow
                            title={t("desktop:localRecovery.archive")}
                            description={t("desktop:localRecovery.description")}
                            contentMode="full"
                          >
                            <LocalRecoveryControls
                              disabled={
                                !canConfigureDesktopLocalProviders ||
                                desktopInfo?.dictionaryMode === "external"
                              }
                            />
                          </SettingsRow>
                        ) : null}

                        {canUseDesktopLocalBackup ? (
                          <SettingsRow
                            title={t("settings:web.desktop.backup.title")}
                            description={t(
                              "settings:web.desktop.backup.description",
                            )}
                            contentMode="full"
                          >
                            <div className="space-y-3">
                              <p className="text-sm text-text-muted">
                                {t("settings:web.desktop.backup.mediaNotice")}
                              </p>

                              <div className="flex flex-wrap gap-2 text-xs text-text-secondary">
                                {localBackupLoading ? (
                                  <span className="font-mono text-text-muted">
                                    {t(
                                      "settings:web.desktop.backup.loadingPreview",
                                    )}
                                  </span>
                                ) : localBackupSummaryItems.length > 0 ? (
                                  localBackupSummaryItems.map((item) => (
                                    <span
                                      key={item.label}
                                      className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface-raised px-2.5 py-1"
                                    >
                                      <span className="text-text-muted">
                                        {item.label}
                                      </span>
                                      <span className="font-mono text-text-primary">
                                        {item.value}
                                      </span>
                                    </span>
                                  ))
                                ) : (
                                  <span className="font-mono text-text-muted">
                                    {t("settings:web.desktop.backup.noPreview")}
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleExportDesktopLocalBackup()
                                  }
                                  disabled={localBackupExportBusy}
                                  className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface-card px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-surface-raisedHover disabled:cursor-not-allowed disabled:opacity-60"
                                >
                                  <FileUp className="h-4 w-4" />
                                  {localBackupExportBusy
                                    ? t("settings:web.desktop.backup.exporting")
                                    : t("settings:web.desktop.backup.export")}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void refreshDesktopLocalBackupPreview()
                                  }
                                  disabled={localBackupLoading}
                                  className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface-card px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-surface-raisedHover disabled:cursor-not-allowed disabled:opacity-60"
                                >
                                  <RefreshCw className="h-4 w-4" />
                                  {t(
                                    "settings:web.desktop.backup.refreshPreview",
                                  )}
                                </button>
                              </div>
                            </div>
                          </SettingsRow>
                        ) : null}

                        {canConfigureDesktopLocalProviders ? (
                          <SettingsRow
                            title={t("settings:web.desktop.providers.title")}
                            description={t(
                              "settings:web.desktop.providers.description",
                            )}
                            contentMode="full"
                          >
                            <div className="space-y-3">
                              {DESKTOP_PROVIDER_ROWS.map((row) => {
                                const providerConfig = getDesktopProviderConfig(
                                  desktopSettingsSnapshot,
                                  row.domain,
                                );
                                const serviceLabel = t(row.labelKey);
                                return (
                                  <div
                                    key={row.domain}
                                    className="grid min-w-0 gap-3 overflow-hidden rounded-lg border border-border bg-surface-raised p-3 md:grid-cols-2 md:items-start"
                                  >
                                    <div className="min-w-0 md:col-span-2">
                                      <div className="text-sm font-medium text-text-primary">
                                        {serviceLabel}
                                      </div>
                                      <div className="mt-1 text-xs leading-relaxed text-text-muted">
                                        {t(row.descriptionKey)}
                                      </div>
                                    </div>
                                    <label className="min-w-0">
                                      <span className="mb-1 block text-xs font-medium text-text-muted">
                                        {t(
                                          "settings:web.desktop.providers.mode",
                                        )}
                                      </span>
                                      <select
                                        aria-label={t(
                                          "settings:web.desktop.providers.modeA11y",
                                          { service: serviceLabel },
                                        )}
                                        value={providerConfig.mode}
                                        onChange={(event) => {
                                          void saveDesktopProviderConfig(
                                            row.domain,
                                            {
                                              mode: event.target
                                                .value as DesktopProviderMode,
                                            },
                                          );
                                        }}
                                        className="w-full min-w-0 max-w-full rounded-lg border border-border bg-surface-card px-3 py-2 text-sm text-text-primary focus:border-action-primary-bg focus:outline-none"
                                      >
                                        {DESKTOP_PROVIDER_MODE_OPTIONS.map(
                                          (mode) => (
                                            <option key={mode} value={mode}>
                                              {getProviderModeLabel(mode)}
                                            </option>
                                          ),
                                        )}
                                      </select>
                                    </label>
                                    <label className="min-w-0">
                                      <span className="mb-1 block text-xs font-medium text-text-muted">
                                        {t(
                                          "settings:web.desktop.providers.serviceName",
                                        )}
                                      </span>
                                      <input
                                        aria-label={t(
                                          "settings:web.desktop.providers.nameA11y",
                                          { service: serviceLabel },
                                        )}
                                        type="text"
                                        value={providerConfig.provider || ""}
                                        onChange={(event) =>
                                          updateDesktopProviderDraft(
                                            row.domain,
                                            {
                                              provider: event.target.value,
                                            },
                                          )
                                        }
                                        onBlur={(event) =>
                                          void saveDesktopProviderConfig(
                                            row.domain,
                                            {
                                              provider:
                                                event.currentTarget.value,
                                            },
                                            "provider",
                                          )
                                        }
                                        placeholder={t(
                                          "settings:web.desktop.providers.optional",
                                        )}
                                        className="w-full min-w-0 max-w-full rounded-lg border border-border bg-surface-card px-3 py-2 text-sm text-text-primary focus:border-action-primary-bg focus:outline-none"
                                      />
                                    </label>
                                    <label className="min-w-0 md:col-span-2">
                                      <span className="mb-1 block text-xs font-medium text-text-muted">
                                        {t(
                                          "settings:web.desktop.providers.serviceAddress",
                                        )}
                                      </span>
                                      <input
                                        aria-label={t(
                                          "settings:web.desktop.providers.addressA11y",
                                          { service: serviceLabel },
                                        )}
                                        type={
                                          row.endpointPlaceholder.startsWith(
                                            "ws",
                                          )
                                            ? "text"
                                            : "url"
                                        }
                                        value={providerConfig.endpointUrl || ""}
                                        onChange={(event) =>
                                          updateDesktopProviderDraft(
                                            row.domain,
                                            {
                                              endpointUrl: event.target.value,
                                            },
                                          )
                                        }
                                        onBlur={(event) =>
                                          void saveDesktopProviderConfig(
                                            row.domain,
                                            {
                                              endpointUrl:
                                                event.currentTarget.value,
                                            },
                                            "endpointUrl",
                                          )
                                        }
                                        placeholder={row.endpointPlaceholder}
                                        className="w-full min-w-0 max-w-full rounded-lg border border-border bg-surface-card px-3 py-2 font-mono text-sm text-text-primary focus:border-action-primary-bg focus:outline-none"
                                      />
                                    </label>
                                  </div>
                                );
                              })}

                              {providerSettingsSaving ? (
                                <p className="text-xs font-mono text-text-muted">
                                  {t("settings:web.desktop.providers.saving")}
                                </p>
                              ) : null}
                            </div>
                          </SettingsRow>
                        ) : null}

                        <SettingsRow
                          title={t("settings:web.desktop.contentFolder.title")}
                          description={t(
                            "settings:web.desktop.contentFolder.description",
                          )}
                        >
                          <div className="flex items-center gap-2">
                            <button
                              onClick={async () => {
                                const selected = await pickDesktopDirectory(
                                  t(
                                    "settings:web.desktop.contentFolder.chooseDialog",
                                  ),
                                );
                                if (selected) {
                                  updateSetting(
                                    "desktopContentDownloadDir",
                                    selected,
                                  );
                                  setDesktopActionMessage(
                                    describeMessage(
                                      "settings:web.desktop.contentFolder.updated",
                                    ),
                                  );
                                }
                              }}
                              className="inline-flex items-center gap-2 bg-surface-card hover:bg-surface-raisedHover border border-border text-text-primary rounded-lg px-4 py-2 text-sm font-medium transition-colors"
                            >
                              <FolderOpen className="w-4 h-4" />
                              {t("settings:web.desktop.contentFolder.choose")}
                            </button>
                          </div>
                        </SettingsRow>

                        {desktopActionMessage ? (
                          <div
                            role="status"
                            aria-live="polite"
                            className="text-sm text-text-secondary"
                          >
                            {formatMessage(desktopActionMessage)}
                          </div>
                        ) : null}
                      </>
                    )}
                  </>
                ) : null}
              </SettingsSection>
            ) : null}
            {isDesktopSettingsLayout ? (
              <SettingsSection
                navigationId="about"
                title={t("settings:screen.categories.about")}
                icon={Info}
              >
                <AboutSettingsContent
                  desktop={isDesktopRuntime()}
                  desktopVersion={desktopInfo?.appVersion}
                  loadFeedback={hasReachedDesktopAbout}
                  onOpenDetail={(event) => {
                    if (
                      event.button === 0 &&
                      !event.defaultPrevented &&
                      !event.altKey &&
                      !event.ctrlKey &&
                      !event.metaKey &&
                      !event.shiftKey
                    ) {
                      inlineAboutReturnKey = historyKey;
                    }
                  }}
                />
              </SettingsSection>
            ) : null}
            {showSettingsGroup("account") ? <SettingsAccountDeletion /> : null}
            {isDesktopSettingsLayout ? <AboutLegalFooter /> : null}
          </div>
        </div>
      </div>

      <ConfirmDialog
        isOpen={Boolean(wordbookDeleteTarget)}
        onClose={() => {
          if (!wordbookBusy) setWordbookDeleteTarget(null);
        }}
        onConfirm={handleDeleteWordbook}
        title={t("settings:web.wordbooks.deleteConfirmTitle")}
        message={
          wordbookDeleteTarget
            ? t("settings:web.wordbooks.deleteConfirmMessage", {
                name: wordbookDeleteTarget.name,
              })
            : null
        }
        confirmText={
          wordbookBusy
            ? t("settings:web.wordbooks.deleting")
            : t("settings:web.wordbooks.deleteAction")
        }
        confirmVariant="danger"
        confirmDisabled={wordbookBusy}
      />
    </div>
  );
};

export default SettingsPage;
