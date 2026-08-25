/**
 * Podcast Library View - Shows subscribed podcasts with enhanced styling.
 */

import { useCallback, useState, useEffect } from "react";
import type { ChangeEvent } from "react";
import { useNavigate, Link } from "react-router-dom";
import {
  Plus,
  RefreshCw,
  Upload,
  Download,
  Headphones,
  Loader2,
  Rss,
  X,
  AlertTriangle,
  ExternalLink,
  MoreHorizontal,
  Trash2,
} from "lucide-react";
import PodcastLayout from "../../components/podcast/PodcastLayout";
import PodcastArtworkImage from "../../components/podcast/PodcastArtworkImage";
import RecentlyPlayed, {
  type RecentlyPlayedContextItem,
  type RecentlyPlayedContextState,
} from "../../components/podcast/RecentlyPlayed";
import { useToast, Dialog, DialogButton } from "../../components/ui";
import {
  isDesktopRuntime,
  pickFileFromDesktopDialog,
  saveBlobWithDesktopDialog,
  showDesktopNotification,
} from "../../utils/desktopBridge";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { getErrorMessage } from "./podcastFeedFormat";
import { resolveListCoverImageUrl } from "../../utils/coverResource";
import { coverOverlayActionMenuButtonClass } from "../shared/coverActionStyles";
import {
  podcastLibraryAdapter,
  type PodcastLibraryFeed,
  type PodcastOpmlImportProgress,
  type PodcastOpmlImportReport,
} from "../../utils/podcastLibraryAdapter";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";

type PodcastFeed = PodcastLibraryFeed;

interface ImportProgressState {
  current: number;
  total: number;
  title: string;
}

interface ImportReportError {
  title?: string;
  rss_url: string;
  error: string;
}

type ImportReport = PodcastOpmlImportReport & {
  errors?: ImportReportError[];
};

const PODCAST_ACCESS_COUNT_KEY = "podcast_access_count";

function getPodcastAccessCounts(): Record<number, number> {
  try {
    const data = localStorage.getItem(PODCAST_ACCESS_COUNT_KEY);
    return data ? JSON.parse(data) : {};
  } catch {
    return {};
  }
}

