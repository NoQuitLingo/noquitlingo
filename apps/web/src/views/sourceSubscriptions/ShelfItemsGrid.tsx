import { memo } from "react";
import {
  BookOpen,
  Check,
  Download,
  Headphones,
  Loader2,
  MoreHorizontal,
  X,
} from "lucide-react";
import type {
  SourceDownloadItem,
  SourceShelfItem,
  SourceSubscriptionItem,
} from "@lumoralingo/api";
import { resolveListCoverImageUrl } from "../../utils/coverResource";

const getShelfBookAccent = (seed: string) => {
  const n = seed.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const variants = [
    "from-action-primary-bg/90 to-action-secondary-bg/75",
    "from-action-secondary-bg/90 to-status-info-fg/75",
    "from-status-success-fg/90 to-action-primary-bg/70",
    "from-status-warning-fg/90 to-action-primary-bg/70",
    "from-status-info-fg/85 to-action-secondary-bg/80",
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
    return "border-action-primary-bg/45 bg-action-primary-bg/10 text-action-primary-bg";
  }
  return "border-border-default bg-surface-card text-text-secondary";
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
      {shelfItems.map((item, index) => {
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
        const coverImageUrl = resolveListCoverImageUrl(item);
        const isPriorityCover = index === 0;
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
            className={`group relative flex h-full flex-col rounded-2xl border border-border bg-surface-card/95 p-3 shadow-xl backdrop-blur-xl transition-all hover:-translate-y-0.5 hover:border-action-primary-bg/35 ${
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
                    loading={isPriorityCover ? "eager" : "lazy"}
                    decoding="async"
                    fetchPriority={isPriorityCover ? "high" : "auto"}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_14%,rgb(var(--color-surface-card-rgb)/0.52),transparent_45%),radial-gradient(circle_at_82%_82%,rgb(var(--color-surface-card-rgb)/0.3),transparent_42%)]">
                    <div className="absolute inset-x-3 top-6 rounded-lg border border-border-default/60 bg-surface-card/80 px-2.5 py-2 text-center backdrop-blur-sm">
                      <CoverFallbackIcon className="mx-auto h-5 w-5 text-text-primary" />
                      <p className="mt-2 line-clamp-2 text-[11px] font-semibold leading-tight text-text-primary">
                        {item.title}
                      </p>
                    </div>
                  </div>
                )}

                <div className="absolute inset-0 bg-gradient-to-t from-surface-inverse/35 via-transparent to-surface-raised/25" />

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
                        ? "border-action-primary-bg/55 bg-action-primary-bg/20 text-action-primary-bg"
                        : download?.status === "completed"
                          ? "border-status-success-fg/70 bg-surface-card/85 text-status-success-fg ring-1 ring-status-success-fg/35 shadow-md shadow-status-success-fg/20"
                          : needsRetry
                            ? "border-status-warning-fg/55 bg-status-warning-fg/15 text-status-warning-fg"
                            : canTriggerDownload
                              ? "border-action-primary-bg/55 bg-surface-inverse/65 text-text-inverse hover:bg-action-primary-bg/20"
                              : "border-border-default bg-surface-inverse/65 text-text-muted"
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
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-border-default bg-surface-inverse/65 text-text-inverse shadow-sm backdrop-blur-sm transition-colors hover:border-border-hover"
                    aria-expanded={isDownloadMenuOpen}
                    aria-label="More download actions"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                </div>

                {isDownloading && progressPercent > 0 ? (
                  <div className="absolute inset-x-0 bottom-0 h-1.5 bg-surface-inverse/55">
                    <div
                      className="h-full bg-action-primary-bg transition-all"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                ) : null}
              </div>

              {isDownloadMenuOpen ? (
                <div className="absolute right-0 top-10 z-30 w-44 rounded-xl border border-border bg-surface-card/95 p-1.5 shadow-xl backdrop-blur-xl">
                  {download?.last_error ? (
                    <p className="px-2 pb-1 text-xs text-status-warning-fg">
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
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-action-primary-bg transition-colors hover:bg-surface-raised"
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
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-text-secondary transition-colors hover:bg-surface-raised"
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
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-text-secondary transition-colors hover:bg-surface-raised"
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
                        className={`inline-flex min-h-7 min-w-0 max-w-full items-center rounded-full border px-2.5 py-1 text-[10px] font-semibold transition-colors hover:border-action-primary-bg/55 ${getShelfModeCapabilityTone(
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

export default ShelfItemsGrid;
