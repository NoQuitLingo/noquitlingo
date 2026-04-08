import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type UIEvent,
  type WheelEvent,
} from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  BookOpen,
  Check,
  ChevronDown,
  Download,
  Headphones,
  Loader2,
  Mic,
  MoreHorizontal,
  Search,
  X,
} from "lucide-react";
import {
  type SourceDiscoverItem,
  type SourceDownloadItem,
  type SourceShelfItem,
  type SourceSubscriptionItem,
  sourcesApi,
} from "@lumoralingo/api";
import AppTopNav from "../components/layout/AppTopNav";
import PodcastChannelDiscovery from "../components/podcast/PodcastChannelDiscovery";
import { useGlobalState } from "../context/GlobalContext";
import { readAccountRegistry } from "../auth/accountProfiles";
import { resolveApiUrl } from "../utils/backendEndpoint";
import { isDesktopRuntime } from "../utils/desktopBridge";
import { parseDiscoverSourceType } from "../utils/navNoHistoryRouting";
import {
  nextShelfRequestVersion,
  shouldApplyShelfResponse,
} from "./sourceSubscriptions/shelfRequestGuard";
import {
  isBuiltinLocalSource,
  shouldIncludeSubscriptionInLibrary,
} from "./sourceSubscriptions/localSourceVisibility";
import { buildSourceLibraryCacheScope } from "./sourceSubscriptions/cacheScope";

const DISCOVER_FILTER_OPTIONS = [
  ["all", "All"],
  ["reading", "Reading"],
  ["podcast", "Podcast"],
  ["audiobook", "Audiobook"],
] as const;

const ACCESS_TOKEN_STORAGE_KEY = "access_token";

const getStoredAccessToken = (): string => {
  if (typeof window === "undefined") {
    return "";
  }
  try {
    return window.localStorage.getItem(ACCESS_TOKEN_STORAGE_KEY)?.trim() || "";
  } catch {
    return "";
  }
};

const appendAssetAccessToken = (url: string): string => {
  const token = getStoredAccessToken();
  if (!token) {
    return url;
  }

  try {
    const parsed = new URL(url);
    if (!parsed.pathname.endsWith("/api/content/asset")) {
      return url;
    }
    if (
      parsed.searchParams.has("token") ||
      parsed.searchParams.has("access_token")
    ) {
      return parsed.toString();
    }
    parsed.searchParams.set("token", token);
    return parsed.toString();
  } catch {
    return url;
  }
};

const normalizeBase64Payload = (payload: string): string => {
  const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = normalized.length % 4;
  if (remainder === 0) {
    return normalized;
  }
  return `${normalized}${"=".repeat(4 - remainder)}`;
};

const inferBase64ImageMime = (base64: string): string => {
  if (base64.startsWith("iVBORw0KGgo")) return "image/png";
  if (base64.startsWith("/9j/")) return "image/jpeg";
  if (base64.startsWith("R0lGOD")) return "image/gif";
  if (base64.startsWith("UklGR")) return "image/webp";
  if (base64.startsWith("PHN2Zy")) return "image/svg+xml";
  return "image/jpeg";
};

const toBase64DataUrl = (value: string): string | undefined => {
  const compact = value.replace(/\s+/g, "");
  if (!compact) {
    return undefined;
  }

  if (/^data:/i.test(compact)) {
    const commaIndex = compact.indexOf(",");
    if (commaIndex <= 0) {
      return compact;
    }
    const header = compact.slice(0, commaIndex + 1);
    const payload = compact.slice(commaIndex + 1);
    if (/;base64,$/i.test(header) && payload) {
      return `${header}${normalizeBase64Payload(payload)}`;
    }
    return compact;
  }

  if (/^image\/[\w.+-]+;base64,/i.test(compact)) {
    const commaIndex = compact.indexOf(",");
    const header = compact.slice(0, commaIndex + 1);
    const payload = compact.slice(commaIndex + 1);
    if (!payload) {
      return undefined;
    }
    return `data:${header}${normalizeBase64Payload(payload)}`;
  }

  const rawPayload = compact.replace(/^base64[:,]?/i, "");
  if (rawPayload.length < 16) {
    return undefined;
  }
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(rawPayload)) {
    return undefined;
  }

  const normalized = normalizeBase64Payload(rawPayload);

  return `data:${inferBase64ImageMime(normalized)};base64,${normalized}`;
};

const parseDiscoverSourceCoverCandidates = (payload: unknown): string[] => {
  if (!payload || typeof payload !== "object") {
    return [];
  }
  const typedPayload = payload as Record<string, unknown>;
  const entries = Array.isArray(typedPayload.items)
    ? typedPayload.items
    : Array.isArray(typedPayload.books)
      ? typedPayload.books
      : [];

  const covers: string[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const cover = (entry as Record<string, unknown>).cover_url;
    if (typeof cover === "string" && cover.trim()) {
      covers.push(cover.trim());
    }
  }
  return covers;
};

const pickRandomDistinct = (items: string[], count: number): string[] => {
  const unique = Array.from(
    new Set(items.filter((item) => item.trim().length > 0)),
  );
  if (unique.length <= count) {
    return unique;
  }

  const pool = [...unique];
  for (let index = pool.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    const current = pool[index];
    pool[index] = pool[swapIndex];
    pool[swapIndex] = current;
  }
  return pool.slice(0, count);
};

const resolveCoverImageUrl = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (/^(data:|blob:)/i.test(trimmed)) {
    return trimmed;
  }
  const base64Url = toBase64DataUrl(trimmed);
  if (base64Url) {
    return base64Url;
  }
  return appendAssetAccessToken(resolveApiUrl(trimmed));
};

const parseDiscoverSourceItemCount = (payload: unknown): number | null => {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const typedPayload = payload as Record<string, unknown>;
  if (Array.isArray(typedPayload.items)) {
    return typedPayload.items.length;
  }
  if (Array.isArray(typedPayload.books)) {
    return typedPayload.books.length;
  }
  return null;
};

const parseDiscoverDetailItemCount = (detailJson: unknown): number | null => {
  if (!detailJson || typeof detailJson !== "object") {
    return null;
  }

  const typedDetail = detailJson as Record<string, unknown>;
  const candidates = [
    typedDetail.item_count,
    typedDetail.items_count,
    typedDetail.book_count,
    typedDetail.episode_count,
  ];

  for (const value of candidates) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      continue;
    }
    if (value < 0) {
      continue;
    }
    return Math.floor(value);
  }

  return null;
};

const isInteractiveDragTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return Boolean(
    target.closest(
      "button, a, input, textarea, select, label, [role='button'], [data-discover-no-drag='true']",
    ),
  );
};

const formatSourceTypeLabel = (
  sourceType: SourceDiscoverItem["source_type"],
) => {
  if (sourceType === "reading") return "Reading";
  if (sourceType === "podcast") return "Podcast";
  return "Audiobook";
};

type ActiveSourceSelectorProps = {
  activeSubId: number | null;
  activeTitle: string;
  activeSummary: string;
  subscriptions: SourceSubscriptionItem[];
  onSelect: (subscriptionId: number) => void;
};

