import { message as describeMessage } from "@noquitlingo/i18n";

export interface PodcastSubscriptionImportAsset {
  uri: string;
  name?: string | null;
}

export interface PodcastSubscriptionImportIssue {
  title?: string;
  rss_url: string;
  error: string;
}

export interface PodcastSubscriptionImportReport {
  imported: number;
  skipped: number;
  failed: number;
  total: number;
  errors?: PodcastSubscriptionImportIssue[];
}

export type PodcastSubscriptionImportOutcome =
  | { status: "failed"; failure: unknown }
  | {
      status: "completed";
      report: PodcastSubscriptionImportReport;
      refreshFailure?: unknown;
    };

export const PODCAST_SUBSCRIPTION_IMPORT_FAILED_FEEDBACK = {
  titleDescriptor: describeMessage("podcast:import.failedTitle"),
  messageDescriptor: describeMessage("podcast:import.failedMessage"),
} as const;

export const PODCAST_SUBSCRIPTION_IMPORT_INTERRUPTED_FEEDBACK = {
  titleDescriptor: describeMessage("podcast:import.interruptedTitle"),
  messageDescriptor: describeMessage("podcast:import.interruptedMessage"),
} as const;

export const PODCAST_SUBSCRIPTION_REFRESH_AFTER_IMPORT_NOTICE = {
  title: describeMessage("podcast:import.refreshTitle"),
  message: describeMessage("podcast:import.refreshMessage"),
  tone: "warning",
  durationMs: 6000,
} as const;

interface PodcastSubscriptionImportDependencies {
  asset: PodcastSubscriptionImportAsset;
  importFile: (uri: string, name: string) => Promise<unknown>;
  refreshLibrary: () => Promise<{ error?: unknown } | void>;
  refreshPlaylists?: () => Promise<unknown>;
}

function toCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.trunc(value))
    : 0;
}

function normalizeIssue(value: unknown): PodcastSubscriptionImportIssue | null {
  if (!value || typeof value !== "object") return null;

  const issue = value as Record<string, unknown>;
  if (typeof issue.rss_url !== "string" || typeof issue.error !== "string") {
    return null;
  }

  return {
    ...(typeof issue.title === "string" && issue.title.trim()
      ? { title: issue.title.trim() }
      : {}),
    rss_url: issue.rss_url,
    error: issue.error,
  };
}

export function normalizePodcastSubscriptionImportReport(
  value: unknown,
): PodcastSubscriptionImportReport {
  const report =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const errors = Array.isArray(report.errors)
    ? report.errors
        .map((issue) => normalizeIssue(issue))
        .filter((issue): issue is PodcastSubscriptionImportIssue =>
          Boolean(issue),
        )
    : [];

  const hasFailedCount =
    typeof report.failed === "number" && Number.isFinite(report.failed);
  const failed = hasFailedCount ? toCount(report.failed) : errors.length;
  const skipped = toCount(report.skipped);

  return {
    imported: toCount(report.imported),
    // The file endpoint counts error entries among skipped subscriptions.
    skipped: hasFailedCount ? skipped : Math.max(0, skipped - failed),
    failed,
    total: toCount(report.total),
    ...(errors.length > 0 ? { errors } : {}),
  };
}

/**
 * Keeps a successful import successful even when the follow-up library refresh
 * fails. This prevents recovery copy from incorrectly claiming that no
 * subscriptions were imported.
 */
export async function performPodcastSubscriptionImport({
  asset,
  importFile,
  refreshLibrary,
  refreshPlaylists,
}: PodcastSubscriptionImportDependencies): Promise<PodcastSubscriptionImportOutcome> {
  let report: PodcastSubscriptionImportReport;
  try {
    report = normalizePodcastSubscriptionImportReport(
      await importFile(asset.uri, asset.name?.trim() || "podcasts.opml"),
    );
  } catch (failure) {
    return { status: "failed", failure };
  }

  const refreshResults = await Promise.allSettled([
    (async () => {
      const result = await refreshLibrary();
      if (result && result.error) throw result.error;
    })(),
    Promise.resolve().then(refreshPlaylists),
  ]);
  const rejectedRefresh = refreshResults.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );

  return {
    status: "completed",
    report,
    ...(rejectedRefresh ? { refreshFailure: rejectedRefresh.reason } : {}),
  };
}
