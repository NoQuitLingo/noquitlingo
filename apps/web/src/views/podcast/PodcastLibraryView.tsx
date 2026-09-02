/**
 * Podcast Library View - Shows subscribed podcasts with enhanced styling.
 */

import { useCallback, useState, useEffect } from "react";
import type { ChangeEvent } from "react";
import { useNavigate, Link } from "react-router-dom";
import {
  formatPodcastImportSummary,
  getPodcastFeedHost,
  getPodcastImportIssueLabel,
  getPodcastImportIssueMessage,
} from "@lumoralingo/shared";
import {
  Plus,
  RefreshCw,
  Upload,
  Download,
  Headphones,
  Loader2,
  Rss,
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
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";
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
      setError(null);
      const data = await podcastLibraryAdapter.getSubscriptions(
        desktopRuntimeState?.settings,
      );
      const accessCounts = getPodcastAccessCounts();
      const sortedFeeds = [...data].sort(
        (a, b) => (accessCounts[b.id] || 0) - (accessCounts[a.id] || 0),
      );
      setFeeds(sortedFeeds);
    } catch (e: unknown) {
      setError(
        getErrorMessage(
          e,
          "We couldn't load your podcast subscriptions. Try again.",
          "podcast.subscriptions.load",
        ),
      );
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
      setImportProgress({
        current: 0,
        total: 0,
        title: "Reading subscription file…",
      });

      const result = (await podcastLibraryAdapter.importOpmlFile(
        file,
        (event: PodcastOpmlImportProgress) => {
          switch (event.type) {
            case "start":
              setImportProgress({
                current: 0,
                total: event.total ?? 0,
                title: "Preparing subscriptions…",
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
                title: "Import complete.",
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
          title: "Import complete.",
        });
      }

      const summary = formatPodcastImportSummary(result);
      const statusType = result.failed > 0 ? "warning" : "success";
      addToast(summary, statusType);
      if (desktopRuntime) {
        await showDesktopNotification("Subscription import finished", summary);
      }

      if (result.failed > 0) {
        reportWebActionFailure(
          { code: "podcast_import_partial_failure" },
          {
            operation: "podcast.subscriptions.import",
            severity: "warning",
          },
        );
        if (result.errors && result.errors.length > 0) {
          setImportReport(result);
        }
      }

      loadFeeds();
    } catch (err: unknown) {
      const feedback = resolveWebActionFailure(
        err,
        {
          title: "Subscriptions not imported",
          message:
            "We couldn't import your subscriptions. Your existing library was not changed.",
        },
        { operation: "podcast.subscriptions.import" },
      );
      addToast(feedback.message, "error");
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
      title: "Import Podcast Subscriptions",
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
          title: "Export Podcast Subscriptions",
          defaultFileName: "podcasts.opml",
          filters: [
            { name: "OPML Files", extensions: ["opml"] },
            { name: "XML Files", extensions: ["xml"] },
          ],
          blob,
        });

        if (saved) {
          addToast("Subscription list exported", "success");
          await showDesktopNotification(
            "Podcast Subscriptions Exported",
            "The subscription file was saved to your selected location.",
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
      addToast("Subscription export started", "info");
    } catch (err: unknown) {
      addToast(
        getErrorMessage(
          err,
          "We couldn't export your subscriptions. Try again.",
          "podcast.subscriptions.export",
        ),
        "error",
      );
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
        getErrorMessage(
          err,
          localOnlyMode
            ? "We couldn't remove this local podcast. It is still in your library."
            : "We couldn't unsubscribe. The podcast is still in your library.",
          "podcast.subscription.remove",
        ),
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
        <div
          role="status"
          aria-live="polite"
          aria-busy="true"
          aria-label="Importing podcast subscriptions"
          className="fixed inset-0 z-50 flex items-center justify-center bg-text-primary/20 backdrop-blur-sm"
        >
          <div className="bg-surface-card border border-border rounded-2xl p-8 max-w-md w-full mx-4 shadow-2xl">
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <Loader2
                  aria-hidden="true"
                  className="w-6 h-6 animate-spin text-action-primary-bg"
                />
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
                    <div
                      role="progressbar"
                      aria-label="Subscription import progress"
                      aria-valuemin={0}
                      aria-valuemax={importProgress.total}
                      aria-valuenow={importProgress.current}
                      className="h-2 bg-surface-raised rounded-full overflow-hidden"
                    >
                      <div
                        aria-hidden="true"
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
                  {importProgress.title || "Reading subscription file…"}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      <Dialog
        isOpen={importReport !== null}
        onClose={() => setImportReport(null)}
        title="Subscription import results"
        maxWidth="max-w-2xl"
        footer={
          <DialogButton
            variant="secondary"
            onClick={() => setImportReport(null)}
          >
            Close
          </DialogButton>
        }
      >
        {importReport ? (
          <div className="space-y-4">
            <p className="text-sm font-medium text-text-primary">
              {formatPodcastImportSummary(importReport)}
            </p>
            {importReport.failed > 0 ? (
              <p className="rounded-xl bg-status-warning-bg px-4 py-3 text-sm text-text-secondary">
                Some subscriptions may be temporarily unavailable or require
                access. Your other subscriptions were kept.
              </p>
            ) : (
              <p className="rounded-xl bg-status-success-bg px-4 py-3 text-sm text-text-secondary">
                Your subscriptions are ready.
              </p>
            )}

            {(importReport.errors ?? []).length > 0 ? (
              <div className="space-y-3">
                {(importReport.errors ?? []).map((issue, index) => {
                  const feedHost = getPodcastFeedHost(issue.rss_url);
                  const issueLabel = getPodcastImportIssueLabel(issue.title);
                  return (
                    <div
                      key={`${feedHost ?? issueLabel}-${index}`}
                      className="space-y-1 rounded-xl border border-status-warning-border bg-status-warning-bg/60 p-4"
                    >
                      <h4 className="font-medium text-text-primary">
                        {issueLabel}
                      </h4>
                      {feedHost ? (
                        <p className="text-xs text-text-muted">{feedHost}</p>
                      ) : null}
                      <p className="text-sm text-text-secondary">
                        {getPodcastImportIssueMessage(issue.error)}
                      </p>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      {loading ? (
        <div
          role="status"
          aria-live="polite"
          aria-label="Loading podcast subscriptions"
          className="flex items-center justify-center h-64"
        >
          <Loader2
            aria-hidden="true"
            className="w-8 h-8 animate-spin text-action-primary-bg"
          />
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
                type="button"
                onClick={() => void loadFeeds()}
                aria-label="Refresh podcast library"
                className="p-2 text-text-muted hover:text-action-primary-bg transition-colors"
                title="Refresh podcast library"
              >
                <RefreshCw aria-hidden="true" className="w-4 h-4" />
              </button>

              {desktopRuntime ? (
                <button
                  type="button"
                  onClick={() => void handleDesktopImportOPML()}
                  aria-label="Import podcast subscriptions"
                  className="p-2 text-text-muted hover:text-action-primary-bg transition-colors"
                  title="Import subscriptions"
                >
                  <Upload aria-hidden="true" className="w-4 h-4" />
                </button>
              ) : (
                <label
                  className="p-2 text-text-muted hover:text-action-primary-bg transition-colors cursor-pointer"
                  title="Import subscriptions"
                >
                  <span className="sr-only">Import podcast subscriptions</span>
                  <Upload aria-hidden="true" className="w-4 h-4" />
                  <input
                    type="file"
                    accept=".opml,.xml"
                    onChange={handleImportOPML}
                    className="sr-only"
                    aria-label="Choose a podcast subscription file"
                  />
                </label>
              )}

              <button
                type="button"
                onClick={() => void handleExportOPML()}
                aria-label="Export podcast subscriptions"
                className="p-2 text-text-muted hover:text-action-primary-bg transition-colors"
                title="Export subscriptions"
              >
                <Download aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-status-error-fg/30 bg-status-error-fg/10 p-4"
            >
              <h2 className="font-semibold text-status-error-fg">
                Podcast library unavailable
              </h2>
              <p className="mt-1 text-sm text-text-secondary">{error}</p>
              <button
                type="button"
                onClick={() => void loadFeeds()}
                className="mt-3 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
              >
                Try again
              </button>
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
                  Search for your favorite podcasts or import an existing OPML
                  subscription file.
                </p>
              </div>
              <button
                type="button"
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
                {localOnlyMode ? "Import subscriptions" : "Find Podcasts"}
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