export default function PodcastLibraryView() {
  const navigate = useNavigate();
  const [feeds, setFeeds] = useState<PodcastFeed[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [continueListening, setContinueListening] =
    useState<RecentlyPlayedContextState>({ loading: true, items: [] });
  const [selectedContinueItem, setSelectedContinueItem] =
    useState<RecentlyPlayedContextItem | null>(null);

  // Import progress state
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<ImportProgressState>({
    current: 0,
    total: 0,
    title: "",
  });
  const [importReport, setImportReport] = useState<ImportReport | null>(null);
  const [openFeedMenuId, setOpenFeedMenuId] = useState<number | null>(null);
  const [unsubscribeTarget, setUnsubscribeTarget] =
    useState<PodcastFeed | null>(null);
  const desktopRuntime = isDesktopRuntime();
  const desktopRuntimeState = useOptionalDesktopRuntime();
  const desktopRuntimeMode = desktopRuntimeState?.desktopRuntimeMode ?? "cloud";
  const localOnlyMode = desktopRuntime && desktopRuntimeMode === "local-only";

  const { addToast } = useToast();

  useDetailedActivitySource({
    ownerId: "web:podcast-library",
    domain: "podcast",
    activity: "browsing",
    title: "Podcasts",
    data: {
      view: "Library",
      loading,
      error: Boolean(error),
      subscriptionCount: feeds.length,
      visibleFeeds: feeds.slice(0, 8).map((feed) => ({
        id: feed.id,
        title: feed.title,
      })),
      continueListening: {
        loading: continueListening.loading,
        itemCount: continueListening.items.length,
        items: continueListening.items,
      },
      selectedContinueItem: selectedContinueItem ?? undefined,
      import: importing
        ? {
            current: importProgress.current,
            total: importProgress.total,
            title: importProgress.title,
          }
        : undefined,
      openFeedId: openFeedMenuId ?? undefined,
      unsubscribeTarget: unsubscribeTarget
        ? { id: unsubscribeTarget.id, title: unsubscribeTarget.title }
        : undefined,
      runtimeMode: localOnlyMode ? "local_only" : "cloud",
    },
  });

  const handleContinueContextChange = useCallback(
    (state: RecentlyPlayedContextState) => {
      setContinueListening(state);
    },
    [],
  );

  const handleResumeEpisode = useCallback((item: RecentlyPlayedContextItem) => {
    setSelectedContinueItem(item);
  }, []);

  useEffect(() => {
    loadFeeds();
  }, []);

  async function loadFeeds() {
    try {
      setLoading(true);
      const data = await podcastLibraryAdapter.getSubscriptions(
        desktopRuntimeState?.settings,
      );
      const accessCounts = getPodcastAccessCounts();
      const sortedFeeds = [...data].sort(
        (a, b) => (accessCounts[b.id] || 0) - (accessCounts[a.id] || 0),
      );
      setFeeds(sortedFeeds);
    } catch (e: unknown) {
      setError(getErrorMessage(e));
    } finally {
      setLoading(false);
    }
  }

  async function importOpmlFile(file: File) {
    if (!file) {
      return;
    }

    try {
      setImporting(true);
      setImportProgress({ current: 0, total: 0, title: "Parsing OPML..." });

      const result = (await podcastLibraryAdapter.importOpmlFile(
        file,
        (event: PodcastOpmlImportProgress) => {
          switch (event.type) {
            case "start":
              setImportProgress({
                current: 0,
                total: event.total ?? 0,
                title: "Starting import...",
              });
              break;
            case "progress":
              setImportProgress({
                current: event.current ?? 0,
                total: event.total ?? 0,
                title: event.title ?? "",
              });
              break;
            case "complete":
              setImportProgress({
                current: event.total ?? 0,
                total: event.total ?? 0,
                title: "Complete!",
              });
              break;
          }
        },
        desktopRuntimeState?.settings,
      )) as ImportReport;

      if (localOnlyMode) {
        setImportProgress({
          current: result.total,
          total: result.total,
          title: "Complete!",
        });
      }

      // Show detailed status
      const statusType = result.failed > 0 ? "warning" : "success";
      addToast(
        `Import Complete: ${result.imported} imported, ${result.skipped} skipped, ${result.failed} failed (Total: ${result.total})`,
        statusType,
      );
      if (desktopRuntime) {
        await showDesktopNotification(
          "Podcast OPML Imported",
          `${result.imported} imported, ${result.skipped} skipped, ${result.failed} failed`,
        );
      }

      if (result.failed > 0 && result.errors && result.errors.length > 0) {
        setImportReport(result);
      }

      loadFeeds();
    } catch (err: unknown) {
      addToast("Import failed: " + getErrorMessage(err), "error");
    } finally {
      setImporting(false);
    }
  }

  async function handleImportOPML(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    e.target.value = "";
    await importOpmlFile(file);
  }

  async function handleDesktopImportOPML() {
    const pickedFile = await pickFileFromDesktopDialog({
      title: "Import Podcast OPML",
      filters: [{ name: "OPML/XML Files", extensions: ["opml", "xml"] }],
    });

    if (!pickedFile) {
      return;
    }

    await importOpmlFile(pickedFile);
  }

  async function handleExportOPML() {
    try {
      const blob = await podcastLibraryAdapter.exportOpml(
        desktopRuntimeState?.settings,
      );

      if (desktopRuntime) {
        const saved = await saveBlobWithDesktopDialog({
          title: "Export Podcast OPML",
          defaultFileName: "podcasts.opml",
          filters: [
            { name: "OPML Files", extensions: ["opml"] },
            { name: "XML Files", extensions: ["xml"] },
          ],
          blob,
        });

        if (saved) {
          addToast("OPML exported", "success");
          await showDesktopNotification(
            "Podcast OPML Exported",
            "OPML file has been saved to your selected location.",
          );
        }
        return;
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "podcasts.opml";
      a.click();
      URL.revokeObjectURL(url);
      addToast("OPML export started", "info");
    } catch (err: unknown) {
      addToast("Export failed: " + getErrorMessage(err), "error");
    }
  }

  async function handleConfirmUnsubscribe() {
    if (!unsubscribeTarget) return;
    try {
      await podcastLibraryAdapter.unsubscribe(
        unsubscribeTarget.id,
        desktopRuntimeState?.settings,
      );
      setFeeds((prev) =>
        prev.filter((feed) => feed.id !== unsubscribeTarget.id),
      );
      addToast(
        localOnlyMode
          ? `Removed ${unsubscribeTarget.title} from local podcasts`
          : `Unsubscribed from ${unsubscribeTarget.title}`,
        "success",
      );
    } catch (err: unknown) {
      addToast(
        `${localOnlyMode ? "Local feed removal" : "Unsubscribe"} failed: ${getErrorMessage(err)}`,
        "error",
      );
    } finally {
      setUnsubscribeTarget(null);
    }
  }

  return (
    <PodcastLayout showBackButton={false} showHeaderDetails={false}>
      {/* Import Progress Overlay */}
      {importing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-text-primary/20 backdrop-blur-sm">
          <div className="bg-surface-card border border-border rounded-2xl p-8 max-w-md w-full mx-4 shadow-2xl">
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <Loader2 className="w-6 h-6 animate-spin text-action-primary-bg" />
                <h3 className="text-lg font-medium text-text-primary">
                  Importing Podcasts
                </h3>
              </div>

              {importProgress.total > 0 && (
                <>
                  <div className="space-y-2">
                    <div className="flex justify-between text-sm">
                      <span className="text-text-muted">Progress</span>
                      <span className="text-action-primary-bg font-mono">
                        {importProgress.current} / {importProgress.total}
                      </span>
                    </div>
                    <div className="h-2 bg-surface-raised rounded-full overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-action-primary-bg to-action-secondary-bg transition-all duration-300"
                        style={{
                          width: `${(importProgress.current / importProgress.total) * 100}%`,
                        }}
                      />
                    </div>
                  </div>

                  <p
                    className="text-sm text-text-muted truncate"
                    title={importProgress.title}
                  >
                    {importProgress.title}
                  </p>
                </>
              )}

              {importProgress.total === 0 && (
                <p className="text-sm text-text-muted">
                  {importProgress.title || "Parsing OPML file..."}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Import Report Modal */}
      {importReport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-text-primary/20 backdrop-blur-sm p-4">
          <div className="bg-surface-card border border-border rounded-2xl max-w-2xl w-full max-h-[80vh] flex flex-col shadow-2xl animate-in fade-in zoom-in duration-200">
            <div className="flex items-center justify-between p-6 border-b border-border">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-status-warning-fg/10 rounded-lg">
                  <AlertTriangle className="w-6 h-6 text-status-warning-fg" />
                </div>
                <div>
                  <h3 className="text-xl font-medium text-text-primary">
                    Import Report
                  </h3>
                  <p className="text-sm text-text-muted">
                    {importReport.imported} imported, {importReport.skipped}{" "}
                    skipped,{" "}
                    <span className="text-status-error-fg">
                      {importReport.failed} failed
                    </span>
                  </p>
                </div>
              </div>
              <button
                onClick={() => setImportReport(null)}
                className="p-2 text-text-muted hover:text-text-primary hover:bg-surface-raised rounded-lg transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              <div className="flex items-center gap-2 text-sm text-text-muted bg-surface-raised/50 p-4 rounded-lg">
                <span className="text-action-primary-bg">Tip:</span>
                <span>
                  Failed feeds often require a proxy or have invalid SSL
                  certificates. We've attempted to auto-retry with relaxed
                  security.
                </span>
              </div>

              <div className="space-y-3">
                {(importReport.errors ?? []).map((err, idx) => (
                  <div
                    key={idx}
                    className="p-4 bg-status-error-fg/5 border border-status-error-fg/20 rounded-xl space-y-2"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <h4 className="font-medium text-text-primary">
                        {err.title || "Unknown Feed"}
                      </h4>
                      <a
                        href={err.rss_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-action-primary-bg hover:underline flex items-center gap-1 shrink-0"
                      >
                        RSS <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                    <div className="text-xs font-mono text-text-muted break-all bg-surface-raised p-2 rounded">
                      {err.rss_url}
                    </div>
                    <p className="text-sm text-status-error-fg">
                      Error: {err.error}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <div className="p-6 border-t border-border flex justify-end">
              <button
                onClick={() => setImportReport(null)}
                className="px-6 py-2 bg-surface-raised hover:bg-surface-raised/80 text-text-primary rounded-lg transition-colors font-medium"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center h-64">
          <Loader2 className="w-8 h-8 animate-spin text-action-primary-bg" />
        </div>
      ) : (
        <div className="space-y-6">
          {/* Action bar */}
          <div className="flex items-center justify-between">
            <p className="text-text-muted text-sm">
              {feeds.length} subscriptions
            </p>

            <div className="flex items-center gap-2">
              <button
                onClick={loadFeeds}
                className="p-2 text-text-muted hover:text-action-primary-bg transition-colors"
                title="Refresh"
              >
                <RefreshCw className="w-4 h-4" />
              </button>

              <label
                className="p-2 text-text-muted hover:text-action-primary-bg transition-colors cursor-pointer"
                title="Import OPML"
                onClick={desktopRuntime ? handleDesktopImportOPML : undefined}
              >
                <Upload className="w-4 h-4" />
                {!desktopRuntime && (
                  <input
                    type="file"
                    accept=".opml,.xml"
                    onChange={handleImportOPML}
                    className="hidden"
                  />
                )}
              </label>

              <button
                onClick={handleExportOPML}
                className="p-2 text-text-muted hover:text-action-primary-bg transition-colors"
                title="Export OPML"
              >
                <Download className="w-4 h-4" />
              </button>
            </div>
          </div>

          {error && (
            <div className="p-4 bg-status-error-fg/10 border border-status-error-fg/30 rounded-lg text-status-error-fg">
              {error}
            </div>
          )}

          {/* Empty state */}
          {feeds.length === 0 && !error && (
            <div className="text-center py-16 space-y-6">
              <div className="inline-flex p-6 bg-gradient-to-br from-action-primary-bg/10 to-action-secondary-bg/10 rounded-2xl">
                <Rss className="w-16 h-16 text-action-primary-bg" />
              </div>
              <div className="space-y-2">
                <h3 className="text-xl font-medium text-text-primary">
                  No podcasts yet
                </h3>
                <p className="text-text-muted max-w-sm mx-auto">
                  Search for your favorite podcasts or import your existing
                  subscriptions via OPML.
                </p>
              </div>
              <button
                onClick={() => {
                  if (localOnlyMode) {
                    void handleDesktopImportOPML();
                    return;
                  }
                  navigate("/podcast/search");
                }}
                className="inline-flex items-center gap-2 px-6 py-3 bg-gradient-to-r from-action-primary-bg to-action-secondary-bg text-text-inverse font-medium rounded-lg hover:shadow-lg hover:shadow-action-primary-bg/20 transition-all"
              >
                <Plus className="w-5 h-5" />
                {localOnlyMode
                  ? "Import OPML to add podcasts"
                  : "Find Podcasts"}
              </button>
            </div>
          )}

          {/* Recently Played */}
          {feeds.length > 0 && (
            <RecentlyPlayed
              onContextChange={handleContinueContextChange}
              onResume={handleResumeEpisode}
            />
          )}

          {/* Grid of podcasts */}
          {feeds.length > 0 && (
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-4 sm:gap-6">
              {feeds.map((feed) => {
                const coverImageUrl = resolveListCoverImageUrl(feed);
                return (
                  <Link
                    key={feed.id}
                    to={`/podcast/feed/${feed.id}`}
                    state={{ feedTitle: feed.title }}
                    className="group block bg-surface-card/95 backdrop-blur-md border border-border hover:border-action-primary-bg/50 transition-all duration-300 rounded-2xl overflow-hidden hover:shadow-[0_0_30px_rgba(var(--color-action-primary-bg-rgb),0.15)] hover:-translate-y-1"
                  >
                    <div className="aspect-square relative overflow-hidden">
                      {coverImageUrl ? (
                        <PodcastArtworkImage
                          src={coverImageUrl}
                          alt={feed.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-110"
                        />
                      ) : (
                        <div className="w-full h-full bg-gradient-to-br from-surface-raised to-surface-card flex items-center justify-center">
                          <Headphones className="w-12 h-12 text-text-muted" />
                        </div>
                      )}
                      {/* Dynamic Gradient Overlay */}
                      <div className="absolute inset-0 bg-gradient-to-t from-surface-canvas via-transparent to-transparent opacity-60 transition-opacity duration-300 group-hover:opacity-80" />

                      {!localOnlyMode && openFeedMenuId === feed.id ? (
                        <div
                          role="menu"
                          className="absolute right-2 top-2 z-30 flex w-8 flex-col items-center gap-1 bg-transparent"
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                          }}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            aria-label={`Close podcast options for ${feed.title}`}
                            aria-expanded="true"
                            onClick={() => setOpenFeedMenuId(null)}
                            className={coverOverlayActionMenuButtonClass}
                          >
                            <MoreHorizontal className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenFeedMenuId(null);
                              setUnsubscribeTarget(feed);
                            }}
                            className={`${coverOverlayActionMenuButtonClass} text-status-error-fg hover:text-status-error-fg`}
                            aria-label={`Unsubscribe from ${feed.title}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : !localOnlyMode ? (
                        <button
                          type="button"
                          aria-label={`Podcast options for ${feed.title}`}
                          aria-expanded="false"
                          aria-haspopup="menu"
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            setOpenFeedMenuId(feed.id);
                          }}
                          className={`absolute right-2 top-2 z-20 ${coverOverlayActionMenuButtonClass}`}
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </button>
                      ) : null}

                      {/* Play Indicator */}
                      <div className="absolute bottom-4 left-4 right-4 translate-y-4 opacity-0 group-hover:translate-y-0 group-hover:opacity-100 transition-all duration-300">
                        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-action-primary-bg/20 border border-action-primary-bg/50 backdrop-blur-md shadow-lg">
                          <div className="w-2 h-2 rounded-full bg-action-primary-bg animate-pulse" />
                          <span className="text-[10px] font-bold tracking-wider text-action-primary-bg font-mono">
                            {localOnlyMode ? "LOCAL FEED" : "VIEW FEED"}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="p-5">
                      <h3
                        className="font-serif font-bold text-text-primary line-clamp-1 text-base mb-1.5 group-hover:text-action-primary-bg transition-colors"
                        title={feed.title}
                      >
                        {feed.title}
                      </h3>
                      <p className="text-xs text-text-muted truncate mb-3 font-mono">
                        {feed.author || "Unknown Author"}
                      </p>
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-1 rounded bg-surface-card border border-border text-[10px] font-mono text-text-muted group-hover:text-text-secondary transition-colors">
                          {feed.episode_count || 0} EPS
                        </span>
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      )}

      <Dialog
        isOpen={unsubscribeTarget !== null}
        onClose={() => setUnsubscribeTarget(null)}
        title="Unsubscribe Podcast"
        footer={
          <>
            <DialogButton
              variant="secondary"
              onClick={() => setUnsubscribeTarget(null)}
            >
              Cancel
            </DialogButton>
            <DialogButton variant="danger" onClick={handleConfirmUnsubscribe}>
              <Trash2 className="h-4 w-4" />
              Unsubscribe
            </DialogButton>
          </>
        }
      >
        <p className="text-sm text-text-secondary">
          Unsubscribe from{" "}
          <span className="font-semibold text-text-primary">
            {unsubscribeTarget?.title}
          </span>
          ?
        </p>
      </Dialog>
    </PodcastLayout>
  );
}
