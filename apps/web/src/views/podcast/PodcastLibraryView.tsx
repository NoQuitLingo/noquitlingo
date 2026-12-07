/**
 * Podcast Library View - Shows subscribed podcasts with enhanced styling.
 */

import { useEffect, useState, useMemo } from "react";
import type { ChangeEvent } from "react";
import { message as describeMessage } from "@lumoralingo/i18n";
import { podcastRecentResource } from "@lumoralingo/shared/client-cache";
import { authFetch } from "../../api/auth";
import {
  assertReadRefreshSucceeded,
  useLocalSnapshotModel,
  type ReadRefreshOutcome,
} from "@lumoralingo/shared";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";
import "../../components/ui/navigationEntrance.css";
import { useI18n } from "@lumoralingo/i18n/react";
import { useNavigate, Link } from "react-router-dom";
import {
  usePodcastSubscriptionsReadModel,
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
import { LibraryHubToolbar } from "../../components/library/LibraryHubShell";
import PodcastLayout from "../../components/podcast/PodcastLayout";
import PodcastArtworkImage from "../../components/podcast/PodcastArtworkImage";
import { CoverRevealPlaceholder } from "../../components/ui/CoverRevealPlaceholder";
import RecentlyPlayed, {
  type RecentlyPlayedContextItem,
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
  const { formatter, formatMessage, t, locale } = useI18n();
  const subscriptions = usePodcastSubscriptionsReadModel({
    cache: getWebClientCache(),
    request: authFetch,
    queryClient: getWebClientReadQueryClient(),
  });
  const subscriptionsRestricted =
    subscriptions.data.availability === "restricted";
  // Read both sections before revealing the collection: inserting/removing the
  // Continue rail after the feeds paint otherwise moves every subscription card.
  const recent = useLocalSnapshotModel(
    "podcast",
    getWebClientCache(),
    podcastRecentResource(authFetch, locale),
    !subscriptionsRestricted && subscriptions.data.value?.length !== 0,
    getWebClientReadQueryClient(),
  );
  const { refresh: loadFeeds } = subscriptions.actions;
  const error = subscriptions.data.error
    ? resolveWebActionFailure(
        subscriptions.data.error,
        {
          titleDescriptor: describeMessage("podcast:library.unavailableTitle"),
          messageDescriptor: describeMessage(
            subscriptions.data.value
              ? "sources:library.errors.refreshMessage"
              : "podcast:errors.subscriptionsLoad",
          ),
        },
        { operation: "podcast.subscriptions.load" },
      ).messageDescriptor
    : null;
  const feeds = useMemo(() => {
    const accessCounts = getPodcastAccessCounts();
    return [...(subscriptions.data.value ?? [])].sort(
      (a, b) => (accessCounts[b.id] || 0) - (accessCounts[a.id] || 0),
    );
  }, [subscriptions.data.value]);
  const completeMembership =
    subscriptions.data.coverage === "complete"
      ? subscriptions.data.value
      : undefined;
  const recentItems = useMemo(() => {
    // Membership commits can precede the corresponding history refresh.
    const subscribedIds =
      completeMembership && new Set(completeMembership.map((feed) => feed.id));
    return (recent.data.value ?? [])
      .filter(({ episode, feed }) => {
        if (subscribedIds && !subscribedIds.has(feed.id)) return false;
        const duration = episode.duration_seconds;
        return !duration || duration - episode.position_seconds > 3;
      })
      .slice(0, 5);
  }, [recent.data.value, completeMembership]);
  const recentPending =
    recent.data.value === undefined &&
    (recent.data.isLoading || recent.data.isRefreshing);
  const loading =
    subscriptions.data.isLoading || (feeds.length > 0 && recentPending);
  const showLoading = useDelayedLoading(loading);
  const recentError =
    recent.data.error && recent.data.value === undefined
      ? resolveWebActionFailure(
          recent.data.error,
          {
            titleDescriptor: describeMessage(
              "podcast:continueListening.unavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:continueListening.unavailableMessage",
            ),
          },
          { operation: "podcast.recently_played.load" },
        ).messageDescriptor
      : null;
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
  useEffect(() => {
    if (!subscriptionsRestricted) return;
    setSelectedContinueItem(null);
    setOpenFeedMenuId(null);
    setUnsubscribeTarget(null);
  }, [subscriptionsRestricted]);
  const desktopRuntime = isDesktopRuntime();
  const desktopRuntimeState = useOptionalDesktopRuntime();
  const desktopRuntimeMode = desktopRuntimeState?.desktopRuntimeMode ?? "cloud";
  const localOnlyMode = desktopRuntime && desktopRuntimeMode === "local-only";

  const { addToast } = useToast();

  async function retryLibraryRead(read: () => Promise<ReadRefreshOutcome>) {
    const cache = getWebClientCache();
    const admission = cache.getAdmission();
    try {
      assertReadRefreshSucceeded(await read());
    } catch {
      if (cache.getAdmission().epoch === admission.epoch)
        addToast(t("common:refreshFailures.podcast"), "info", 4500);
    }
  }

  useDetailedActivitySource({
    ownerId: "web:podcast-library",
    domain: "podcast",
    activity: "browsing",
    title: t("podcast:title"),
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
        loading: recentPending,
        itemCount: recentItems.length,
        items: recentItems.map(({ episode, feed }) => ({
          episodeId: episode.id,
          episodeTitle: episode.title,
          feedId: feed.id,
          feedTitle: feed.title,
          positionSec: episode.position_seconds,
          durationSec: episode.duration_seconds,
          progressPercent: episode.duration_seconds
            ? Math.min(
                100,
                Math.round(
                  (episode.position_seconds / episode.duration_seconds) * 1000,
                ) / 10,
              )
            : 0,
        })),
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

  async function importOpmlFile(file: File) {
    if (!file) {
      return;
    }

    try {
      setImporting(true);
      setImportProgress({
        current: 0,
        total: 0,
        title: t("podcast:import.readingFile"),
      });

      const result = (await podcastLibraryAdapter.importOpmlFile(
        file,
        (event: PodcastOpmlImportProgress) => {
          switch (event.type) {
            case "start":
              setImportProgress({
                current: 0,
                total: event.total ?? 0,
                title: t("podcast:import.preparing"),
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
                title: t("podcast:import.complete"),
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
          title: t("podcast:import.complete"),
        });
      }

      const summary = formatPodcastImportSummary(result, { formatter, t });
      const statusType = result.failed > 0 ? "warning" : "success";
      addToast(summary, statusType);
      if (desktopRuntime) {
        await showDesktopNotification(
          t("podcast:import.finishedNotificationTitle"),
          summary,
        );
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

      // Import already succeeded; this follow-up can retire with the page.
      void loadFeeds().catch(() => undefined);
    } catch (err: unknown) {
      const feedback = resolveWebActionFailure(
        err,
        {
          titleDescriptor: describeMessage("podcast:import.failedTitle"),
          messageDescriptor: describeMessage("podcast:import.failedMessage"),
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
      title: t("podcast:import.dialogTitle"),
      filters: [
        {
          name: t("podcast:import.fileFilter"),
          extensions: ["opml", "xml"],
        },
      ],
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
          title: t("podcast:export.dialogTitle"),
          defaultFileName: "podcasts.opml",
          filters: [
            {
              name: t("podcast:export.opmlFilter"),
              extensions: ["opml"],
            },
            { name: t("podcast:export.xmlFilter"), extensions: ["xml"] },
          ],
          blob,
        });

        if (saved) {
          addToast(t("podcast:export.exported"), "success");
          await showDesktopNotification(
            t("podcast:export.notificationTitle"),
            t("podcast:export.notificationMessage"),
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
      addToast(t("podcast:export.started"), "info");
    } catch (err: unknown) {
      addToast(
        getErrorMessage(
          err,
          t("podcast:errors.subscriptionsExport"),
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
      await loadFeeds();
      addToast(
        localOnlyMode
          ? t("podcast:subscription.removedLocal", {
              title: unsubscribeTarget.title,
            })
          : t("podcast:subscription.unsubscribed", {
              title: unsubscribeTarget.title,
            }),
        "success",
      );
    } catch (err: unknown) {
      addToast(
        getErrorMessage(
          err,
          localOnlyMode
            ? t("podcast:subscription.removeLocalFailed")
            : t("podcast:subscription.unsubscribeFailedRetained"),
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
      <h1 className="sr-only">
        {t("navigation:dashboard.collections.podcast.title")}
      </h1>

      {/* Import Progress Overlay */}
      {importing && (
        <div
          role="status"
          aria-live="polite"
          aria-busy="true"
          aria-label={t("podcast:import.importingA11y")}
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
                  {t("podcast:import.importingPodcasts")}
                </h3>
              </div>

              {importProgress.total > 0 && (
                <>
                  <div className="space-y-2">
                    <div className="flex justify-between text-sm">
                      <span className="text-text-muted">
                        {t("podcast:import.progress")}
                      </span>
                      <span className="text-action-primary-bg font-mono">
                        {importProgress.current} / {importProgress.total}
                      </span>
                    </div>
                    <div
                      role="progressbar"
                      aria-label={t("podcast:import.progressA11y")}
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
                  {importProgress.title || t("podcast:import.readingFile")}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      <Dialog
        isOpen={importReport !== null}
        onClose={() => setImportReport(null)}
        title={t("podcast:import.resultsTitle")}
        maxWidth="max-w-2xl"
        footer={
          <DialogButton
            variant="secondary"
            onClick={() => setImportReport(null)}
          >
            {t("common:actions.close")}
          </DialogButton>
        }
      >
        {importReport ? (
          <div className="space-y-4">
            <p className="text-sm font-medium text-text-primary">
              {formatPodcastImportSummary(importReport, { formatter, t })}
            </p>
            {importReport.failed > 0 ? (
              <p className="rounded-xl bg-status-warning-bg px-4 py-3 text-sm text-text-secondary">
                {t("podcast:import.partialMessage")}
              </p>
            ) : (
              <p className="rounded-xl bg-status-success-bg px-4 py-3 text-sm text-text-secondary">
                {t("podcast:import.readyMessage")}
              </p>
            )}

            {(importReport.errors ?? []).length > 0 ? (
              <div className="space-y-3">
                {(importReport.errors ?? []).map((issue, index) => {
                  const feedHost = getPodcastFeedHost(issue.rss_url);
                  const issueLabel = getPodcastImportIssueLabel(
                    issue.title,
                    t("podcast:import.issueLabel"),
                  );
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
                        {getPodcastImportIssueMessage(issue.error, t)}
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
          role={showLoading ? "status" : undefined}
          aria-live="polite"
          aria-label={showLoading ? t("podcast:library.loading") : undefined}
          className="flex items-center justify-center h-64"
        >
          {showLoading ? (
            <Loader2
              aria-hidden="true"
              className="w-8 h-8 animate-spin text-action-primary-bg"
            />
          ) : null}
        </div>
      ) : (
        <div className="navigation-content-entrance space-y-6">
          <LibraryHubToolbar
            className="!mb-0"
            summary={
              !subscriptionsRestricted && (
                <p className="text-sm font-semibold text-text-secondary">
                  {t("podcast:counts.subscription", {
                    count: feeds.length,
                    formattedCount: formatter.formatNumber(feeds.length),
                  })}
                </p>
              )
            }
            actions={
              <>
                <button
                  type="button"
                  onClick={() => void retryLibraryRead(loadFeeds)}
                  aria-label={t("podcast:actions.refreshLibrary")}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-card text-text-muted shadow-soft transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50"
                  title={t("podcast:actions.refreshLibrary")}
                >
                  <RefreshCw aria-hidden="true" className="h-4 w-4" />
                </button>

                {desktopRuntime ? (
                  <button
                    type="button"
                    onClick={() => void handleDesktopImportOPML()}
                    aria-label={t("podcast:actions.importSubscriptions")}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-card text-text-muted shadow-soft transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50"
                    title={t("podcast:actions.importSubscriptionsShort")}
                  >
                    <Upload aria-hidden="true" className="h-4 w-4" />
                  </button>
                ) : (
                  <label
                    className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border border-border-default bg-surface-card text-text-muted shadow-soft transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-within:ring-[3px] focus-within:ring-focus-ring/50"
                    title={t("podcast:actions.importSubscriptionsShort")}
                  >
                    <span className="sr-only">
                      {t("podcast:actions.importSubscriptions")}
                    </span>
                    <Upload aria-hidden="true" className="h-4 w-4" />
                    <input
                      type="file"
                      accept=".opml,.xml"
                      onChange={handleImportOPML}
                      className="sr-only"
                      aria-label={t("podcast:import.chooseFile")}
                    />
                  </label>
                )}

                <button
                  type="button"
                  onClick={() => void handleExportOPML()}
                  aria-label={t("podcast:actions.exportSubscriptions")}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-card text-text-muted shadow-soft transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50"
                  title={t("podcast:actions.exportSubscriptionsShort")}
                >
                  <Download aria-hidden="true" className="h-4 w-4" />
                </button>
              </>
            }
          />

          {error && !subscriptions.data.value && (
            <div
              role="alert"
              className="rounded-lg border border-status-error-fg/30 bg-status-error-fg/10 p-4"
            >
              <h2 className="font-semibold text-status-error-fg">
                {t(
                  subscriptions.data.value
                    ? "sources:library.errors.refreshTitle"
                    : "podcast:library.unavailableTitle",
                )}
              </h2>
              <p className="mt-1 text-sm text-text-secondary">
                {formatMessage(error)}
              </p>
              <button
                type="button"
                onClick={() => void retryLibraryRead(loadFeeds)}
                className="mt-3 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
              >
                {t("common:actions.retry")}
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
                  {t("podcast:library.emptyTitle")}
                </h3>
                <p className="text-text-muted max-w-sm mx-auto">
                  {t("podcast:library.emptyWebMessage")}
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
                className="inline-flex items-center gap-2 rounded-lg bg-action-primary-bg px-6 py-3 font-medium text-action-primary-fg hover:bg-action-primary-bgHover active:bg-action-primary-bgPressed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <Plus className="w-5 h-5" />
                {localOnlyMode
                  ? t("podcast:actions.importSubscriptionsShort")
                  : t("podcast:actions.findPodcasts")}
              </button>
            </div>
          )}

          {/* Recently Played */}
          {feeds.length > 0 && (
            <RecentlyPlayed
              items={recentItems}
              error={recentError}
              onRetry={() => void retryLibraryRead(recent.actions.refresh)}
              onResume={setSelectedContinueItem}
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
                    <div className="cover-reveal-boundary aspect-square relative overflow-hidden">
                      <div
                        aria-hidden="true"
                        className="absolute inset-0 bg-gradient-to-br from-surface-raised to-surface-card flex items-center justify-center"
                      >
                        <Headphones className="w-12 h-12 text-text-muted" />
                      </div>
                      {coverImageUrl ? (
                        <PodcastArtworkImage
                          src={coverImageUrl}
                          alt={feed.title}
                          referrerPolicy="no-referrer"
                          className="absolute inset-0 w-full h-full object-cover transition-transform duration-700 group-hover:scale-110"
                        />
                      ) : null}
                      <CoverRevealPlaceholder />
                      {/* Dynamic Gradient Overlay */}
                      <div className="absolute inset-0 bg-gradient-to-t from-surface-canvas via-transparent to-transparent opacity-60 transition-opacity duration-300 group-hover:opacity-80" />

                      {!localOnlyMode && openFeedMenuId === feed.id ? (
                        <div
                          role="menu"
                          className="absolute end-2 top-2 z-30 flex w-8 flex-col items-center gap-1 bg-transparent"
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                          }}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            aria-label={t(
                              "podcast:actions.closePodcastOptions",
                              { title: feed.title },
                            )}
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
                            aria-label={t("podcast:actions.unsubscribeFrom", {
                              title: feed.title,
                            })}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : !localOnlyMode ? (
                        <button
                          type="button"
                          aria-label={t("podcast:actions.openPodcastOptions", {
                            title: feed.title,
                          })}
                          aria-expanded="false"
                          aria-haspopup="menu"
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            setOpenFeedMenuId(feed.id);
                          }}
                          className={`absolute end-2 top-2 z-20 ${coverOverlayActionMenuButtonClass}`}
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </button>
                      ) : null}

                      {/* Play Indicator */}
                      <div className="absolute bottom-4 left-4 right-4 translate-y-4 opacity-0 group-hover:translate-y-0 group-hover:opacity-100 transition-all duration-300">
                        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-action-primary-bg/20 border border-action-primary-bg/50 backdrop-blur-md shadow-lg">
                          <div className="w-2 h-2 rounded-full bg-action-primary-bg animate-pulse" />
                          <span className="text-[10px] font-bold tracking-wider text-action-primary-bg font-mono">
                            {localOnlyMode
                              ? t("podcast:labels.localFeed")
                              : t("podcast:labels.viewFeed")}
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
                        {feed.author || t("podcast:labels.unknownAuthor")}
                      </p>
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-1 rounded bg-surface-card border border-border text-[10px] font-mono text-text-muted group-hover:text-text-secondary transition-colors">
                          {t("podcast:counts.episodeShort", {
                            formattedCount: formatter.formatNumber(
                              feed.episode_count || 0,
                            ),
                          })}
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
        isOpen={!subscriptionsRestricted && unsubscribeTarget !== null}
        onClose={() => setUnsubscribeTarget(null)}
        title={t("podcast:subscription.confirmWebTitle")}
        footer={
          <>
            <DialogButton
              variant="secondary"
              onClick={() => setUnsubscribeTarget(null)}
            >
              {t("common:actions.cancel")}
            </DialogButton>
            <DialogButton variant="danger" onClick={handleConfirmUnsubscribe}>
              <Trash2 className="h-4 w-4" />
              {t("podcast:actions.unsubscribe")}
            </DialogButton>
          </>
        }
      >
        <p className="text-sm text-text-secondary">
          {t("podcast:subscription.confirmWebMessage", {
            title: unsubscribeTarget?.title ?? "",
          })}
        </p>
      </Dialog>
    </PodcastLayout>
  );
}
