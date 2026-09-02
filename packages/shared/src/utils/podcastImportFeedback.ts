export interface PodcastImportCounts {
  imported: number;
  skipped: number;
  failed: number;
}

const safeCount = (value: unknown) => {
  const count = Number(value);
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
};

const countLabel = (count: number, singular: string, plural = `${singular}s`) =>
  `${count} ${count === 1 ? singular : plural}`;

export function formatPodcastImportSummary({
  imported,
  skipped,
  failed,
}: PodcastImportCounts): string {
  const safeImported = safeCount(imported);
  const safeSkipped = safeCount(skipped);
  const safeFailed = safeCount(failed);
  return [
    countLabel(safeImported, "imported subscription"),
    countLabel(safeSkipped, "existing subscription"),
    countLabel(
      safeFailed,
      "subscription needing attention",
      "subscriptions needing attention",
    ),
  ].join(" · ");
}

export function getPodcastImportIssueMessage(issue: unknown): string {
  const message = typeof issue === "string" ? issue : "";

  if (/certificate|\bssl\b|\btls\b/i.test(message)) {
    return "This podcast's secure connection couldn't be verified.";
  }
  if (
    /timed?\s*out|timeout|failed to connect|network|resolve host|dns/i.test(
      message,
    )
  ) {
    return "This podcast couldn't be reached. Try importing it again later.";
  }
  if (
    /\b401\b|\b403\b|unauthori[sz]ed|forbidden|requires? (?:sign-in|authentication)/i.test(
      message,
    )
  ) {
    return "This podcast requires access that LumoraLingo doesn't have.";
  }
  if (/\b404\b|not found/i.test(message)) {
    return "This podcast couldn't be found.";
  }
  if (
    /parse|invalid (?:feed|xml)|malformed|no entries|not a feed/i.test(message)
  ) {
    return "This subscription format couldn't be read.";
  }

  return "This podcast couldn't be imported. Try again later.";
}

export function getPodcastImportIssueLabel(title: unknown): string {
  if (typeof title !== "string") return "Podcast subscription";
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
    return "Podcast subscription";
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
