import type { ChangeEvent, ComponentType } from "react";
import { useEffect, useRef, useState } from "react";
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
  ChevronLeft,
  ChevronRight,
  BookOpen,
  Gauge,
  Cloud,
  Database,
  FolderOpen,
  GripVertical,
  FileUp,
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
  DictionaryRuntimeState,
  DictionarySourceSummary,
} from "@lumoralingo/api";
import { dictionaryApi } from "../api/dictionary";
import {
  DICTIONARY_UNAVAILABLE_DESCRIPTION,
  DICTIONARY_UNAVAILABLE_TITLE,
  getServerHostLabel,
  isThemePreference,
  normalizeBackendOrigin,
  normalizeDictionaryRuntimeState,
  THEME_PREFERENCES,
  type CollocationDisplayLevel,
  type ThemePreference,
} from "@lumoralingo/shared";
import { useGlobalState } from "../context/GlobalContext";
import { getAuthBaseUrl } from "../api/auth";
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
import { ConfirmDialog } from "../components/ui";
import { AccountMenu } from "../components/layout/AccountMenu";
import {
  readAccountRegistry,
  type AccountProfile,
} from "../auth/accountProfiles";
import { useAuth } from "../context/AuthContext";
import { shouldShowStorybookOpener } from "./settingsStorybookOpener";
import { useDictionarySourceSelection } from "./settings/useDictionarySourceSelection";
import { WordbookManagerPanel } from "./settings/WordbookManagerPanel";
import { DictionaryImportPanel } from "./settings/DictionaryImportPanel";
import {
  Select,
  SettingsRow,
  SettingsSection,
  Toggle,
} from "./settings/SettingsControls";
import { resolveBackendResourceUrl } from "../utils/mediaUrl";
import { useDetailedActivitySource } from "../currentActivity/useDetailedActivitySource";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../utils/actionFailureReporting";

const resolveSettingsActionFailure = (
  failure: unknown,
  operation: string,
  message: string,
) =>
  resolveWebActionFailure(
    failure,
    { title: "Settings action not completed", message },
    { operation },
  ).message;

// --- Reusable Components for Scalability ---

type MobileSettingsGroup =
  | "account"
  | "preferences"
  | "learning"
  | "wordbooks"
  | "dictionaries"
  | "podcast"
  | "backend";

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
  onClick,
}: {
  icon: ComponentType<{ className?: string }>;
  title: string;
  summary: string;
  onClick: () => void;
}) => (
  <button
    type="button"
    onClick={onClick}
    className="flex w-full items-center justify-between gap-3 py-4 text-left"
  >
    <span className="flex min-w-0 flex-1 items-center gap-3">
      <Icon className="h-5 w-5 shrink-0 text-text-muted" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-text-primary">
          {title}
        </span>
        <span className="mt-1 block truncate text-xs text-text-muted">
          {summary}
        </span>
      </span>
    </span>
    <ChevronRight className="h-4 w-4 shrink-0 text-text-muted" />
  </button>
);

const MobileAccountSummaryRow = ({ onClick }: { onClick: () => void }) => {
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
    "No active session";
  const serverLabel = activeAccount
    ? getServerHostLabel(activeAccount.backendBaseUrl, "Unknown server")
    : "No server selected";
  const profileInitial = displayName[0]?.toUpperCase() || "U";
  const avatarUrl = user?.avatar_url
    ? resolveBackendResourceUrl(user.avatar_url, {
        accessTokenFallback: "never",
      })
    : "";

  return (
    <button
      type="button"
      onClick={onClick}
      className="mb-6 flex w-full items-center gap-3 text-left"
    >
      <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-text-primary text-lg font-bold text-text-inverse">
        {avatarUrl ? (
          <img alt="" src={avatarUrl} className="h-full w-full object-cover" />
        ) : (
          profileInitial
        )}
      </span>
      <span className="min-w-0 flex-1 pr-3">
        <span className="mb-1 block text-xs font-semibold uppercase text-text-muted">
          Account
        </span>
        <span className="block truncate text-base font-semibold text-text-primary">
          {displayName}
        </span>
        <span className="mt-1 block truncate text-xs text-text-muted">
          {serverLabel}
        </span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-text-muted" />
    </button>
  );
};

const THEME_OPTIONS: ThemePreference[] = [...THEME_PREFERENCES];

const getThemeLabel = (value: number | string) => {
  if (value === "system") return "System";
  return value === "dark" ? "Dark" : "Light";
};

const COLLOCATION_DISPLAY_LEVEL_OPTIONS: CollocationDisplayLevel[] = [
  "basic",
  "core",
  "full",
];

const getCollocationDisplayLevelLabel = (value: number | string) => {
  if (value === "basic") return "Basic";
  if (value === "full") return "Full";
  return "Core";
};

