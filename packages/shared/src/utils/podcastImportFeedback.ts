import type {
  I18nRuntime,
  LocaleFormatter,
  MessageKey,
} from "@lumoralingo/i18n";

export interface PodcastImportCounts {
  imported: number;
  skipped: number;
  failed: number;
}

const safeCount = (value: unknown) => {
  const count = Number(value);
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
};

export interface PodcastImportFeedbackLocalization {
  formatter: LocaleFormatter;
  t: I18nRuntime["t"];
}

const countLabel = (
  count: number,
  key: MessageKey,
  { formatter, t }: PodcastImportFeedbackLocalization,
) =>
  t(key, {
    count,
    formattedCount: formatter.formatNumber(count),
  });

export function formatPodcastImportSummary(
  { imported, skipped, failed }: PodcastImportCounts,
  localization: PodcastImportFeedbackLocalization,
): string {
  const safeImported = safeCount(imported);
  const safeSkipped = safeCount(skipped);
  const safeFailed = safeCount(failed);
  return localization.t("podcast:import.summary", {
    imported: countLabel(
      safeImported,
      "podcast:import.importedCount",
      localization,
    ),
    existing: countLabel(
      safeSkipped,
      "podcast:import.existingCount",
      localization,
    ),
    attention: countLabel(
      safeFailed,
      "podcast:import.attentionCount",
      localization,
    ),
  });
}

export function getPodcastImportIssueMessage(
  issue: unknown,
  t: I18nRuntime["t"],
  variant: "full" | "short" = "full",
): string {
  const message = typeof issue === "string" ? issue : "";
  const key = variant === "short" ? "shortIssues" : "issues";

  if (/certificate|\bssl\b|\btls\b/i.test(message)) {
    return t(`podcast:import.${key}.secureConnection`);
  }
  if (
    /timed?\s*out|timeout|failed to connect|network|resolve host|dns/i.test(
      message,
    )
  ) {
    return t(`podcast:import.${key}.network`);
  }
  if (
    /\b401\b|\b403\b|unauthori[sz]ed|forbidden|requires? (?:sign-in|authentication)/i.test(
      message,
    )
  ) {
    return t(`podcast:import.${key}.access`);
  }
  if (/\b404\b|not found/i.test(message)) {
    return t(`podcast:import.${key}.notFound`);
  }
  if (
    /parse|invalid (?:feed|xml)|malformed|no entries|not a feed/i.test(message)
  ) {
    return t(`podcast:import.${key}.invalidFormat`);
  }

  return t(`podcast:import.${key}.default`);
}

export function getPodcastImportIssueLabel(
  title: unknown,
  fallbackLabel: string,
): string {
  if (typeof title !== "string") return fallbackLabel;
  const trimmed = title.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  const containsUrl =
    /(?:https?|file):\/\//i.test(trimmed) ||
    /(?:^|\s)www\.[^\s]+/i.test(trimmed) ||
    /(?:^|\s)[a-z0-9.-]+\.[a-z]{2,}(?:[/:?#]|\s|$)/i.test(trimmed);
  const containsPath =
    /(?:^|\s)(?:[a-z]:[\\/]|~?[\\/]{1,2}|\.{1,2}[\\/])[^\s]/i.test(trimmed) ||
    /\\\\[^\s\\]+\\[^\s]/.test(trimmed) ||
    /(?:^|\s)(?:[^/\\\s]+[/\\])+[^/\\\s]+\.(?:json|opml|rss|txt|xml)(?:\s|$)/i.test(
      trimmed,
    );
  const containsCredential =
    /(?:access[_-]?token|api[_-]?key|authorization|password|secret|token)\s*[:=]/i.test(
      trimmed,
    ) || /\bbearer\s+\S+/i.test(trimmed);

  if (!trimmed || containsUrl || containsPath || containsCredential) {
    return fallbackLabel;
  }
  return trimmed.slice(0, 120);
}

export function getPodcastFeedHost(feedUrl: unknown): string | null {
  if (typeof feedUrl !== "string" || !feedUrl.trim()) return null;
  try {
    const url = new URL(feedUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.hostname || null;
  } catch {
    return null;
  }
}