function ActiveSourceSelector({
  activeSubId,
  activeTitle,
  activeSummary,
  subscriptions,
  onSelect,
}: ActiveSourceSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const sourceMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!sourceMenuRef.current?.contains(target)) {
        setIsOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  return (
    <div ref={sourceMenuRef} className="relative z-40">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="w-full rounded-xl border border-border bg-bg-elevated px-3 py-2.5 pr-10 text-left shadow-sm transition-colors hover:border-border-hover focus:border-accent-primary/50 focus:outline-none focus:ring-2 focus:ring-accent-primary/20"
      >
        <p className="truncate text-sm font-semibold text-text-primary">
          {activeTitle}
        </p>
        <p className="mt-0.5 truncate text-xs text-text-muted">
          {activeSummary}
        </p>
      </button>
      <ChevronDown
        className={`pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted transition-transform ${
          isOpen ? "rotate-180" : ""
        }`}
      />

      {isOpen ? (
        <div className="absolute z-[120] mt-2 w-full overflow-hidden rounded-xl border border-border bg-bg-surface shadow-2xl">
          <div className="max-h-72 overflow-y-auto p-1.5">
            {subscriptions.map((sub) => {
              const active = sub.subscription_id === activeSubId;
              return (
                <button
                  key={sub.subscription_id}
                  type="button"
                  onClick={() => {
                    onSelect(sub.subscription_id);
                    setIsOpen(false);
                  }}
                  className={`mb-1 w-full rounded-lg border px-3 py-2 text-left last:mb-0 ${
                    active
                      ? "border-accent-primary/40 bg-accent-primary/10"
                      : "border-transparent hover:border-border hover:bg-bg-elevated"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-sm font-semibold text-text-primary">
                      {sub.title}
                    </p>
                    <span className="rounded-full border border-border-default bg-bg-base px-2 py-0.5 text-[10px] uppercase tracking-wide text-text-muted">
                      {formatSourceTypeLabel(sub.source_type)}
                    </span>
                  </div>
                  {sub.summary ? (
                    <p className="mt-0.5 truncate text-xs text-text-muted">
                      {sub.summary}
                    </p>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

const getShelfBookAccent = (seed: string) => {
  const n = seed.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const variants = [
    "from-accent-primary/90 to-accent-secondary/75",
    "from-accent-secondary/90 to-semantic-info/75",
    "from-semantic-success/90 to-accent-primary/70",
    "from-semantic-warning/90 to-accent-primary/70",
    "from-semantic-info/85 to-accent-secondary/80",
  ];
  return variants[n % variants.length];
};

const getShelfBookMonogram = (title: string) => {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "BK";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? "B"}${words[1][0] ?? "K"}`.toUpperCase();
};

const getShelfModeCapabilityRank = (capability: string) => {
  if (capability === "native") return 3;
  if (capability === "derivable") return 2;
  if (capability === "unsupported") return 1;
  return 0;
};

const getShelfModeCapabilityTone = (capability: string) => {
  if (capability === "native") {
    return "border-accent-primary/45 bg-accent-primary/10 text-accent-primary";
  }
  return "border-border-default bg-bg-surface text-text-secondary";
};

const formatShelfModeLabel = (mode: string) => {
  if (mode === "sentence_study") return "Sentence Study";
  return mode.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
};

const formatShelfItemTime = (
  item: SourceShelfItem,
  download: SourceDownloadItem | null,
) => {
  const value =
    download?.updated_at ||
    download?.created_at ||
    item.published_at ||
    item.updated_at;
  if (!value) {
    return "No local timestamp";
  }
  const ts = new Date(value);
  if (Number.isNaN(ts.getTime())) {
    return "No local timestamp";
  }
  return ts.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
};

type ShelfItemsGridProps = {
  shelfItems: SourceShelfItem[];
  activeSourceType: SourceSubscriptionItem["source_type"] | undefined;
  downloadByItemId: Map<number, SourceDownloadItem>;
  startingDownloadItemIds: Set<number>;
  openDownloadMenuItemId: number | null;
  onDownload: (itemDbId: number) => void;
  onToggleDownloadMenu: (itemDbId: number) => void;
  onCloseDownloadMenu: () => void;
  onVerifyDownload: (downloadId: number) => void;
  onDeleteDownload: (downloadId: number) => void;
  onOpen: (itemDbId: number, mode: string) => Promise<void>;
};

const ShelfItemsGrid = memo(function ShelfItemsGrid({
  shelfItems,
  activeSourceType,
  downloadByItemId,
  startingDownloadItemIds,
  openDownloadMenuItemId,
  onDownload,
  onToggleDownloadMenu,
  onCloseDownloadMenu,
  onVerifyDownload,
  onDeleteDownload,
  onOpen,
}: ShelfItemsGridProps) {
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
      {shelfItems.map((item) => {
        const entries = Object.entries(item.mode_capabilities ?? {});
        const sortedEntries = [...entries].sort((a, b) => {
          const rankDiff =
            getShelfModeCapabilityRank(b[1]) - getShelfModeCapabilityRank(a[1]);
          if (rankDiff !== 0) return rankDiff;
          return a[0].localeCompare(b[0]);
        });
        const actionableEntries = sortedEntries.filter(
          ([, capability]) => capability !== "unsupported",
        );
        const nativeModes = sortedEntries
          .filter(([, capability]) => capability === "native")
          .map(([mode]) => mode);
        const primaryNativeMode = nativeModes[0] ?? null;
        const hasDownloadableNative = Boolean(
          (item.resources?.native || []).some((resource) => {
            const url = resource?.download_url;
            return typeof url === "string" && url.trim().length > 0;
          }),
        );
        const download = downloadByItemId.get(item.item_db_id) ?? null;
        const isStarting = startingDownloadItemIds.has(item.item_db_id);
        const isDownloading =
          isStarting ||
          download?.status === "downloading" ||
          download?.status === "queued";
        const needsRetry =
          download?.status === "failed" ||
          download?.status === "missing" ||
          download?.status === "deleted";
        const isDownloadMenuOpen = openDownloadMenuItemId === item.item_db_id;
        const canTriggerDownload =
          Boolean(primaryNativeMode) && hasDownloadableNative;
        const canDownloadNow =
          canTriggerDownload &&
          !isDownloading &&
          download?.status !== "completed";
        const CoverFallbackIcon =
          activeSourceType === "audiobook" ? Headphones : BookOpen;
        const coverImageUrl = resolveCoverImageUrl(item.cover_url);
        const progressPercent =
          isDownloading && download?.total_bytes && download.total_bytes > 0
            ? Math.min(
                100,
                Math.max(
                  0,
                  (download.progress_bytes / download.total_bytes) * 100,
                ),
              )
            : 0;

        return (
          <div
            key={item.item_db_id}
            className={`group relative flex h-full flex-col rounded-2xl border border-border bg-bg-surface/95 p-3 shadow-xl backdrop-blur-xl transition-all hover:-translate-y-0.5 hover:border-accent-primary/35 ${
              isDownloadMenuOpen ? "z-30" : ""
            }`}
          >
            <div data-download-menu-root="true" className="relative">
              <div
                className={`relative aspect-[2/3] overflow-hidden rounded-xl border border-border-default bg-gradient-to-br ${getShelfBookAccent(
                  item.title,
                )}`}
              >
                {coverImageUrl ? (
                  <img
                    src={coverImageUrl}
                    alt={item.title}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_14%,rgb(var(--color-bg-surface-rgb)/0.52),transparent_45%),radial-gradient(circle_at_82%_82%,rgb(var(--color-bg-surface-rgb)/0.3),transparent_42%)]">
                    <div className="absolute inset-x-3 top-6 rounded-lg border border-border-default/60 bg-bg-surface/80 px-2.5 py-2 text-center backdrop-blur-sm">
                      <CoverFallbackIcon className="mx-auto h-5 w-5 text-text-primary" />
                      <p className="mt-2 line-clamp-2 text-[11px] font-semibold leading-tight text-text-primary">
                        {item.title}
                      </p>
                    </div>
                  </div>
                )}

                <div className="absolute inset-0 bg-gradient-to-t from-bg-overlay/35 via-transparent to-bg-elevated/25" />

                <span className="absolute bottom-3 left-3 text-lg font-bold tracking-tight text-text-inverse/95">
                  {getShelfBookMonogram(item.title)}
                </span>

                <div className="absolute right-2 top-2 z-20 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (!canDownloadNow) {
                        return;
                      }
                      onCloseDownloadMenu();
                      onDownload(item.item_db_id);
                    }}
                    disabled={!canDownloadNow}
                    className={`inline-flex h-8 w-8 items-center justify-center rounded-full border shadow-sm backdrop-blur-sm transition-colors disabled:cursor-not-allowed disabled:opacity-80 ${
                      isDownloading
                        ? "border-accent-primary/55 bg-accent-primary/20 text-accent-primary"
                        : download?.status === "completed"
                          ? "border-semantic-success/70 bg-bg-surface/85 text-semantic-success ring-1 ring-semantic-success/35 shadow-md shadow-semantic-success/20"
                          : needsRetry
                            ? "border-semantic-warning/55 bg-semantic-warning/15 text-semantic-warning"
                            : canTriggerDownload
                              ? "border-accent-primary/55 bg-bg-overlay/65 text-text-inverse hover:bg-accent-primary/20"
                              : "border-border-default bg-bg-overlay/65 text-text-muted"
                    }`}
                    title={
                      isDownloading
                        ? "Downloading"
                        : download?.status === "completed"
                          ? "Downloaded"
                          : canTriggerDownload
                            ? "Download"
                            : "Download unavailable"
                    }
                    aria-label={
                      isDownloading
                        ? "Downloading"
                        : download?.status === "completed"
                          ? "Downloaded"
                          : canTriggerDownload
                            ? "Download"
                            : "Download unavailable"
                    }
                  >
                    {isDownloading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : download?.status === "completed" ? (
                      <Check className="h-4 w-4" strokeWidth={2.75} />
                    ) : (
                      <Download className="h-4 w-4" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleDownloadMenu(item.item_db_id)}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-border-default bg-bg-overlay/65 text-text-inverse shadow-sm backdrop-blur-sm transition-colors hover:border-border-hover"
                    aria-expanded={isDownloadMenuOpen}
                    aria-label="More download actions"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                </div>

                {isDownloading && progressPercent > 0 ? (
                  <div className="absolute inset-x-0 bottom-0 h-1.5 bg-bg-overlay/55">
                    <div
                      className="h-full bg-accent-primary transition-all"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                ) : null}
              </div>

              {isDownloadMenuOpen ? (
                <div className="absolute right-0 top-10 z-30 w-44 rounded-xl border border-border bg-bg-surface/95 p-1.5 shadow-xl backdrop-blur-xl">
                  {download?.last_error ? (
                    <p className="px-2 pb-1 text-xs text-semantic-warning">
                      {download.last_error}
                    </p>
                  ) : null}

                  {canTriggerDownload ? (
                    <button
                      type="button"
                      onClick={() => {
                        onCloseDownloadMenu();
                        onDownload(item.item_db_id);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-accent-primary transition-colors hover:bg-bg-elevated"
                      disabled={isDownloading}
                    >
                      <span>
                        {download?.status === "completed"
                          ? "Re-download"
                          : needsRetry
                            ? "Retry download"
                            : "Download"}
                      </span>
                      <Download className="h-3.5 w-3.5" />
                    </button>
                  ) : null}

                  {download ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          onCloseDownloadMenu();
                          onVerifyDownload(download.download_id);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-text-secondary transition-colors hover:bg-bg-elevated"
                      >
                        <span>Check file</span>
                        <Check className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onCloseDownloadMenu();
                          onDeleteDownload(download.download_id);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-text-secondary transition-colors hover:bg-bg-elevated"
                      >
                        <span>Delete local file</span>
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </>
                  ) : null}

                  {!download && !canTriggerDownload ? (
                    <p className="px-2 py-1 text-xs text-text-muted">
                      No download actions available.
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="mt-3 space-y-2">
              <h3 className="line-clamp-2 text-sm font-semibold leading-5 text-text-primary">
                {item.title}
              </h3>
              <p className="text-xs text-text-muted">
                {formatShelfItemTime(item, download)}
              </p>
              <div>
                <span className="text-[11px] font-semibold uppercase tracking-wide text-text-muted">
                  Open In
                </span>
                {actionableEntries.length > 0 ? (
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {actionableEntries.map(([mode, capability]) => (
                      <button
                        key={`${item.item_db_id}-${mode}`}
                        type="button"
                        onClick={() => {
                          void onOpen(item.item_db_id, mode);
                        }}
                        className={`inline-flex min-h-7 min-w-0 max-w-full items-center rounded-full border px-2.5 py-1 text-[10px] font-semibold transition-colors hover:border-accent-primary/55 ${getShelfModeCapabilityTone(
                          capability,
                        )}`}
                      >
                        <span className="block truncate">
                          {formatShelfModeLabel(mode)}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="mt-1 text-xs text-text-muted">
                    No available mode.
                  </p>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
});

export default function SourceSubscriptionsView() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    state: { settings },
  } = useGlobalState();
  const desktopRuntime = isDesktopRuntime();
  const accountRegistry = readAccountRegistry();
  const activeAccount =
    accountRegistry.accounts.find(
      (account) => account.id === accountRegistry.activeAccountId,
    ) || null;
  const cacheScopeKey = buildSourceLibraryCacheScope({
    activeAccountId: accountRegistry.activeAccountId,
    activeBackendBaseUrl: activeAccount?.backendBaseUrl,
    backendOverrideEnabled: settings.backendOverrideEnabled,
    backendOverrideBaseUrl: settings.backendBaseUrl,
  });
  const discoverQueryParam = searchParams.get("q") ?? "";
  const [subscriptions, setSubscriptions] = useState<SourceSubscriptionItem[]>(
    [],
  );
  const [discoverItems, setDiscoverItems] = useState<SourceDiscoverItem[]>([]);
  const [activeSubId, setActiveSubId] = useState<number | null>(null);
  const [shelfItems, setShelfItems] = useState<SourceShelfItem[]>([]);
  const [downloads, setDownloads] = useState<SourceDownloadItem[]>([]);
  const [startingDownloadItemIds, setStartingDownloadItemIds] = useState<
    Set<number>
  >(new Set());
  const [discoverQuery, setDiscoverQuery] = useState(() =>
    discoverQueryParam.trim(),
  );
  const [discoverInput, setDiscoverInput] = useState(() => discoverQueryParam);
  const [discoverLoading, setDiscoverLoading] = useState(false);
  const [isMobileDiscoverSearchCollapsed, setIsMobileDiscoverSearchCollapsed] =
    useState(false);
  const [pendingSubscribeSourceId, setPendingSubscribeSourceId] = useState<
    string | null
  >(null);
  const [
    pendingUnsubscribeSubscriptionId,
    setPendingUnsubscribeSubscriptionId,
  ] = useState<number | null>(null);
  const [openDownloadMenuItemId, setOpenDownloadMenuItemId] = useState<
    number | null
  >(null);
  const [discoverSourceTypeFilter, setDiscoverSourceTypeFilter] = useState<
    "all" | "reading" | "podcast" | "audiobook"
  >(() => parseDiscoverSourceType(searchParams.get("source_type")));
  const [loading, setLoading] = useState(false);
  const [shelfLoading, setShelfLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [localShelfItemCounts, setLocalShelfItemCounts] = useState<
    Record<number, number | null>
  >({});
  const [discoverItemCountBySourceId, setDiscoverItemCountBySourceId] =
    useState<Record<string, number | null>>({});
  const [discoverPreviewCoversBySourceId, setDiscoverPreviewCoversBySourceId] =
    useState<Record<string, string[]>>({});
  const [isMobileDiscoverLayout, setIsMobileDiscoverLayout] = useState(() => {
    if (typeof window === "undefined") {
      return false;
    }
    return window.matchMedia("(max-width: 767px)").matches;
  });
  const discoverCountInFlightRef = useRef<Set<string>>(new Set());
  const discoverDeckRef = useRef<HTMLDivElement | null>(null);
  const discoverDeckItemExtentRef = useRef(0);
  const discoverDeckLastScrollTopRef = useRef(0);
  const discoverDeckTouchIntentRef = useRef(false);
  const discoverDeckDragRef = useRef({
    active: false,
    lastX: 0,
  });
  const shelfRequestVersionRef = useRef(0);
  const shelfPrefetchInFlightRef = useRef<Set<number>>(new Set());
  const shelfItemsBySubscriptionRef = useRef<Record<number, SourceShelfItem[]>>(
    {},
  );
  const shelfCoverBySubscriptionRef = useRef<
    Record<number, Record<number, string>>
  >({});
  const previousCacheScopeRef = useRef<string | null>(null);

  const effectiveSubscriptions = useMemo(
    () =>
      subscriptions.filter((sub) =>
        shouldIncludeSubscriptionInLibrary({
          sourceId: sub.source_id,
          localShelfItemCount: localShelfItemCounts[sub.subscription_id],
          isDesktopRuntime: desktopRuntime,
          backendOverrideEnabled: settings.backendOverrideEnabled,
        }),
      ),
    [
      desktopRuntime,
      localShelfItemCounts,
      settings.backendOverrideEnabled,
      subscriptions,
    ],
  );

  const activeSub = useMemo(
    () =>
      effectiveSubscriptions.find(
        (item) => item.subscription_id === activeSubId,
      ) ?? null,
    [activeSubId, effectiveSubscriptions],
  );

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const targetElement = event.target as HTMLElement | null;
      if (!targetElement?.closest("[data-download-menu-root='true']")) {
        setOpenDownloadMenuItemId(null);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenDownloadMenuItemId(null);
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const media = window.matchMedia("(max-width: 767px)");
    const handleChange = () => {
      setIsMobileDiscoverLayout(media.matches);
    };
    handleChange();
    media.addEventListener("change", handleChange);
    return () => {
      media.removeEventListener("change", handleChange);
    };
  }, []);

  const isDiscoverMode = searchParams.get("tab") === "discover";
  const discoverSourceTypeParam = searchParams.get("source_type");
  const sourcesPageTab = isDiscoverMode ? "discover" : "library";
  const topNavActiveTab = "sources" as const;
  const isPodcastSourceActive =
    !isDiscoverMode && activeSub?.source_type === "podcast";
  const subscribedSourceIds = useMemo(() => {
    return new Set(subscriptions.map((sub) => sub.source_id));
  }, [subscriptions]);
  const subscriptionBySourceId = useMemo(() => {
    const map = new Map<string, SourceSubscriptionItem>();
    for (const sub of subscriptions) {
      map.set(sub.source_id, sub);
    }
    return map;
  }, [subscriptions]);
  const effectiveDiscoverItems = discoverItems;
  const filteredDiscoverItems = useMemo(() => {
    if (discoverSourceTypeFilter === "all") {
      return effectiveDiscoverItems;
    }
    return effectiveDiscoverItems.filter(
      (item) => item.source_type === discoverSourceTypeFilter,
    );
  }, [discoverSourceTypeFilter, effectiveDiscoverItems]);

  const loopedDiscoverItems = useMemo(() => {
    if (filteredDiscoverItems.length <= 1) {
      return filteredDiscoverItems;
    }
    return [
      ...filteredDiscoverItems,
      ...filteredDiscoverItems,
      ...filteredDiscoverItems,
    ];
  }, [filteredDiscoverItems]);

  const discoverCountByType = useMemo(() => {
    return effectiveDiscoverItems.reduce<
      Record<"all" | "reading" | "podcast" | "audiobook", number>
    >(
      (acc, item) => {
        acc.all += 1;
        acc[item.source_type] += 1;
        return acc;
      },
      {
        all: 0,
        reading: 0,
        podcast: 0,
        audiobook: 0,
      },
    );
  }, [effectiveDiscoverItems]);

  const subscribedVisibleDiscoverCount = useMemo(() => {
    return filteredDiscoverItems.filter((item) =>
      subscribedSourceIds.has(item.source_id),
    ).length;
  }, [filteredDiscoverItems, subscribedSourceIds]);

  const measureDiscoverDeckItemExtent = useCallback(() => {
    const container = discoverDeckRef.current;
    if (!container || typeof window === "undefined") {
      return 0;
    }

    const firstCard = container.querySelector<HTMLElement>(
      "[data-discover-loop-card='true']",
    );
    if (!firstCard) {
      return 0;
    }

    const computedStyle = window.getComputedStyle(container);
    const gapRaw = isMobileDiscoverLayout
      ? computedStyle.rowGap || computedStyle.gap
      : computedStyle.columnGap || computedStyle.gap;
    const parsedGap = Number.parseFloat(gapRaw || "0");
    const gap = Number.isFinite(parsedGap) ? parsedGap : 0;
    const cardSize = isMobileDiscoverLayout
      ? firstCard.getBoundingClientRect().height
      : firstCard.getBoundingClientRect().width;
    const extent = cardSize + gap;
    discoverDeckItemExtentRef.current = extent;
    return extent;
  }, [isMobileDiscoverLayout]);

  const normalizeDiscoverDeckOffset = useCallback(
    (offset: number, loopSpan: number) => {
      if (!Number.isFinite(offset) || loopSpan <= 0) {
        return offset;
      }

      let normalized = offset;
      while (normalized < loopSpan * 0.25) {
        normalized += loopSpan;
      }
      while (normalized > loopSpan * 1.75) {
        normalized -= loopSpan;
      }
      return normalized;
    },
    [],
  );

  const handleDiscoverDeckLoop = useCallback(() => {
    const container = discoverDeckRef.current;
    if (!container || filteredDiscoverItems.length <= 1) {
      return;
    }
    if (!isMobileDiscoverLayout && discoverDeckDragRef.current.active) {
      return;
    }

    const extent =
      discoverDeckItemExtentRef.current > 0
        ? discoverDeckItemExtentRef.current
        : measureDiscoverDeckItemExtent();
    if (extent <= 0) {
      return;
    }

    const loopSpan = extent * filteredDiscoverItems.length;
    if (loopSpan <= 0) {
      return;
    }

    if (isMobileDiscoverLayout) {
      const offset = container.scrollTop;
      const normalized = normalizeDiscoverDeckOffset(offset, loopSpan);
      if (Math.abs(normalized - offset) > 0.5) {
        container.scrollTop = normalized;
      }
      return;
    }

    const offset = container.scrollLeft;
    const normalized = normalizeDiscoverDeckOffset(offset, loopSpan);
    if (Math.abs(normalized - offset) > 0.5) {
      container.scrollLeft = normalized;
    }
  }, [
    filteredDiscoverItems.length,
    isMobileDiscoverLayout,
    measureDiscoverDeckItemExtent,
    normalizeDiscoverDeckOffset,
  ]);

  const handleDiscoverDeckScroll = useCallback(
    (event: UIEvent<HTMLDivElement>) => {
      handleDiscoverDeckLoop();
      if (!isDiscoverMode || !isMobileDiscoverLayout) {
        return;
      }

      const nextTop = event.currentTarget.scrollTop;
      const prevTop = discoverDeckLastScrollTopRef.current;
      discoverDeckLastScrollTopRef.current = nextTop;

      if (!discoverDeckTouchIntentRef.current) {
        return;
      }

      if (Math.abs(nextTop - prevTop) < 4) {
        return;
      }

      setIsMobileDiscoverSearchCollapsed(true);
    },
    [handleDiscoverDeckLoop, isDiscoverMode, isMobileDiscoverLayout],
  );

  const handleDiscoverDeckWheel = useCallback(
    (event: WheelEvent<HTMLDivElement>) => {
      if (isMobileDiscoverLayout) {
        return;
      }

      const horizontalIntent = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      if (horizontalIntent) {
        return;
      }

      event.preventDefault();
      event.currentTarget.scrollLeft += event.deltaY;
    },
    [isMobileDiscoverLayout],
  );

  const handleDiscoverDeckMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (isMobileDiscoverLayout) {
        return;
      }
      if (event.button !== 0) {
        return;
      }
      if (isInteractiveDragTarget(event.target)) {
        return;
      }

      const container = discoverDeckRef.current;
      if (!container) {
        return;
      }

      discoverDeckDragRef.current = {
        active: true,
        lastX: event.clientX,
      };
      container.classList.add("cursor-grabbing");
      event.preventDefault();
    },
    [isMobileDiscoverLayout],
  );

  useEffect(() => {
    if (isMobileDiscoverLayout || typeof window === "undefined") {
      return;
    }

    const handleMouseMove = (event: MouseEvent) => {
      const dragState = discoverDeckDragRef.current;
      if (!dragState.active) {
        return;
      }
      const container = discoverDeckRef.current;
      if (!container) {
        return;
      }

      const deltaX = event.clientX - dragState.lastX;
      dragState.lastX = event.clientX;
      container.scrollLeft -= deltaX;

      if (filteredDiscoverItems.length > 1) {
        const extent =
          discoverDeckItemExtentRef.current > 0
            ? discoverDeckItemExtentRef.current
            : measureDiscoverDeckItemExtent();
        if (extent > 0) {
          const loopSpan = extent * filteredDiscoverItems.length;
          const normalized = normalizeDiscoverDeckOffset(
            container.scrollLeft,
            loopSpan,
          );
          if (Math.abs(normalized - container.scrollLeft) > 0.5) {
            container.scrollLeft = normalized;
          }
        }
      }

      event.preventDefault();
    };

    const endDrag = () => {
      if (!discoverDeckDragRef.current.active) {
        return;
      }
      discoverDeckDragRef.current = {
        active: false,
        lastX: 0,
      };
      const container = discoverDeckRef.current;
      container?.classList.remove("cursor-grabbing");
      handleDiscoverDeckLoop();
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", endDrag);
    window.addEventListener("blur", endDrag);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", endDrag);
      window.removeEventListener("blur", endDrag);
    };
  }, [
    filteredDiscoverItems.length,
    handleDiscoverDeckLoop,
    isMobileDiscoverLayout,
    measureDiscoverDeckItemExtent,
    normalizeDiscoverDeckOffset,
  ]);

  useEffect(() => {
    if (!isDiscoverMode) return;
    setDiscoverSourceTypeFilter(
      parseDiscoverSourceType(discoverSourceTypeParam),
    );
  }, [discoverSourceTypeParam, isDiscoverMode]);

  useEffect(() => {
    if (!isDiscoverMode) return;
    setDiscoverInput(discoverQueryParam);
    setDiscoverQuery(discoverQueryParam.trim());
  }, [discoverQueryParam, isDiscoverMode]);

  useEffect(() => {
    if (!isDiscoverMode || typeof window === "undefined") {
      return;
    }

    const container = discoverDeckRef.current;
    if (!container || filteredDiscoverItems.length <= 1) {
      discoverDeckItemExtentRef.current = 0;
      if (container) {
        if (isMobileDiscoverLayout) {
          container.scrollTop = 0;
        } else {
          container.scrollLeft = 0;
        }
      }
      return;
    }

    const frameId = window.requestAnimationFrame(() => {
      const extent = measureDiscoverDeckItemExtent();
      if (extent <= 0) {
        return;
      }
      const loopSpan = extent * filteredDiscoverItems.length;
      const initialOffset = extent * filteredDiscoverItems.length;
      if (isMobileDiscoverLayout) {
        container.scrollTop = normalizeDiscoverDeckOffset(
          initialOffset,
          loopSpan,
        );
      } else {
        container.scrollLeft = normalizeDiscoverDeckOffset(
          initialOffset,
          loopSpan,
        );
      }
    });

    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [
    filteredDiscoverItems,
    isDiscoverMode,
    isMobileDiscoverLayout,
    measureDiscoverDeckItemExtent,
    normalizeDiscoverDeckOffset,
  ]);

  useEffect(() => {
    if (!isDiscoverMode || typeof window === "undefined") {
      return;
    }

    const container = discoverDeckRef.current;
    if (!container || filteredDiscoverItems.length <= 1) {
      return;
    }

    const realign = () => {
      const current = isMobileDiscoverLayout
        ? container.scrollTop
        : container.scrollLeft;
      const extent = measureDiscoverDeckItemExtent();
      if (extent <= 0) {
        return;
      }

      const loopSpan = extent * filteredDiscoverItems.length;
      const normalized = normalizeDiscoverDeckOffset(current, loopSpan);
      if (Math.abs(normalized - current) <= 0.5) {
        return;
      }

      if (isMobileDiscoverLayout) {
        container.scrollTop = normalized;
      } else {
        container.scrollLeft = normalized;
      }
    };

    const frameId = window.requestAnimationFrame(realign);
    window.addEventListener("resize", realign);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener("resize", realign);
    };
  }, [
    filteredDiscoverItems.length,
    isDiscoverMode,
    isMobileDiscoverLayout,
    measureDiscoverDeckItemExtent,
    normalizeDiscoverDeckOffset,
  ]);

  useEffect(() => {
    if (isMobileDiscoverLayout) {
      discoverDeckDragRef.current = {
        active: false,
        lastX: 0,
      };
      discoverDeckRef.current?.classList.remove("cursor-grabbing");
    }
  }, [isMobileDiscoverLayout]);

  useEffect(() => {
    if (!isDiscoverMode || !isMobileDiscoverLayout) {
      setIsMobileDiscoverSearchCollapsed(false);
      discoverDeckTouchIntentRef.current = false;
      discoverDeckLastScrollTopRef.current = 0;
      return;
    }

    const container = discoverDeckRef.current;
    discoverDeckLastScrollTopRef.current = container?.scrollTop ?? 0;
  }, [isDiscoverMode, isMobileDiscoverLayout]);

  const downloadByItemId = useMemo(() => {
    const rank = (status: string) => {
      switch (status) {
        case "downloading":
          return 6;
        case "queued":
          return 5;
        case "completed":
          return 4;
        case "missing":
          return 3;
        case "failed":
          return 2;
        case "deleted":
          return 1;
        default:
          return 0;
      }
    };

    const map = new Map<number, SourceDownloadItem>();
    for (const item of downloads) {
      const existing = map.get(item.item_db_id);
      if (!existing || rank(item.status) > rank(existing.status)) {
        map.set(item.item_db_id, item);
      }
    }
    return map;
  }, [downloads]);

  const getBookAccent = (seed: string) => {
    const n = seed.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
    const variants = [
      "from-accent-primary/90 to-accent-secondary/75",
      "from-accent-secondary/90 to-semantic-info/75",
      "from-semantic-success/90 to-accent-primary/70",
      "from-semantic-warning/90 to-accent-primary/70",
      "from-semantic-info/85 to-accent-secondary/80",
    ];
    return variants[n % variants.length];
  };

  const getBookMonogram = (title: string) => {
    const words = title.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return "BK";
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return `${words[0][0] ?? "B"}${words[1][0] ?? "K"}`.toUpperCase();
  };

  const formatModeLabel = (mode: string) => {
    if (mode === "sentence_study") return "Sentence Study";
    return mode.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
  };

  const getModeIcon = (mode: string) => {
    const key = mode.toLowerCase();
    if (
      key.includes("listen") ||
      key.includes("audio") ||
      key.includes("podcast")
    ) {
      return Headphones;
    }
    if (
      key.includes("voice") ||
      key.includes("speak") ||
      key.includes("conversation") ||
      key.includes("roleplay")
    ) {
      return Mic;
    }
    return BookOpen;
  };

  const getModeCapabilityRank = (capability: string) => {
    if (capability === "native") return 3;
    if (capability === "derivable") return 2;
    if (capability === "unsupported") return 1;
    return 0;
  };

  const getModeCapabilityTone = (capability: string) => {
    if (capability === "native") {
      return "border-accent-primary/45 bg-accent-primary/10 text-accent-primary";
    }
    return "border-border-default bg-bg-surface text-text-secondary";
  };

  const formatItemTime = (
    item: SourceShelfItem,
    download: SourceDownloadItem | null,
  ) => {
    const value =
      download?.updated_at ||
      download?.created_at ||
      item.published_at ||
      item.updated_at;
    if (!value) {
      return "No local timestamp";
    }
    const ts = new Date(value);
    if (Number.isNaN(ts.getTime())) {
      return "No local timestamp";
    }
    return ts.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  };

  const loadSubscriptions = async () => {
    const data = await sourcesApi.listSubscriptions();
    const items = Array.isArray(data.items) ? data.items : [];
    setSubscriptions(items);
    if (items.length > 0) {
      setActiveSubId((prev) => prev ?? items[0].subscription_id);
      return;
    }
    setActiveSubId(null);
    setShelfLoading(false);
    setShelfItems([]);
  };

  useEffect(() => {
    const localSubs = subscriptions.filter((sub) =>
      isBuiltinLocalSource(sub.source_id),
    );
    if (localSubs.length === 0) {
      setLocalShelfItemCounts({});
      return;
    }

    let cancelled = false;
    void (async () => {
      const entries = await Promise.all(
        localSubs.map(async (sub) => {
          try {
            const data = await sourcesApi.getShelf(sub.subscription_id, {
              includeCover: false,
            });
            const count = Array.isArray(data.items) ? data.items.length : 0;
            return [sub.subscription_id, count] as const;
          } catch {
            return [sub.subscription_id, null] as const;
          }
        }),
      );

      if (cancelled) return;
      setLocalShelfItemCounts(Object.fromEntries(entries));
    })();

    return () => {
      cancelled = true;
    };
  }, [subscriptions]);

  useEffect(() => {
    if (effectiveSubscriptions.length === 0) {
      setActiveSubId(null);
      setShelfItems([]);
      return;
    }

    const currentIsVisible = effectiveSubscriptions.some(
      (sub) => sub.subscription_id === activeSubId,
    );
    if (!currentIsVisible) {
      setActiveSubId(effectiveSubscriptions[0].subscription_id);
    }
  }, [activeSubId, effectiveSubscriptions]);

  const loadDiscover = async (query?: string) => {
    const normalizedQuery = query?.trim();
    const discover = await sourcesApi.discoverSources(
      normalizedQuery ? normalizedQuery : undefined,
    );
    setDiscoverItems(Array.isArray(discover.items) ? discover.items : []);
  };

  const mergeShelfCoverCache = useCallback(
    (subscriptionId: number, items: SourceShelfItem[]): SourceShelfItem[] => {
      const coverMap =
        shelfCoverBySubscriptionRef.current[subscriptionId] || {};
      if (Object.keys(coverMap).length === 0) {
        return items;
      }
      return items.map((item) => ({
        ...item,
        cover_url: coverMap[item.item_db_id] ?? item.cover_url ?? null,
      }));
    },
    [],
  );

  const fetchShelfItems = useCallback(
    async (subscriptionId: number, options?: { includeCover?: boolean }) => {
      const includeCover = options?.includeCover !== false;
      const data = await sourcesApi.getShelf(subscriptionId, { includeCover });
      const items = Array.isArray(data.items) ? data.items : [];

      if (includeCover) {
        const coverMap: Record<number, string> = {};
        for (const item of items) {
          const cover =
            typeof item.cover_url === "string" ? item.cover_url.trim() : "";
          if (!cover) continue;
          coverMap[item.item_db_id] = cover;
        }
        shelfCoverBySubscriptionRef.current = {
          ...shelfCoverBySubscriptionRef.current,
          [subscriptionId]: coverMap,
        };
        return items;
      }

      return mergeShelfCoverCache(subscriptionId, items);
    },
    [mergeShelfCoverCache],
  );

  const hydrateShelfCovers = useCallback(
    async (subscriptionId: number) => {
      try {
        const itemsWithCover = await fetchShelfItems(subscriptionId, {
          includeCover: true,
        });
        const merged = mergeShelfCoverCache(subscriptionId, itemsWithCover);
        shelfItemsBySubscriptionRef.current = {
          ...shelfItemsBySubscriptionRef.current,
          [subscriptionId]: merged,
        };

        setShelfItems((prev) => {
          if (activeSubId !== subscriptionId) {
            return prev;
          }
          return mergeShelfCoverCache(subscriptionId, prev);
        });
      } catch {
        // ignore cover hydration errors; lightweight shelf is already rendered
      }
    },
    [activeSubId, fetchShelfItems, mergeShelfCoverCache],
  );

  const loadDownloads = useCallback(async () => {
    const data = await sourcesApi.listDownloads();
    setDownloads(Array.isArray(data.items) ? data.items : []);
  }, []);

  useEffect(() => {
    if (isDiscoverMode || effectiveSubscriptions.length === 0) {
      return;
    }

    let cancelled = false;
    void (async () => {
      const targets = effectiveSubscriptions.filter((sub) => {
        if (sub.subscription_id === activeSubId) {
          return false;
        }
        if (sub.source_type === "podcast") {
          return false;
        }
        if (shelfItemsBySubscriptionRef.current[sub.subscription_id]) {
          return false;
        }
        if (shelfPrefetchInFlightRef.current.has(sub.subscription_id)) {
          return false;
        }
        return true;
      });

      for (const sub of targets) {
        if (cancelled) {
          return;
        }
        shelfPrefetchInFlightRef.current.add(sub.subscription_id);
        try {
          const prefetchedItems = await fetchShelfItems(sub.subscription_id, {
            includeCover: false,
          });
          if (cancelled) {
            return;
          }
          shelfItemsBySubscriptionRef.current = {
            ...shelfItemsBySubscriptionRef.current,
            [sub.subscription_id]: prefetchedItems,
          };
        } catch {
          // ignore prefetch failures; active selection still fetches on demand
        } finally {
          shelfPrefetchInFlightRef.current.delete(sub.subscription_id);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeSubId, effectiveSubscriptions, fetchShelfItems, isDiscoverMode]);

  useEffect(() => {
    if (previousCacheScopeRef.current === null) {
      previousCacheScopeRef.current = cacheScopeKey;
      return;
    }
    if (previousCacheScopeRef.current === cacheScopeKey) {
      return;
    }

    previousCacheScopeRef.current = cacheScopeKey;
    shelfRequestVersionRef.current = 0;
    discoverCountInFlightRef.current = new Set();
    shelfPrefetchInFlightRef.current = new Set();
    shelfItemsBySubscriptionRef.current = {};
    shelfCoverBySubscriptionRef.current = {};

    setSubscriptions([]);
    setDiscoverItems([]);
    setActiveSubId(null);
    setShelfItems([]);
    setDownloads([]);
    setStartingDownloadItemIds(new Set());
    setOpenDownloadMenuItemId(null);
    setLocalShelfItemCounts({});
    setDiscoverItemCountBySourceId({});
    setDiscoverPreviewCoversBySourceId({});
    setMessage(null);
  }, [cacheScopeKey]);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      setMessage(null);
      try {
        await Promise.all([loadSubscriptions(), loadDownloads()]);
      } catch (error) {
        setMessage(
          error instanceof Error ? error.message : "Failed to load sources.",
        );
      } finally {
        setLoading(false);
      }
    })();
  }, [cacheScopeKey, loadDownloads]);

  useEffect(() => {
    if (!isDiscoverMode) return;
    let cancelled = false;
    void (async () => {
      setDiscoverLoading(true);
      try {
        await loadDiscover(discoverQuery);
      } catch (error) {
        if (!cancelled) {
          setMessage(
            error instanceof Error ? error.message : "Failed to load sources.",
          );
        }
      } finally {
        if (!cancelled) {
          setDiscoverLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [discoverQuery, isDiscoverMode]);

  useEffect(() => {
    if (!isDiscoverMode || effectiveDiscoverItems.length === 0) {
      return;
    }

    const targets = effectiveDiscoverItems.filter((item) => {
      const hasCount =
        discoverItemCountBySourceId[item.source_id] !== undefined;
      const hasPreviewCovers =
        discoverPreviewCoversBySourceId[item.source_id] !== undefined;
      if (item.source_type === "podcast") {
        if (hasCount) {
          return false;
        }
      } else if (hasCount && hasPreviewCovers) {
        return false;
      }
      if (discoverCountInFlightRef.current.has(item.source_id)) {
        return false;
      }
      return true;
    });

    if (targets.length === 0) {
      return;
    }

    const inFlightSet = discoverCountInFlightRef.current;
    targets.forEach((item) => {
      inFlightSet.add(item.source_id);
    });

    let cancelled = false;
    void (async () => {
      const updates: Record<string, number | null> = {};
      const coverUpdates: Record<string, string[]> = {};

      await Promise.all(
        targets.map(async (item) => {
          let count: number | null = null;
          let previewCovers: string[] = [];
          const linkedSubscription = subscriptionBySourceId.get(item.source_id);

          if (linkedSubscription) {
            try {
              const shelf = await sourcesApi.getShelf(
                linkedSubscription.subscription_id,
              );
              if (Array.isArray(shelf.items)) {
                count = shelf.items.length;
                previewCovers = shelf.items
                  .map((entry) => resolveCoverImageUrl(entry?.cover_url))
                  .filter(
                    (cover): cover is string =>
                      typeof cover === "string" && cover.length > 0,
                  );
              }
            } catch {
              count = null;
            }
          }

          if (
            item.source_type !== "podcast" &&
            (count === null || previewCovers.length === 0)
          ) {
            try {
              const detail = await sourcesApi.getDiscoverSourceDetail(
                item.source_id,
              );
              const detailJson = detail?.source?.detail_json;
              count = parseDiscoverDetailItemCount(detailJson);
              const itemsUrl =
                detailJson && typeof detailJson === "object"
                  ? (detailJson as Record<string, unknown>).items_url
                  : undefined;
              const normalizedItemsUrl =
                typeof itemsUrl === "string" ? itemsUrl.trim() : "";
              if (
                normalizedItemsUrl &&
                (count === null || previewCovers.length === 0)
              ) {
                const response = await fetch(normalizedItemsUrl, {
                  credentials: "omit",
                });
                if (response.ok) {
                  const payload = (await response.json()) as unknown;
                  count = parseDiscoverSourceItemCount(payload);
                  const resolvedPayloadCovers =
                    parseDiscoverSourceCoverCandidates(payload)
                      .map((cover) => resolveCoverImageUrl(cover))
                      .filter(
                        (cover): cover is string =>
                          typeof cover === "string" && cover.length > 0,
                      );
                  if (resolvedPayloadCovers.length > 0) {
                    previewCovers = Array.from(
                      new Set([...previewCovers, ...resolvedPayloadCovers]),
                    );
                  }
                }
              }
            } catch {
              count = null;
            }
          }

          updates[item.source_id] = count;
          if (item.source_type !== "podcast") {
            coverUpdates[item.source_id] = pickRandomDistinct(previewCovers, 3);
          }
        }),
      );

      targets.forEach((item) => {
        inFlightSet.delete(item.source_id);
      });

      if (cancelled || Object.keys(updates).length === 0) {
        return;
      }
      setDiscoverItemCountBySourceId((prev) => ({
        ...prev,
        ...updates,
      }));
      setDiscoverPreviewCoversBySourceId((prev) => ({
        ...prev,
        ...coverUpdates,
      }));
    })();

    return () => {
      cancelled = true;
      targets.forEach((item) => {
        inFlightSet.delete(item.source_id);
      });
    };
  }, [
    discoverItemCountBySourceId,
    discoverPreviewCoversBySourceId,
    effectiveDiscoverItems,
    isDiscoverMode,
    subscriptionBySourceId,
  ]);

  useEffect(() => {
    const requestVersion = nextShelfRequestVersion(shelfRequestVersionRef);
    if (activeSubId === null || isDiscoverMode || isPodcastSourceActive) {
      setShelfLoading(false);
      return;
    }
    const requestSubscriptionId = activeSubId;
    const cachedItems =
      shelfItemsBySubscriptionRef.current[requestSubscriptionId] || null;
    if (cachedItems) {
      setShelfItems(cachedItems);
      setShelfLoading(false);
    } else {
      setShelfItems([]);
      setShelfLoading(true);
    }

    let cancelled = false;
    void (async () => {
      try {
        const nextItems = await fetchShelfItems(requestSubscriptionId, {
          includeCover: false,
        });
        if (
          !shouldApplyShelfResponse({
            requestVersion,
            latestRequestVersion: shelfRequestVersionRef.current,
            requestSubscriptionId,
            activeSubscriptionId: activeSubId,
          })
        ) {
          return;
        }
        shelfItemsBySubscriptionRef.current = {
          ...shelfItemsBySubscriptionRef.current,
          [requestSubscriptionId]: nextItems,
        };
        setShelfItems(nextItems);
        setShelfLoading(false);

        const hasInlineCover = nextItems.some((item) => {
          if (typeof item.cover_url !== "string") return false;
          return item.cover_url.trim().length > 0;
        });
        if (!hasInlineCover) {
          void hydrateShelfCovers(requestSubscriptionId);
        }
      } catch (error) {
        if (cancelled) {
          return;
        }
        setMessage(
          error instanceof Error ? error.message : "Failed to load shelf.",
        );
      } finally {
        if (
          shouldApplyShelfResponse({
            requestVersion,
            latestRequestVersion: shelfRequestVersionRef.current,
            requestSubscriptionId,
            activeSubscriptionId: activeSubId,
          })
        ) {
          setShelfLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeSubId, hydrateShelfCovers, isDiscoverMode, isPodcastSourceActive]);

  useEffect(() => {
    if (isDiscoverMode) {
      setOpenDownloadMenuItemId(null);
      return;
    }

    if (openDownloadMenuItemId !== null) {
      const downloadHintStillVisible = shelfItems.some(
        (item) => item.item_db_id === openDownloadMenuItemId,
      );
      if (!downloadHintStillVisible) {
        setOpenDownloadMenuItemId(null);
      }
    }
  }, [isDiscoverMode, openDownloadMenuItemId, shelfItems]);

  const subscribeSource = async (sourceId: string) => {
    setMessage(null);
    try {
      const response = await sourcesApi.createSubscription(sourceId);
      const createdSubscriptionId =
        response.subscription?.subscription_id ?? null;
      await loadSubscriptions();
      await loadDownloads();
      await loadDiscover(discoverQuery);
      return createdSubscriptionId;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Subscribe failed.");
      return null;
    }
  };

  const syncDiscoverParams = ({
    sourceType = discoverSourceTypeFilter,
    query = discoverQuery,
  }: {
    sourceType?: "all" | "reading" | "podcast" | "audiobook";
    query?: string;
  }) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set("tab", "discover");
    if (sourceType === "all") {
      nextParams.delete("source_type");
    } else {
      nextParams.set("source_type", sourceType);
    }

    const normalizedQuery = query.trim();
    if (normalizedQuery) {
      nextParams.set("q", normalizedQuery);
    } else {
      nextParams.delete("q");
    }

    setSearchParams(nextParams, { replace: true });
  };

  const handleSourcesTabSwitch = (nextTab: "library" | "discover") => {
    if (sourcesPageTab === nextTab) {
      return;
    }

    const nextParams = new URLSearchParams(searchParams);
    nextParams.set("tab", nextTab);

    if (nextTab === "library") {
      nextParams.delete("q");
      nextParams.delete("source_type");
    } else {
      const normalizedQuery = discoverQuery.trim();
      if (normalizedQuery) {
        nextParams.set("q", normalizedQuery);
      } else {
        nextParams.delete("q");
      }

      if (discoverSourceTypeFilter === "all") {
        nextParams.delete("source_type");
      } else {
        nextParams.set("source_type", discoverSourceTypeFilter);
      }
    }

    setSearchParams(nextParams);
  };

  const handleSubscribe = async (sourceId: string) => {
    setPendingSubscribeSourceId(sourceId);
    try {
      await subscribeSource(sourceId);
    } finally {
      setPendingSubscribeSourceId(null);
    }
  };

  const handleDiscoverSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextQuery = discoverInput.trim();
    setDiscoverQuery(nextQuery);
    syncDiscoverParams({ query: nextQuery });
  };

  const handleClearDiscoverSearch = () => {
    if (!discoverInput && !discoverQuery) return;
    setDiscoverInput("");
    setDiscoverQuery("");
    syncDiscoverParams({ query: "" });
  };

  const handleDiscoverSourceTypeFilterChange = (
    nextFilter: "all" | "reading" | "podcast" | "audiobook",
  ) => {
    setDiscoverSourceTypeFilter(nextFilter);
    syncDiscoverParams({ sourceType: nextFilter });
  };

  const handleRefresh = async () => {
    if (!activeSubId) return;
    setLoading(true);
    setShelfLoading(true);
    setMessage(null);
    try {
      await sourcesApi.refreshShelf(activeSubId);
      const nextItems = await fetchShelfItems(activeSubId, {
        includeCover: false,
      });
      shelfItemsBySubscriptionRef.current = {
        ...shelfItemsBySubscriptionRef.current,
        [activeSubId]: nextItems,
      };
      setShelfItems(nextItems);
      void hydrateShelfCovers(activeSubId);
      await loadDownloads();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Refresh failed.");
    } finally {
      setShelfLoading(false);
      setLoading(false);
    }
  };

  const handleOpen = useCallback(
    async (itemDbId: number, mode: string) => {
      try {
        const data = await sourcesApi.openItem(itemDbId, mode);
        const query = new URLSearchParams(data.query ?? {}).toString();
        navigate(query ? `${data.path}?${query}` : data.path);
      } catch (error) {
        setMessage(
          error instanceof Error ? error.message : "Failed to open mode.",
        );
      }
    },
    [navigate],
  );

  const handleDownload = useCallback(
    (itemDbId: number) => {
      let shouldStart = false;
      setStartingDownloadItemIds((prev) => {
        if (prev.has(itemDbId)) {
          return prev;
        }
        shouldStart = true;
        return new Set(prev).add(itemDbId);
      });
      if (!shouldStart) {
        return;
      }

      setMessage(null);

      const pollTimer = window.setInterval(() => {
        void loadDownloads();
      }, 1200);

      void sourcesApi
        .startDownload(itemDbId)
        .then(async () => {
          await loadDownloads();
        })
        .catch((error: unknown) => {
          setMessage(
            error instanceof Error
              ? error.message
              : "Failed to start download.",
          );
        })
        .finally(() => {
          window.clearInterval(pollTimer);
          setStartingDownloadItemIds((prev) => {
            const next = new Set(prev);
            next.delete(itemDbId);
            return next;
          });
        });
    },
    [loadDownloads],
  );

  const handleUnsubscribe = async (subscriptionId: number) => {
    if (!subscriptionId) {
      return;
    }
    setPendingUnsubscribeSubscriptionId(subscriptionId);
    setMessage(null);
    try {
      await sourcesApi.deleteSubscription(subscriptionId);
      await loadSubscriptions();
      await loadDownloads();
      if (isDiscoverMode) {
        await loadDiscover(discoverQuery);
      }
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Unsubscribe failed.",
      );
    } finally {
      setPendingUnsubscribeSubscriptionId(null);
    }
  };

  const handleVerifyDownload = useCallback(
    async (downloadId: number) => {
      try {
        await sourcesApi.verifyDownload(downloadId, true);
        await loadDownloads();
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Verify failed.");
      }
    },
    [loadDownloads],
  );

  const handleDeleteDownload = useCallback(
    async (downloadId: number) => {
      try {
        await sourcesApi.deleteDownload(downloadId);
        await loadDownloads();
      } catch (error) {
        setMessage(
          error instanceof Error ? error.message : "Delete download failed.",
        );
      }
    },
    [loadDownloads],
  );

  const handleToggleDownloadMenu = useCallback((itemDbId: number) => {
    setOpenDownloadMenuItemId((prev) => (prev === itemDbId ? null : itemDbId));
  }, []);

  const handleCloseDownloadMenu = useCallback(() => {
    setOpenDownloadMenuItemId(null);
  }, []);

  const handleActiveSourceSelect = useCallback((subscriptionId: number) => {
    setActiveSubId(subscriptionId);
  }, []);

  if (loading && (!isDiscoverMode || discoverItems.length === 0)) {
    return (
      <div className="relative h-safe-viewport overflow-hidden bg-bg-base font-sans text-text-primary flex flex-col">
        <AppTopNav activeTab={topNavActiveTab} />
        <div className="relative flex-1 min-h-0 overflow-y-auto overscroll-y-contain">
          <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
          <div className="fixed inset-0 opacity-30 pointer-events-none">
            <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-accent-primary/15 via-transparent to-transparent blur-3xl" />
            <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-accent-secondary/15 via-transparent to-transparent blur-3xl" />
          </div>
          <div className="relative z-10 flex h-full items-center justify-center px-4 text-text-muted">
            Loading sources...
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-bg-base font-sans text-text-primary flex flex-col">
      <AppTopNav activeTab={topNavActiveTab} />
      <div
        className={`relative flex-1 min-h-0 ${
          isDiscoverMode
            ? "overflow-hidden"
            : "overflow-y-auto overscroll-y-contain"
        }`}
      >
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
        <div className="fixed inset-0 opacity-30 pointer-events-none">
          <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-accent-primary/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-accent-secondary/15 via-transparent to-transparent blur-3xl" />
        </div>
        <div
          className="fixed inset-0 opacity-[0.02] pointer-events-none"
          style={{
            backgroundImage:
              "linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)",
            backgroundSize: "80px 80px",
          }}
        />

        <div
          className={`relative z-10 mx-auto w-full max-w-6xl px-4 md:px-8 ${
            isDiscoverMode
              ? "flex h-full min-h-0 flex-col py-4 md:py-8"
              : "py-4 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:py-8 md:pb-12"
          }`}
        >
          <div className="mb-5 md:mb-6">
            <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
              <div>
                <h1 className="text-4xl font-serif font-bold tracking-tight text-text-primary md:text-5xl">
                  {isDiscoverMode ? "Discover Sources" : "Source Library"}
                </h1>
                <p className="mt-2 text-sm text-text-muted">
                  {isDiscoverMode
                    ? "Search providers, filter source types, and manage subscriptions."
                    : "Switch source, refresh shelf, and open learning modes."}
                </p>
              </div>
              <div className="inline-flex w-full items-center rounded-full border border-border-default bg-bg-elevated/85 p-1 md:w-auto">
                {(
                  [
                    ["library", "Library"],
                    ["discover", "Discover"],
                  ] as const
                ).map(([tabId, label]) => {
                  const active = sourcesPageTab === tabId;
                  return (
                    <button
                      key={`sources-header-${tabId}`}
                      type="button"
                      onClick={() => handleSourcesTabSwitch(tabId)}
                      className={`flex-1 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors md:flex-none md:min-w-[7rem] ${
                        active
                          ? "bg-accent-primary text-text-inverse"
                          : "text-text-muted hover:bg-bg-surface hover:text-text-primary"
                      }`}
                      aria-current={active ? "page" : undefined}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {message ? (
            <div className="mb-4 rounded-xl border border-border bg-bg-surface/95 px-4 py-3 text-sm text-text-muted shadow-lg backdrop-blur-xl">
              {message}
            </div>
          ) : null}

          {isDiscoverMode ? (
            <div className="flex min-h-0 flex-1 flex-col gap-4">
              <div className="rounded-2xl border border-border bg-bg-surface/95 p-4 shadow-xl backdrop-blur-xl md:p-5">
                {isMobileDiscoverLayout && isMobileDiscoverSearchCollapsed ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setIsMobileDiscoverSearchCollapsed(false)}
                      className="inline-flex min-h-10 flex-1 items-center justify-between gap-2 rounded-xl border border-border bg-bg-elevated px-3 py-2 text-left text-xs font-semibold text-text-secondary"
                    >
                      <span className="inline-flex min-w-0 items-center gap-2">
                        <Search className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          {discoverQuery
                            ? `Search: ${discoverQuery}`
                            : "Search & filters"}
                        </span>
                      </span>
                      <ChevronDown className="h-4 w-4 shrink-0 -rotate-90" />
                    </button>
                    <span className="rounded-full border border-border-default bg-bg-base px-2.5 py-1 text-[11px] font-semibold text-text-secondary">
                      {filteredDiscoverItems.length}
                    </span>
                  </div>
                ) : (
                  <>
                    <form
                      onSubmit={(event) => void handleDiscoverSearch(event)}
                      className="flex flex-col gap-2 sm:flex-row"
                    >
                      <div className="relative flex-1">
                        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
                        <input
                          type="text"
                          value={discoverInput}
                          onChange={(event) =>
                            setDiscoverInput(event.target.value)
                          }
                          placeholder="Search source providers..."
                          className="w-full rounded-xl border border-border bg-bg-elevated py-2 pl-9 pr-10 text-sm text-text-primary"
                        />
                        {discoverInput || discoverQuery ? (
                          <button
                            type="button"
                            onClick={handleClearDiscoverSearch}
                            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-text-muted transition-colors hover:bg-bg-surface hover:text-text-primary"
                            aria-label="Clear search"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        ) : null}
                      </div>
                      <button
                        type="submit"
                        className="inline-flex w-full items-center justify-center gap-1 rounded-xl bg-accent-primary px-3 py-2 text-xs font-semibold text-text-inverse disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
                        disabled={discoverLoading}
                      >
                        {discoverLoading ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : null}
                        Search
                      </button>
                    </form>

                    <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="rounded-full border border-border-default bg-bg-base px-2.5 py-1 font-semibold text-text-secondary">
                        {filteredDiscoverItems.length} visible
                      </span>
                      <span className="rounded-full border border-border-default bg-bg-base px-2.5 py-1 font-semibold text-text-secondary">
                        {subscribedVisibleDiscoverCount} subscribed
                      </span>
                      {discoverQuery ? (
                        <span className="rounded-full border border-accent-primary/25 bg-accent-primary/10 px-2.5 py-1 font-semibold text-accent-primary">
                          Query: {discoverQuery}
                        </span>
                      ) : null}
                      <span className="hidden text-text-muted md:inline">
                        Desktop: drag left/right. Mobile: vertical card scroll.
                      </span>
                    </div>

                    <div className="mt-3 -mx-1 flex items-center gap-2 overflow-x-auto px-1 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0">
                      {DISCOVER_FILTER_OPTIONS.map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() =>
                            handleDiscoverSourceTypeFilterChange(value)
                          }
                          className={`shrink-0 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-semibold sm:px-3 sm:text-xs ${
                            discoverSourceTypeFilter === value
                              ? "border-accent-primary bg-accent-primary text-text-inverse"
                              : "border-border-default bg-bg-surface text-text-secondary"
                          }`}
                        >
                          {label} ({discoverCountByType[value]})
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>

              <div className="relative min-h-0 flex-1 p-2 md:p-3">
                {filteredDiscoverItems.length > 0 ? (
                  <div className="relative h-full min-h-0">
                    <div
                      ref={discoverDeckRef}
                      onScroll={handleDiscoverDeckScroll}
                      onWheel={handleDiscoverDeckWheel}
                      onMouseDown={handleDiscoverDeckMouseDown}
                      onTouchStart={() => {
                        discoverDeckTouchIntentRef.current = true;
                      }}
                      onDragStart={(event) => event.preventDefault()}
                      className={`no-scrollbar flex h-full min-h-0 gap-4 ${
                        isMobileDiscoverLayout
                          ? "touch-pan-y flex-col overflow-y-auto overflow-x-hidden overscroll-y-contain px-1 py-1"
                          : "scroll-auto items-center overflow-x-auto overflow-y-hidden overscroll-x-contain px-2 cursor-grab select-none"
                      }`}
                    >
                      {loopedDiscoverItems.map((item, loopIndex) => {
                        const linkedSubscription = subscriptionBySourceId.get(
                          item.source_id,
                        );
                        const subscribed = subscribedSourceIds.has(
                          item.source_id,
                        );
                        const canUnsubscribe = Boolean(linkedSubscription);
                        const isSubscribePending =
                          pendingSubscribeSourceId === item.source_id;
                        const isUnsubscribePending =
                          linkedSubscription !== undefined &&
                          pendingUnsubscribeSubscriptionId !== null &&
                          pendingUnsubscribeSubscriptionId ===
                            linkedSubscription.subscription_id;
                        const isActionBusy =
                          isSubscribePending || isUnsubscribePending;
                        const modeOptions = (item.supports || []).filter(
                          (mode) => mode && mode !== item.source_type,
                        );
                        const displayModes = [item.source_type, ...modeOptions]
                          .filter(
                            (mode, index, list) => list.indexOf(mode) === index,
                          )
                          .slice(0, 3);
                        const bookCount =
                          discoverItemCountBySourceId[item.source_id];
                        const bookCountLabel =
                          typeof bookCount === "number"
                            ? bookCount.toLocaleString()
                            : bookCount === undefined
                              ? "..."
                              : "--";
                        const stackCoverClasses = [
                          "h-[4.5rem] w-[3.75rem] -translate-x-[120%] top-6 -rotate-[11deg]",
                          "h-[5rem] w-[4.25rem] -translate-x-1/2 top-4 z-10",
                          "h-[4.5rem] w-[3.75rem] translate-x-[20%] top-6 rotate-[11deg]",
                        ] as const;
                        const previewCovers =
                          discoverPreviewCoversBySourceId[item.source_id] ?? [];
                        const primaryCover = resolveCoverImageUrl(
                          item.cover_url,
                        );
                        const coverImages =
                          previewCovers.length > 0
                            ? previewCovers.slice(0, 3)
                            : primaryCover
                              ? [primaryCover]
                              : [];
                        const SourceTypeIcon = getModeIcon(item.source_type);
                        const sourceTypeTone =
                          item.source_type === "podcast"
                            ? "from-accent-secondary/20 via-accent-primary/10 to-semantic-info/20"
                            : item.source_type === "audiobook"
                              ? "from-semantic-warning/25 via-accent-primary/10 to-accent-secondary/20"
                              : "from-accent-primary/20 via-bg-surface/20 to-semantic-success/15";

                        return (
                          <article
                            key={`${item.source_id}-${loopIndex}`}
                            data-discover-loop-card="true"
                            className={`shrink-0 ${
                              isMobileDiscoverLayout
                                ? "h-[25.5rem] max-h-full w-[min(86vw,20rem)] self-center"
                                : "h-[min(100%,26.5rem)] w-[min(48vw,19.75rem)] max-w-[19.75rem]"
                            }`}
                          >
                            <div className="relative flex h-full flex-col overflow-hidden rounded-[1.35rem] border border-border-default/70 bg-bg-elevated/95 p-5 shadow-xl md:p-6">
                              <div
                                className={`pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-br ${sourceTypeTone}`}
                              />

                              <div className="relative z-10 flex items-center justify-between text-[11px] font-semibold text-text-muted">
                                <span className="inline-flex items-center gap-1.5 rounded-full border border-border-default bg-bg-base/90 px-2.5 py-1">
                                  <SourceTypeIcon className="h-3.5 w-3.5" />
                                  {formatSourceTypeLabel(item.source_type)}
                                </span>
                                <span className="inline-flex items-center gap-1.5 rounded-full border border-border-default bg-bg-base/92 px-2.5 py-1 tabular-nums text-text-secondary">
                                  <BookOpen className="h-3.5 w-3.5" />
                                  {bookCountLabel}
                                </span>
                              </div>

                              <div className="relative z-10 mt-4 text-center">
                                <h3 className="line-clamp-3 text-balance px-2 text-[1.2rem] font-semibold leading-snug text-text-primary md:text-[1.34rem]">
                                  {item.title}
                                </h3>
                                <p className="mt-2 line-clamp-2 px-2 text-sm text-text-muted">
                                  {item.summary || "No summary available."}
                                </p>
                              </div>

                              <div className="relative z-10 mt-5 flex items-start justify-center gap-5">
                                {displayModes.map((mode) => {
                                  const ModeIcon = getModeIcon(mode);
                                  return (
                                    <div
                                      key={`${item.source_id}-${mode}`}
                                      className="flex min-w-[4.6rem] flex-col items-center gap-1 text-center"
                                    >
                                      <ModeIcon className="h-5 w-5 text-text-secondary" />
                                      <span className="line-clamp-1 text-[11px] font-medium text-text-secondary">
                                        {formatModeLabel(mode)}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>

                              <div className="relative z-10 mt-5">
                                <button
                                  type="button"
                                  disabled={
                                    isActionBusy ||
                                    (subscribed && !canUnsubscribe)
                                  }
                                  onClick={() => {
                                    if (subscribed) {
                                      if (!canUnsubscribe) {
                                        return;
                                      }
                                      void handleUnsubscribe(
                                        linkedSubscription?.subscription_id ??
                                          0,
                                      );
                                      return;
                                    }
                                    void handleSubscribe(item.source_id);
                                  }}
                                  className={`inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                                    subscribed
                                      ? "border border-border-default bg-bg-base/85 text-text-secondary hover:bg-bg-surface"
                                      : "bg-accent-primary text-text-inverse hover:bg-accent-primary/90"
                                  }`}
                                  title={
                                    subscribed && canUnsubscribe
                                      ? "Click to unsubscribe"
                                      : undefined
                                  }
                                >
                                  {isActionBusy ? (
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                  ) : subscribed ? (
                                    <Check className="h-4 w-4 text-accent-primary" />
                                  ) : null}
                                  {subscribed ? "Subscribed" : "Subscribe"}
                                </button>
                              </div>

                              <div className="relative z-10 mt-auto pt-4">
                                <div className="relative mx-auto h-[6.2rem] w-[15rem] overflow-hidden">
                                  {stackCoverClasses.map(
                                    (coverClass, coverIndex) => {
                                      const coverTitle =
                                        coverIndex === 0
                                          ? item.title
                                          : `${item.title} ${coverIndex + 1}`;
                                      const tone = getBookAccent(
                                        `${item.source_id}-${coverIndex}`,
                                      );
                                      const imageUrl = coverImages[coverIndex];
                                      return (
                                        <div
                                          key={`${item.source_id}-stack-${coverIndex}`}
                                          className={`absolute left-1/2 overflow-hidden rounded-lg border border-bg-surface/70 shadow-md ${coverClass} ${
                                            imageUrl
                                              ? "bg-bg-surface"
                                              : `bg-gradient-to-br ${tone}`
                                          }`}
                                          style={{
                                            zIndex: coverIndex + 1,
                                            opacity:
                                              coverIndex === 1 ? 1 : 0.92,
                                          }}
                                        >
                                          {imageUrl ? (
                                            <img
                                              src={imageUrl}
                                              alt=""
                                              draggable={false}
                                              className="h-full w-full object-cover"
                                            />
                                          ) : (
                                            <>
                                              <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_14%,rgb(var(--color-bg-surface-rgb)/0.5),transparent_48%),radial-gradient(circle_at_82%_82%,rgb(var(--color-bg-surface-rgb)/0.28),transparent_45%)]" />
                                              <div className="absolute inset-x-1.5 top-1.5 rounded border border-border-default/60 bg-bg-surface/80 px-1 py-1">
                                                <p className="line-clamp-2 text-[7px] font-bold leading-tight text-text-primary">
                                                  {coverTitle}
                                                </p>
                                              </div>
                                            </>
                                          )}
                                          <div className="absolute inset-0 bg-gradient-to-t from-bg-overlay/25 via-transparent to-transparent" />
                                          <span className="absolute bottom-1.5 left-1.5 text-[10px] font-bold uppercase tracking-wide text-text-inverse/95">
                                            {getBookMonogram(coverTitle)}
                                          </span>
                                        </div>
                                      );
                                    },
                                  )}
                                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-bg-elevated/95 to-transparent" />
                                </div>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="flex h-full min-h-0 items-center rounded-[1.2rem] border border-dashed border-border-default bg-bg-surface/75 p-4 text-sm text-text-muted">
                    {discoverQuery
                      ? "No sources matched this query. Try clearing search or switching source type."
                      : "No sources in this category."}
                  </div>
                )}
              </div>
            </div>
          ) : effectiveSubscriptions.length > 0 ? (
            <>
              <div className="relative z-40 mb-5 rounded-2xl border border-border bg-bg-surface/95 p-4 shadow-xl backdrop-blur-xl">
                <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                  <div className="w-full md:max-w-xl">
                    <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-text-muted">
                      Active Source
                    </label>
                    <ActiveSourceSelector
                      activeSubId={activeSubId}
                      activeTitle={activeSub?.title ?? "Select source"}
                      activeSummary={
                        activeSub?.summary ||
                        (activeSub?.source_type
                          ? formatSourceTypeLabel(activeSub.source_type)
                          : "") ||
                        "No source selected"
                      }
                      subscriptions={effectiveSubscriptions}
                      onSelect={handleActiveSourceSelect}
                    />
                  </div>
                  {!isPodcastSourceActive ? (
                    <button
                      type="button"
                      onClick={() => void handleRefresh()}
                      className="inline-flex h-10 items-center justify-center rounded-full border border-accent-primary/40 bg-accent-primary px-5 text-sm font-semibold text-text-inverse shadow-lg shadow-accent-primary/20"
                      disabled={loading}
                    >
                      Refresh Shelf
                    </button>
                  ) : null}
                </div>
              </div>

              {isPodcastSourceActive ? (
                <div className="rounded-2xl border border-border bg-bg-surface/95 p-4 shadow-xl backdrop-blur-xl">
                  <PodcastChannelDiscovery
                    compact
                    onNotify={(msg) => {
                      setMessage(msg);
                    }}
                  />
                </div>
              ) : shelfLoading && shelfItems.length === 0 ? (
                <div className="flex min-h-[16rem] items-center justify-center rounded-2xl border border-border bg-bg-surface/95 p-6 text-sm text-text-muted shadow-xl backdrop-blur-xl">
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Loading shelf items...
                  </span>
                </div>
              ) : shelfItems.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-border-default bg-bg-surface/85 p-6 text-sm text-text-muted shadow-xl backdrop-blur-xl">
                  No items in this source shelf yet.
                </div>
              ) : (
                <div className="space-y-3">
                  {shelfLoading ? (
                    <div className="inline-flex items-center gap-2 rounded-full border border-border-default bg-bg-surface/90 px-3 py-1 text-xs font-medium text-text-muted">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Updating shelf in background...
                    </div>
                  ) : null}
                  <ShelfItemsGrid
                    shelfItems={shelfItems}
                    activeSourceType={activeSub?.source_type}
                    downloadByItemId={downloadByItemId}
                    startingDownloadItemIds={startingDownloadItemIds}
                    openDownloadMenuItemId={openDownloadMenuItemId}
                    onDownload={handleDownload}
                    onToggleDownloadMenu={handleToggleDownloadMenu}
                    onCloseDownloadMenu={handleCloseDownloadMenu}
                    onVerifyDownload={handleVerifyDownload}
                    onDeleteDownload={handleDeleteDownload}
                    onOpen={handleOpen}
                  />
                </div>
              )}
            </>
          ) : (
            <div className="rounded-2xl border border-border bg-bg-surface/95 p-5 shadow-xl backdrop-blur-xl">
              <h2 className="text-lg font-semibold text-text-primary">
                No subscribed sources
              </h2>
              <p className="mt-1 text-sm text-text-muted">
                Library only shows subscribed sources and their item list.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