interface WebSettings {
  theme: ThemePreference;
  autoPronounce: boolean;
  markerModePrefetchExplanation: boolean;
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
  label: string;
  description: string;
  endpointPlaceholder: string;
}> = [
  {
    domain: "ai",
    label: "AI",
    description: "AI explanations, coaching, and generated learning content.",
    endpointPlaceholder: "http://127.0.0.1:11434",
  },
  {
    domain: "voice",
    label: "Voice",
    description: "Transcription, speech playback, and voice practice.",
    endpointPlaceholder: "ws://127.0.0.1:8765",
  },
  {
    domain: "ocr",
    label: "Image Text",
    description: "Recognize text in visual reading and image-based content.",
    endpointPlaceholder: "http://127.0.0.1:9001",
  },
  {
    domain: "transcription",
    label: "Transcription",
    description: "Podcast and audiobook transcript generation.",
    endpointPlaceholder: "http://127.0.0.1:9000/api/transcribe",
  },
  {
    domain: "realtime_caption",
    label: "Live Captions",
    description: "Realtime captioning for supported playback surfaces.",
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

const formatBackupBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 10 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
};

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

const getProviderModeLabel = (mode: DesktopProviderMode) => {
  if (mode === "local") return "On-device service";
  if (mode === "remote") return "Connected service";
  return "Disabled";
};

const getDesktopServiceModeLabel = (mode: string) => {
  if (mode === "sidecar") return "Built-in local service";
  if (mode === "managed") return "Managed local service";
  if (mode === "external") return "Connected server";
  if (mode === "off") return "Not running";
  return "Unknown";
};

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
        className={`flex items-start gap-3 bg-surface-canvas px-3 py-3 ${rowDisabledClass}`}
      >
        <button
          type="button"
          ref={setActivatorNodeRef}
          aria-label={`Reorder ${source.display_name} dictionary source`}
          disabled={!canReorder}
          className="inline-flex h-10 w-8 shrink-0 touch-none cursor-grab items-center justify-center rounded-lg text-text-muted transition hover:bg-surface-card hover:text-text-secondary active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-35"
          title="Drag to reorder"
          {...handleProps}
        >
          <GripVertical className="h-4 w-4" />
        </button>
        <button
          type="button"
          role="checkbox"
          aria-checked={enabled}
          aria-disabled={rowInteractionDisabled}
          aria-label={`${source.display_name} dictionary source`}
          onClick={() => onToggle(source.source_id, !enabled)}
          disabled={!queryable}
          className={`flex min-w-0 flex-1 items-start justify-between gap-3 text-left ${
            rowInteractionDisabled ? "cursor-not-allowed" : "cursor-pointer"
          }`}
        >
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <BookOpen className="h-3.5 w-3.5 shrink-0 text-text-muted" />
              <span className="truncate text-sm font-medium text-text-primary">
                {source.display_name}
              </span>
            </span>
            <span className="mt-1 block text-xs text-text-muted">
              {source.kind}
              {typeof source.entry_count === "number"
                ? ` - ${source.entry_count.toLocaleString()} entries`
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
      </div>
    );
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`flex w-full items-center gap-2 bg-surface-raised/30 px-3 py-2.5 transition-colors ${
        queryable && !lockedOn ? "hover:bg-surface-card" : ""
      } ${rowDisabledClass}`}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        aria-label={`Reorder ${source.display_name} dictionary source`}
        disabled={!canReorder}
        className="inline-flex h-10 w-8 shrink-0 touch-none cursor-grab items-center justify-center rounded-lg text-text-muted transition hover:bg-surface-card hover:text-text-secondary active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-35"
        title="Drag to reorder"
        {...handleProps}
      >
        <GripVertical className="h-4 w-4" />
      </button>
      <button
        type="button"
        role="checkbox"
        aria-checked={enabled}
        aria-disabled={rowInteractionDisabled}
        aria-label={`${source.display_name} dictionary source`}
        onClick={() => onToggle(source.source_id, !enabled)}
        disabled={!queryable}
        title={
          lockedOn
            ? "At least one dictionary source must stay active."
            : queryable
              ? enabled
                ? "Turn off dictionary source"
                : "Turn on dictionary source"
              : "Dictionary source is not ready for lookup."
        }
        className={`flex min-w-0 flex-1 items-center gap-3 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/50 ${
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
              <span>{source.entry_count.toLocaleString()} entries</span>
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
  const { revalidateUserProfile } = useAuth();
  const profileRevalidationStartedRef = useRef(false);
  const [desktopInfoLoading, setDesktopInfoLoading] = useState(true);
  const [desktopInfo, setDesktopInfo] = useState<DesktopRuntimeInfo | null>(
    null,
  );
  const [desktopSettingsSnapshot, setDesktopSettingsSnapshot] =
    useState<DesktopSettingsSnapshot | null>(null);
  const [desktopActionMessage, setDesktopActionMessage] = useState("");
  const [desktopLogsOpening, setDesktopLogsOpening] = useState(false);
  const [environmentCopyStatus, setEnvironmentCopyStatus] = useState<
    "idle" | "copied" | "failed"
  >("idle");
  const [providerSettingsSaving, setProviderSettingsSaving] = useState(false);
  const [localBackupPreview, setLocalBackupPreview] =
    useState<DesktopLocalBackupPayload | null>(null);
  const [localBackupLoading, setLocalBackupLoading] = useState(false);
  const [localBackupExportBusy, setLocalBackupExportBusy] = useState(false);
  const [wordbooks, setWordbooks] = useState<WordbookSummary[]>([]);
  const [wordbookMessage, setWordbookMessage] = useState("");
  const [wordbookBusy, setWordbookBusy] = useState(false);
  const [wordbookImportBusy, setWordbookImportBusy] = useState(false);
  const [wordbookRefreshBusy, setWordbookRefreshBusy] = useState(false);
  const [wordbookDeleteBusy, setWordbookDeleteBusy] = useState(false);
  const [wordbookDeleteTarget, setWordbookDeleteTarget] =
    useState<WordbookSummary | null>(null);
  const [dictionarySources, setDictionarySources] = useState<
    DictionarySourceSummary[]
  >([]);
  const [dictionaryRuntimeState, setDictionaryRuntimeState] =
    useState<DictionaryRuntimeState>();
  const [dictionaryMessage, setDictionaryMessage] = useState("");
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
  const [dictionaryImportMessage, setDictionaryImportMessage] = useState("");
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
      return "Off";
    }
    return `${count} total ${count === 1 ? "play" : "plays"}`;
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
    configuredSourceIds: settings.enabledDictionarySourceIds || [],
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
    ? "Optional local dictionary folder"
    : "Optional server dictionary folder";
  const dictionaryImportRowTitle = canUseDesktopLocalDictionaryImport
    ? "Import And Build"
    : canUseServerDictionaryImport
      ? "Server Import And Build"
      : "Custom Dictionaries";
  const dictionaryImportRowDescription = canUseDesktopLocalDictionaryImport
    ? "Scan local dictionary folders, prepare them for lookup, and review each build before enabling a source."
    : canUseServerDictionaryImport
      ? "Build dictionaries from source files already available on the configured server-side dictionary roots."
      : "Custom dictionary builds require Desktop local mode or a self-hosted server-side dictionary import setup.";
  const dictionaryImportUnavailableMessage = dictionaryImportCapabilities
    ? "Dictionary import isn't available in this setup."
    : "Dictionary import availability has not been checked yet.";
  const desktopDictionaryArtifactDir =
    typeof desktopSettingsSnapshot?.dictionaryArtifactDir === "string"
      ? desktopSettingsSnapshot.dictionaryArtifactDir.trim()
      : "";
  const localBackupSummaryItems = localBackupPreview
    ? [
        {
          label: "Pending changes",
          value: localBackupPreview.mergePreview.pendingMutationCount,
        },
        {
          label: "Mergeable metadata",
          value: localBackupPreview.mergePreview.metadataOnly.count,
        },
        {
          label: "Local-only media",
          value: localBackupPreview.mergePreview.localOnly.count,
        },
        {
          label: "Conflicts",
          value: localBackupPreview.mergePreview.conflictCount,
        },
        {
          label: "Media excluded",
          value: `${localBackupPreview.excludedMedia.resourceCount.toLocaleString()} files / ${formatBackupBytes(
            localBackupPreview.excludedMedia.bytes,
          )}`,
        },
      ]
    : [];

  const openDesignSystemStorybook = () => {
    window.open("http://localhost:6006", "_blank", "noopener,noreferrer");
  };

  const syncActiveWordsToGlobal = async () => {
    const activeEntries = await getActiveWordbookEntries();
    const nextWords = Array.isArray(activeEntries.snapshot?.words)
      ? activeEntries.snapshot.words
      : [];
    const nextPhrases = Array.isArray(activeEntries.snapshot?.phrases)
      ? activeEntries.snapshot.phrases
      : [];
    updateSetting("activeWordbookWords", nextWords);
    updateSetting("activeWordbookPhrases", nextPhrases);
  };

  const refreshWordbooks = async () => {
    const response = await getWordbooks();
    const items = Array.isArray(response?.items) ? response.items : [];
    setWordbooks(items);
  };

  const handleRefreshWordbooks = async () => {
    setWordbookRefreshBusy(true);
    try {
      await refreshWordbooks();
    } catch (error) {
      setWordbookMessage(
        resolveSettingsActionFailure(
          error,
          "settings.wordbooks.refresh",
          "We couldn't refresh your wordbooks. Try again.",
        ),
      );
    } finally {
      setWordbookRefreshBusy(false);
    }
  };

  const refreshDictionarySources = async () => {
    setDictionaryMessage("");
    try {
      const response = await dictionaryApi.listSources();
      const items = Array.isArray(response?.items) ? response.items : [];
      setDictionarySources(items);
      setDictionaryRuntimeState(
        normalizeDictionaryRuntimeState(response?.runtime?.state, items),
      );
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "settings.dictionary_sources.load",
        severity: "warning",
      });
      setDictionaryRuntimeState("unavailable");
      setDictionaryMessage("");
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
        "Dictionary import availability couldn't be checked. Try again.",
      );
      const unavailable =
        createUnavailableDictionaryImportCapabilities(message);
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
            ? `Loaded ${jobs.length} dictionary build job${jobs.length === 1 ? "" : "s"}.`
            : "No dictionary build jobs yet.",
        );
      }
    } catch (error) {
      if (!options.silent) {
        setDictionaryImportMessage(
          resolveSettingsActionFailure(
            error,
            "settings.dictionary_import.jobs.load",
            "We couldn't load dictionary build jobs. Try again.",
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
        "Local folder selection is only available in Desktop local dictionary mode.",
      );
      return;
    }
    const selected = await pickDesktopDirectory("Choose dictionary folder");
    if (!selected) {
      return;
    }
    setDictionaryImportRoot(selected);
    setDictionaryImportPlan(null);
    setSelectedImportSourceIds([]);
    setDictionaryImportMessage("Dictionary folder selected.");
  };

  const handlePlanDictionaryImport = async () => {
    if (!canShowDictionaryImportBuilder) {
      setDictionaryImportMessage(dictionaryImportUnavailableMessage);
      return;
    }
    setDictionaryImportBusy(true);
    setDictionaryImportMessage("");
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
          ? `Scan found ${issueCount} blocking issue${issueCount === 1 ? "" : "s"}.`
          : `Scan found ${sourceCount} dictionary source${sourceCount === 1 ? "" : "s"}.`,
      );
    } catch (error) {
      setDictionaryImportPlan(null);
      setSelectedImportSourceIds([]);
      setDictionaryImportMessage(
        resolveSettingsActionFailure(
          error,
          "settings.dictionary_import.scan",
          "We couldn't scan that dictionary folder. Check the folder and try again.",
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
      setDictionaryImportMessage(dictionaryImportUnavailableMessage);
      return;
    }
    if (selectedImportSourceIds.length === 0) {
      setDictionaryImportMessage("Select at least one dictionary source.");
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
      setDictionaryImportMessage("Dictionary build job started.");
    } catch (error) {
      setDictionaryImportMessage(
        resolveSettingsActionFailure(
          error,
          "settings.dictionary_import.start",
          "We couldn't start the dictionary build. Try again.",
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
      setDictionaryImportMessage("Dictionary build cancellation requested.");
    } catch (error) {
      setDictionaryImportMessage(
        resolveSettingsActionFailure(
          error,
          "settings.dictionary_import.cancel",
          "We couldn't cancel this build. Check its status and try again.",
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
      setDictionaryImportMessage("Dictionary rebuild job started.");
    } catch (error) {
      setDictionaryImportMessage(
        resolveSettingsActionFailure(
          error,
          "settings.dictionary_import.retry",
          "We couldn't restart this dictionary build. Try again.",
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
            "We couldn't refresh the backup summary. Try again.",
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
        "Local backup export is only available in Desktop Local-Only mode.",
      );
      return;
    }

    setLocalBackupExportBusy(true);
    try {
      const payload = await getDesktopLocalBackupPayloadFromApi();
      const settingsSnapshot = await loadDesktopSettingsSnapshot();
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const exported = await saveBlobWithDesktopDialog({
        title: "Export Local Backup",
        defaultFileName: `lumoralingo-local-backup-${timestamp}.json`,
        filters: [{ name: "JSON Files", extensions: ["json"] }],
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
          "Local backup exported. Media files were not included.",
        );
        void refreshDesktopLocalBackupPreview({ silent: true });
      } else {
        setDesktopActionMessage("Backup export canceled.");
      }
    } catch (error) {
      setDesktopActionMessage(
        resolveSettingsActionFailure(
          error,
          "settings.local_backup.export",
          "We couldn't export the backup. Try again.",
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
      setDesktopActionMessage("Environment info copied.");
    } catch (error) {
      setEnvironmentCopyStatus("failed");
      setDesktopActionMessage(
        resolveSettingsActionFailure(
          error,
          "settings.environment_info.copy",
          "Environment info wasn't copied. Try again.",
        ),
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
        opened
          ? "Local logs opened. Nothing was uploaded."
          : "The log folder couldn't be opened. Export diagnostics instead.",
      );
    } catch (error) {
      setDesktopActionMessage(
        resolveSettingsActionFailure(
          error,
          "settings.desktop_logs.open",
          "The log folder couldn't be opened. Export diagnostics instead.",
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
        exportedPath
          ? "Diagnostics exported."
          : "No diagnostics bundle was exported. Try again if needed.",
      );
    } catch (error) {
      setDesktopActionMessage(
        resolveSettingsActionFailure(
          error,
          "settings.diagnostics.export",
          "We couldn't export diagnostics. Try again.",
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
        "Local service settings are available only when LumoraLingo Desktop uses device-only mode.",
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
        committed
          ? "Local service settings saved. Restart LumoraLingo Desktop to apply them."
          : "Local service settings could not be saved.",
      );
    } catch (error) {
      setDesktopActionMessage(
        resolveSettingsActionFailure(
          error,
          "settings.local_provider.save",
          "We couldn't save the local service settings. Try again.",
        ),
      );
    } finally {
      setProviderSettingsSaving(false);
    }
  };

  const saveDesktopDictionaryArtifactDir = async (directory: string) => {
    if (!canConfigureDesktopDictionaryArtifacts) {
      setDesktopActionMessage(
        "A processed dictionary folder is available only when LumoraLingo Desktop uses its local dictionary service.",
      );
      return;
    }

    const dictionaryArtifactDir = directory.trim();
    setDesktopSettingsSnapshot((current) => ({
      ...(current || createDefaultDesktopSettingsSnapshot(desktopInfo)),
      dictionaryArtifactDir,
    }));
    try {
      const committed = await patchDesktopSettingsSnapshot({
        dictionaryArtifactDir,
      });
      setDesktopActionMessage(
        committed
          ? "Dictionary folder saved. New lookups will use processed dictionaries from this folder."
          : "Dictionary folder could not be saved.",
      );
      if (committed) {
        persistedDesktopSettingsSnapshotRef.current = committed;
        setDesktopSettingsSnapshot(committed);
        void refreshDictionarySources();
        void refreshDictionaryImportCapabilities();
      }
    } catch (error) {
      setDesktopActionMessage(
        resolveSettingsActionFailure(
          error,
          "settings.dictionary_artifacts.save",
          "We couldn't save the dictionary folder. Try again.",
        ),
      );
    }
  };

  const handleChooseDictionaryArtifactDir = async () => {
    if (!canConfigureDesktopDictionaryArtifacts) {
      setDesktopActionMessage(
        "A processed dictionary folder is available only when LumoraLingo Desktop uses its local dictionary service.",
      );
      return;
    }
    const selected = await pickDesktopDirectory(
      "Choose processed dictionary folder",
    );
    if (!selected) {
      return;
    }
    await saveDesktopDictionaryArtifactDir(selected);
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
          setWordbookMessage(
            resolveSettingsActionFailure(
              error,
              "settings.wordbooks.load",
              "We couldn't load your wordbooks. Try refreshing.",
            ),
          );
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void refreshDictionarySources();
    // Source discovery is user-triggered after initial settings load.
  }, [dictionaryImportAvailable]);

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

    setWordbookBusy(true);
    setWordbookImportBusy(true);
    try {
      const result = await importWordbook(file);
      await refreshWordbooks();
      await syncActiveWordsToGlobal();
      setWordbookMessage(
        `Added ${result.imported_count} entries to "${result.item.name}". ${result.duplicate_count} duplicates and ${result.skipped_count} invalid rows skipped.`,
      );
    } catch (error) {
      setWordbookMessage(
        resolveSettingsActionFailure(
          error,
          "settings.wordbooks.import",
          "We couldn't import this wordbook. Check the file and try again.",
        ),
      );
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
      await setWordbookActive(bookId, !current.is_active);
      await refreshWordbooks();
      await syncActiveWordsToGlobal();
      setWordbookMessage("");
    } catch (error) {
      setWordbookMessage(
        resolveSettingsActionFailure(
          error,
          "settings.wordbooks.update_active",
          "We couldn't update your active wordbooks. Try again.",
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
    setWordbookMessage("");
    setWordbookBusy(true);
    setWordbookDeleteBusy(true);
    try {
      await deleteWordbook(target.id);
      await refreshWordbooks();
      await syncActiveWordsToGlobal();
      setWordbookDeleteTarget(null);
    } catch (error) {
      setWordbookMessage(
        resolveSettingsActionFailure(
          error,
          "settings.wordbooks.delete",
          "We couldn't delete this wordbook. It is still available.",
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

  const showSettingsGroup = (group: MobileSettingsGroup) =>
    isDesktopSettingsLayout || mobileSettingsGroup === group;
  const showLearningSection =
    isDesktopSettingsLayout ||
    mobileSettingsGroup === "learning" ||
    mobileSettingsGroup === "wordbooks" ||
    mobileSettingsGroup === "dictionaries";
  const showLearningRows =
    isDesktopSettingsLayout || mobileSettingsGroup === "learning";
  const showWordbookRows =
    isDesktopSettingsLayout || mobileSettingsGroup === "wordbooks";
  const showDictionaryRows =
    isDesktopSettingsLayout || mobileSettingsGroup === "dictionaries";
  const learningSectionTitle = isDesktopSettingsLayout
    ? "Learning"
    : mobileSettingsGroup === "wordbooks"
      ? "Shared Wordbooks"
      : mobileSettingsGroup === "dictionaries"
        ? "Dictionaries"
        : "Learning & Intensive Player";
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
    title: "Settings",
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
            const lockedOn = enabled && activeDictionarySourceIds.length <= 1;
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
            App & UI
          </div>
          <MobileCategoryRow
            icon={Palette}
            title="Preferences"
            summary="Theme, pronunciation, speech, and reminders"
            onClick={() => setMobileSettingsGroup("preferences")}
          />
        </div>
        <div>
          <div className="mb-1 text-xs font-semibold uppercase text-text-muted">
            Learning
          </div>
          <MobileCategoryRow
            icon={ListChecks}
            title="Learning & Intensive Player"
            summary="Collocations, review capture, focus listening"
            onClick={() => setMobileSettingsGroup("learning")}
          />
          <MobileCategoryRow
            icon={BookOpen}
            title="Shared Wordbooks"
            summary={`${wordbooks.length} wordbook${wordbooks.length === 1 ? "" : "s"}`}
            onClick={() => setMobileSettingsGroup("wordbooks")}
          />
          <MobileCategoryRow
            icon={Database}
            title="Dictionaries"
            summary={`${activeDictionarySourceIds.length} enabled`}
            onClick={() => setMobileSettingsGroup("dictionaries")}
          />
        </div>
        <div>
          <div className="mb-1 text-xs font-semibold uppercase text-text-muted">
            Content & Playback
          </div>
          <MobileCategoryRow
            icon={Gauge}
            title="Podcast"
            summary={`${settings.podcastSpeed}x playback`}
            onClick={() => setMobileSettingsGroup("podcast")}
          />
        </div>
        <div>
          <div className="mb-1 text-xs font-semibold uppercase text-text-muted">
            System
          </div>
          <MobileCategoryRow
            icon={Cloud}
            title="Server Connection"
            summary={
              settings.backendOverrideEnabled
                ? getServerHostLabel(
                    settings.backendBaseUrl,
                    "Custom server enabled",
                  )
                : "Default server"
            }
            onClick={() => setMobileSettingsGroup("backend")}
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
      <ChevronLeft className="h-5 w-5" />
      Back
    </button>
  );

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-surface-canvas font-sans text-text-primary flex flex-col">
      <AppTopNav activeTab="settings" />
      <div className="relative flex-1 min-h-0 overflow-y-auto overscroll-y-contain">
        {/* Background Ambience */}
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
        <div className="fixed inset-0 opacity-30 pointer-events-none">
          <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-action-primary-bg/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-action-secondary-bg/15 via-transparent to-transparent blur-3xl" />
        </div>
        <div
          className="fixed inset-0 opacity-[0.02] pointer-events-none"
          style={{
            backgroundImage: `linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)`,
            backgroundSize: "80px 80px",
          }}
        />

        <div className="relative z-10 mx-auto max-w-3xl px-6 pt-6 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:p-12 md:pb-12">
          <div className="space-y-8 animate-in slide-in-from-bottom-10 duration-700">
            {isMobileSettingsViewport && !mobileSettingsGroup
              ? renderMobileSettingsIndex()
              : null}
            {isMobileSettingsViewport && mobileSettingsGroup
              ? renderMobileBackHeader()
              : null}

            {showSettingsGroup("account") ? (
              <SettingsSection
                title={isDesktopSettingsLayout ? "Account Settings" : "Account"}
                icon={User}
              >
                <AccountMenu mode="settings" />
              </SettingsSection>
            ) : null}

            {showSettingsGroup("preferences") ? (
              <SettingsSection
                title={isDesktopSettingsLayout ? "App & UI" : "Preferences"}
                icon={Palette}
              >
                <SettingsRow
                  title="Appearance"
                  description="Follow this device's appearance or choose a fixed light or dark theme across Web, Desktop, and Mobile."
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
                <SettingsRow
                  title="Auto-Pronunciation"
                  description="Automatically play audio pronunciation when clicking words in Reading Mode or Sentence Study."
                  layout="inline"
                >
                  <Toggle
                    value={settings.autoPronounce}
                    onChange={(val) => updateSetting("autoPronounce", val)}
                  />
                </SettingsRow>
              </SettingsSection>
            ) : null}

            {showLearningSection ? (
              <SettingsSection
                title={learningSectionTitle}
                icon={learningSectionIcon}
              >
                {showLearningRows ? (
                  <>
                    <SettingsRow
                      title="Marker Mode Prefetch Explanation"
                      description="In Reading Marker Mode, prefetch stage-1 context explanation for marked words/collocations so later click-to-learn opens faster."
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
                      title="Collocation Display Level"
                      description="Choose how many detected collocations appear across Reading, Sentence Study, Podcast Intensive Listening, Audiobook, and Review. Basic shows difficult phrases only, Core adds medium phrases, and Full shows all phrases. Synced across Web and Mobile."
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
                      title="Lookup Follow-up Limit"
                      description="Maximum follow-up questions available in each contextual dictionary lookup. Synced across Web and Mobile."
                    >
                      <Select
                        options={CONTEXTUAL_LOOKUP_TURN_OPTIONS}
                        value={settings.contextualLookupMaxTurns ?? 10}
                        mode="dropdown"
                        getOptionLabel={(value) =>
                          `${value} question${value === 1 ? "" : "s"}`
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
                {showWordbookRows ? (
                  <WordbookManagerPanel
                    mode={isDesktopSettingsLayout ? "desktop" : "mobile"}
                    wordbooks={wordbooks}
                    message={wordbookMessage}
                    importBusy={wordbookImportBusy}
                    refreshBusy={wordbookRefreshBusy}
                    toggleBusy={wordbookBusy}
                    deleteBusy={wordbookDeleteBusy}
                    onImportFile={handleImportWordbookFile}
                    onRefresh={handleRefreshWordbooks}
                    onToggleActive={handleToggleActiveWordbook}
                    onRequestDelete={setWordbookDeleteTarget}
                  />
                ) : null}
                {showDictionaryRows && !isDesktopSettingsLayout ? (
                  <div className="space-y-3 rounded-xl border border-border bg-surface-raised/30 p-4">
                    <div className="overflow-hidden rounded-lg border border-border bg-surface-canvas">
                      {dictionaryUnavailable ? (
                        <div className="px-3 py-4">
                          <div className="font-medium text-text-primary">
                            {DICTIONARY_UNAVAILABLE_TITLE}
                          </div>
                          <div className="mt-1 text-sm leading-5 text-text-muted">
                            {DICTIONARY_UNAVAILABLE_DESCRIPTION}
                          </div>
                        </div>
                      ) : (
                        renderDictionarySourceList("mobile")
                      )}
                    </div>

                    {dictionaryMessage && !dictionaryUnavailable ? (
                      <div className="text-xs text-action-primary-bg">
                        {dictionaryMessage}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {showDictionaryRows && isDesktopSettingsLayout ? (
                  <>
                    <SettingsRow
                      title="Active Dictionaries"
                      description="Switch ready dictionary sources on or off for lookup. Changes save automatically; at least one ready source stays active."
                      contentMode="full"
                    >
                      <div className="w-full space-y-3">
                        <div className="rounded-lg border border-border bg-surface-raised/30 overflow-hidden">
                          {dictionaryUnavailable ? (
                            <div className="px-3 py-4">
                              <div className="font-medium text-text-primary">
                                {DICTIONARY_UNAVAILABLE_TITLE}
                              </div>
                              <div className="mt-1 text-sm leading-5 text-text-muted">
                                {DICTIONARY_UNAVAILABLE_DESCRIPTION}
                              </div>
                            </div>
                          ) : (
                            renderDictionarySourceList("desktop")
                          )}
                        </div>

                        {dictionaryMessage && !dictionaryUnavailable ? (
                          <div className="text-xs text-action-primary-bg">
                            {dictionaryMessage}
                          </div>
                        ) : null}
                      </div>
                    </SettingsRow>

                    {canConfigureDesktopDictionaryArtifacts ? (
                      <SettingsRow
                        title="Dictionary Files Folder"
                        description="Load prepared LumoraLingo dictionary files from this folder. Dictionary source files must be prepared before they can be used."
                        contentMode="full"
                      >
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                          <div className="min-h-10 flex-1 rounded-lg border border-border bg-surface-card px-3 py-2 font-mono text-sm text-text-primary">
                            {desktopDictionaryArtifactDir ||
                              "Default dictionary files folder"}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              void handleChooseDictionaryArtifactDir();
                            }}
                            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border bg-surface-card px-3 text-sm font-medium text-text-primary transition hover:bg-surface-raised"
                          >
                            <FolderOpen className="h-4 w-4" />
                            Choose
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
                      message={dictionaryImportMessage}
                      unavailableMessage={dictionaryImportUnavailableMessage}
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
                ) : null}

                {showLearningRows ? (
                  <>
                    <SettingsRow
                      title="Intensive Shortcut Mode"
                      description="Choose keyboard behavior for podcast intensive listening. Standard uses common keys, Vim enables j/k movement and quick jump flow."
                    >
                      <Select
                        options={KEYMAP_OPTIONS}
                        value={settings.podcastKeymapMode || "vim"}
                        onChange={(val) =>
                          updateSetting(
                            "podcastKeymapMode",
                            val === "vim" ? "vim" : "standard",
                          )
                        }
                      />
                    </SettingsRow>

                    <SettingsRow
                      title="Replay After Mark"
                      description="Choose the total number of plays after pressing M or Mark. Off records the unclear moment without replaying it."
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
                      title="Reveal Context On Final Replay"
                      description="During Mask, reveal only subtitles overlapping the replay window on the final play. Revealed context resets when a new masked session begins."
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
                      title="Transcript On-Demand In Review"
                      description="Keep transcript hidden by default in unclear-mark review and reveal only when needed."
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
              </SettingsSection>
            ) : null}

            {showSettingsGroup("podcast") ? (
              <SettingsSection
                title={
                  isDesktopSettingsLayout ? "Content & Playback" : "Podcast"
                }
                icon={Gauge}
              >
                <SettingsRow
                  title="Default Playback Speed"
                  description="Set the preferred playback speed for all podcast episodes. This will be applied when starting a new episode."
                >
                  <Select
                    options={SPEED_OPTIONS}
                    value={settings.podcastSpeed}
                    mode="dropdown"
                    onChange={(val) =>
                      updateSetting(
                        "podcastSpeed",
                        typeof val === "number" ? val : 1,
                      )
                    }
                  />
                </SettingsRow>

                <SettingsRow
                  title="Use Server for Podcast Audio"
                  description="Play and download podcast audio through your current server. Turn this off if direct podcast downloads work better for you."
                  layout="inline"
                >
                  <Toggle
                    value={settings.podcastProxyPlaybackEnabled ?? false}
                    onChange={(val) =>
                      updateSetting("podcastProxyPlaybackEnabled", val)
                    }
                  />
                </SettingsRow>

                <SettingsRow
                  title="Transcription Server Address"
                  description="Optional address for a separate transcription service. Leave it empty to use your current server."
                >
                  <input
                    type="url"
                    value={settings.transcriptionRemoteUrl || ""}
                    onChange={(e) =>
                      updateSetting("transcriptionRemoteUrl", e.target.value)
                    }
                    placeholder="http://127.0.0.1:8000/api/transcribe"
                    className="bg-surface-raised border border-border rounded-lg px-4 py-2 text-sm text-text-primary focus:outline-none focus:border-action-primary-bg w-full sm:max-w-xs font-mono"
                  />
                </SettingsRow>
              </SettingsSection>
            ) : null}

            {showSettingsGroup("backend") ? (
              <SettingsSection
                title={isDesktopSettingsLayout ? "System" : "Server Connection"}
                icon={Cloud}
              >
                <SettingsRow
                  title="Use a Custom Server"
                  description="Connect LumoraLingo to a different server instead of this installation's default."
                  layout="inline"
                >
                  <Toggle
                    value={settings.backendOverrideEnabled ?? false}
                    onChange={(val) =>
                      updateSetting("backendOverrideEnabled", val)
                    }
                  />
                </SettingsRow>

                {settings.backendOverrideEnabled ? (
                  <SettingsRow
                    title="Server Address"
                    description="Enter the server origin, such as https://your-domain.com. Do not add /api at the end."
                  >
                    <input
                      type="url"
                      value={settings.backendBaseUrl || ""}
                      onChange={(e) =>
                        updateSetting("backendBaseUrl", e.target.value)
                      }
                      placeholder="https://your-domain.com"
                      className="bg-surface-raised border border-border rounded-lg px-4 py-2 text-sm text-text-primary focus:outline-none focus:border-action-primary-bg w-full sm:max-w-xs font-mono"
                    />
                  </SettingsRow>
                ) : null}

                {shouldShowStorybookOpener(import.meta.env) ? (
                  <SettingsRow
                    title="Design System"
                    description="Open the local Storybook review surface. Run pnpm --filter @lumoralingo/web storybook first."
                  >
                    <button
                      type="button"
                      onClick={openDesignSystemStorybook}
                      className="w-full rounded-xl border border-border bg-surface-raised px-4 py-2.5 text-sm font-semibold text-text-primary transition hover:border-action-primary-bg/40 hover:bg-surface-card"
                    >
                      Open Design System
                    </button>
                  </SettingsRow>
                ) : null}
                {desktopInfoLoading || desktopInfo ? (
                  <>
                    {desktopInfoLoading && (
                      <div className="pt-2 text-sm text-text-secondary">
                        Loading desktop details…
                      </div>
                    )}

                    {desktopInfo && (
                      <>
                        <SettingsRow
                          title="App Version"
                          description="The installed LumoraLingo desktop version."
                        >
                          <span className="text-sm font-mono text-text-primary">
                            {desktopInfo.appVersion}
                          </span>
                        </SettingsRow>

                        <SettingsRow
                          title="Operating System"
                          description="The operating system running LumoraLingo."
                        >
                          <span className="text-sm font-mono text-text-primary">
                            {desktopInfo.platform}
                          </span>
                        </SettingsRow>

                        <SettingsRow
                          title="Service Mode"
                          description="How this desktop installation connects to app services."
                        >
                          <span className="text-sm font-mono text-text-primary">
                            {getDesktopServiceModeLabel(
                              desktopInfo.backendMode,
                            )}
                          </span>
                        </SettingsRow>

                        <SettingsRow
                          title="Open Log Folder"
                          description="Open local desktop logs for troubleshooting and support."
                        >
                          <button
                            type="button"
                            onClick={() => void handleOpenDesktopLogs()}
                            disabled={desktopLogsOpening}
                            className="inline-flex items-center gap-2 bg-surface-card hover:bg-surface-raised border border-border text-text-primary rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:cursor-wait disabled:opacity-60"
                          >
                            <FolderOpen className="w-4 h-4" />
                            {desktopLogsOpening ? "Opening..." : "Open Logs"}
                          </button>
                        </SettingsRow>

                        <SettingsRow
                          title="Export Diagnostics"
                          description="Create a local support bundle with desktop details and logs. Nothing is uploaded automatically."
                        >
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => void handleCopyEnvironmentInfo()}
                              className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface-card px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-surface-raised"
                            >
                              {environmentCopyStatus === "copied" ? (
                                <Check className="h-4 w-4" />
                              ) : (
                                <Copy className="h-4 w-4" />
                              )}
                              {environmentCopyStatus === "copied"
                                ? "Copied"
                                : environmentCopyStatus === "failed"
                                  ? "Copy Failed"
                                  : "Copy Desktop Details"}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void handleExportDiagnosticsBundle()
                              }
                              className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface-card px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-surface-raised"
                            >
                              <FolderOpen className="h-4 w-4" />
                              Export Bundle
                            </button>
                          </div>
                        </SettingsRow>

                        {canUseDesktopLocalBackup ? (
                          <SettingsRow
                            title="Local Backup"
                            description="Export Local-Only learning data, settings, metadata, offline changes, and conflict state as JSON."
                            contentMode="full"
                          >
                            <div className="space-y-3">
                              <p className="text-sm text-text-muted">
                                Media files are not included in this JSON
                                backup. Imported and downloaded files stay on
                                this device unless a separate media archive
                                action is added.
                              </p>

                              <div className="flex flex-wrap gap-2 text-xs text-text-secondary">
                                {localBackupLoading ? (
                                  <span className="font-mono text-text-muted">
                                    Loading preview...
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
                                        {typeof item.value === "number"
                                          ? item.value.toLocaleString()
                                          : item.value}
                                      </span>
                                    </span>
                                  ))
                                ) : (
                                  <span className="font-mono text-text-muted">
                                    No local backup preview available.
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
                                  className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface-card px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-60"
                                >
                                  <FileUp className="h-4 w-4" />
                                  {localBackupExportBusy
                                    ? "Exporting..."
                                    : "Export Local Backup"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void refreshDesktopLocalBackupPreview()
                                  }
                                  disabled={localBackupLoading}
                                  className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface-card px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-60"
                                >
                                  <RefreshCw className="h-4 w-4" />
                                  Refresh Preview
                                </button>
                              </div>
                            </div>
                          </SettingsRow>
                        ) : null}

                        {canConfigureDesktopLocalProviders ? (
                          <SettingsRow
                            title="AI and Voice Services"
                            description="These settings apply only to device-only Desktop mode and take priority over system settings. Passwords and access keys aren't stored here. Restart Desktop after saving. Connected services may receive selected content when you use them."
                            contentMode="full"
                          >
                            <div className="space-y-3">
                              {DESKTOP_PROVIDER_ROWS.map((row) => {
                                const providerConfig = getDesktopProviderConfig(
                                  desktopSettingsSnapshot,
                                  row.domain,
                                );
                                return (
                                  <div
                                    key={row.domain}
                                    className="grid min-w-0 gap-3 overflow-hidden rounded-lg border border-border bg-surface-raised p-3 md:grid-cols-2 md:items-start"
                                  >
                                    <div className="min-w-0 md:col-span-2">
                                      <div className="text-sm font-medium text-text-primary">
                                        {row.label}
                                      </div>
                                      <div className="mt-1 text-xs leading-relaxed text-text-muted">
                                        {row.description}
                                      </div>
                                    </div>
                                    <label className="min-w-0">
                                      <span className="mb-1 block text-xs font-medium text-text-muted">
                                        Mode
                                      </span>
                                      <select
                                        aria-label={`${row.label} service mode`}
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
                                        Service name
                                      </span>
                                      <input
                                        aria-label={`${row.label} service name`}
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
                                        placeholder="optional"
                                        className="w-full min-w-0 max-w-full rounded-lg border border-border bg-surface-card px-3 py-2 text-sm text-text-primary focus:border-action-primary-bg focus:outline-none"
                                      />
                                    </label>
                                    <label className="min-w-0 md:col-span-2">
                                      <span className="mb-1 block text-xs font-medium text-text-muted">
                                        Service address
                                      </span>
                                      <input
                                        aria-label={`${row.label} service address`}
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
                                  Saving service settings…
                                </p>
                              ) : null}
                            </div>
                          </SettingsRow>
                        ) : null}

                        <SettingsRow
                          title="Learning Content Folder"
                          description="Choose where LumoraLingo keeps downloaded learning content on this device. Library, cache, and temporary files are organized automatically."
                        >
                          <div className="flex items-center gap-2">
                            <button
                              onClick={async () => {
                                const selected = await pickDesktopDirectory(
                                  "Choose learning content folder",
                                );
                                if (selected) {
                                  updateSetting(
                                    "desktopContentDownloadDir",
                                    selected,
                                  );
                                  setDesktopActionMessage(
                                    "Learning content folder updated.",
                                  );
                                }
                              }}
                              className="inline-flex items-center gap-2 bg-surface-card hover:bg-surface-raised border border-border text-text-primary rounded-lg px-4 py-2 text-sm font-medium transition-colors"
                            >
                              <FolderOpen className="w-4 h-4" />
                              Choose Folder
                            </button>
                          </div>
                        </SettingsRow>

                        {desktopActionMessage ? (
                          <div
                            role="status"
                            aria-live="polite"
                            className="text-sm text-text-secondary"
                          >
                            {desktopActionMessage}
                          </div>
                        ) : null}
                      </>
                    )}
                  </>
                ) : null}
              </SettingsSection>
            ) : null}
          </div>
        </div>
      </div>

      <ConfirmDialog
        isOpen={Boolean(wordbookDeleteTarget)}
        onClose={() => {
          if (!wordbookBusy) setWordbookDeleteTarget(null);
        }}
        onConfirm={handleDeleteWordbook}
        title="Delete wordbook?"
        message={
          wordbookDeleteTarget ? (
            <>
              <span className="font-medium text-text-primary">
                {wordbookDeleteTarget.name}
              </span>{" "}
              will be permanently deleted. This cannot be undone.
            </>
          ) : null
        }
        confirmText={wordbookBusy ? "Deleting…" : "Delete wordbook"}
        confirmVariant="danger"
        confirmDisabled={wordbookBusy}
      />
    </div>
  );
};

export default SettingsPage;
