import type { I18nRuntime, LocaleFormatter } from "@lumoralingo/i18n";
import type { SourceShelfItem } from "@lumoralingo/api";
import { getContentDisplayTitle } from "@lumoralingo/shared";

import { resolveListCoverImageUrl } from "../../utils/coverResource";
import { titleGlyph, withTone } from "./coverCard";
import type {
  CollectionId,
  ComicCatalogItem,
  PodcastFeedItem,
  SourceSummaryResponse,
  SourceCard,
} from "./types";

export type SourceCardLocalization = {
  t: I18nRuntime["t"];
  formatNumber: LocaleFormatter["formatNumber"];
};

export const safeTitle = (value: unknown, fallback = "Untitled") => {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed || fallback;
};

const getCollectionLabels = (
  t: I18nRuntime["t"],
): Record<CollectionId, string> => ({
  reading: t("navigation:dashboard.source.readingSource"),
  podcast: t("navigation:dashboard.source.podcastChannel"),
  audiobook: t("navigation:dashboard.source.audiobookSource"),
  "visual-reading": t("navigation:dashboard.source.visualReading"),
});

const localizeKnownStat = (
  value: string | null | undefined,
  { formatNumber, t }: SourceCardLocalization,
): string | null => {
  const stat = value?.trim();
  if (!stat) return null;

  const normalized = stat.toLowerCase();
  if (normalized === "ready") {
    return t("navigation:dashboard.source.ready");
  }
  if (normalized === "subscribed") {
    return t("navigation:dashboard.source.subscribed");
  }

  const countMatch = /^(\d+)\s+(episodes?|pages?|tracks?)$/i.exec(stat);
  if (countMatch) {
    const count = Number(countMatch[1]);
    const values = { count, formattedCount: formatNumber(count) };
    const unit = countMatch[2].toLowerCase();
    if (unit.startsWith("episode")) {
      return t("navigation:dashboard.episodeCount", values);
    }
    if (unit.startsWith("page")) {
      return t("navigation:dashboard.source.pageCount", values);
    }
    return t("navigation:dashboard.source.trackCount", values);
  }

  return stat;
};

const getPreviewProblemCopy = (
  item: NonNullable<
    SourceSummaryResponse["collections"][CollectionId]
  >["previews"][number],
  t: I18nRuntime["t"],
) => {
  const diagnosticText = [
    item.problem_label,
    item.problem_detail,
    item.stat,
    item.summary,
  ]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase();

  if (diagnosticText.includes("migration")) {
    return {
      label: t("navigation:dashboard.source.learningMigration"),
      detail: t("navigation:dashboard.source.migrationMessage"),
    };
  }
  if (diagnosticText.includes("drm")) {
    return {
      label: t("navigation:dashboard.source.drmBlocked"),
      detail: t("navigation:dashboard.source.drmMessage"),
    };
  }
  if (item.source_type === "comic") {
    return {
      label: t("navigation:dashboard.errors.unreadableArchive"),
      detail: t("navigation:dashboard.errors.unreadableArchiveMessage"),
    };
  }
  return {
    label: t("navigation:dashboard.source.conversionFailed"),
    detail: t("navigation:dashboard.errors.sourceUnavailableMessage"),
  };
};

export const getReadingSourceCardId = (item: SourceShelfItem): string => {
  const sourceFormat = item.source_format?.trim().toLowerCase();
  return sourceFormat === "pdf"
    ? `pdf:${item.item_id}:0`
    : `epub:${item.item_id}`;
};

export const buildReadingSourceCards = (
  items: SourceShelfItem[],
  { t }: SourceCardLocalization,
): SourceCard[] =>
  items.map((item, index) => {
    const sourceFormat = item.source_format?.trim().toLowerCase();
    const sourceType = sourceFormat === "pdf" ? "pdf" : "epub";
    const indexStatus = item.index_status?.trim() || null;
    const sourceFormatLabel = sourceFormat?.toUpperCase() || "EPUB";
    const isProblem =
      indexStatus === "failed" ||
      indexStatus === "migration_blocked" ||
      indexStatus === "pending_materialization";
    const isDrmBlocked = item.index_error?.toLowerCase().includes("drm");
    const problemLabel =
      indexStatus === "migration_blocked"
        ? t("navigation:dashboard.source.learningMigration")
        : indexStatus === "pending_materialization"
          ? t("navigation:dashboard.source.unsupported")
          : isDrmBlocked
            ? t("navigation:dashboard.source.drmBlocked")
            : t("navigation:dashboard.source.conversionFailed");
    const problemDetail =
      indexStatus === "migration_blocked"
        ? t("navigation:dashboard.source.migrationMessage")
        : indexStatus === "pending_materialization"
          ? t("navigation:dashboard.source.formatNotReady", {
              format: sourceFormatLabel,
            })
          : isDrmBlocked
            ? t("navigation:dashboard.source.drmMessage")
            : t("navigation:dashboard.source.formatIndexFailed", {
                format: sourceFormatLabel,
              });
    const indexStat =
      indexStatus === "indexing"
        ? t("navigation:dashboard.source.indexing")
        : indexStatus === "discovered" ||
            indexStatus === "queued" ||
            indexStatus === "pending"
          ? t("navigation:dashboard.source.queued")
          : indexStatus === "too_many_units"
            ? t("navigation:dashboard.source.tooLarge")
            : indexStatus && indexStatus !== "indexed"
              ? t("navigation:dashboard.source.notReady")
              : null;

    return {
      id: getReadingSourceCardId(item),
      sourceType,
      itemId: item.item_id,
      collectionId: "reading",
      title: safeTitle(item.title, t("navigation:dashboard.source.untitled")),
      subtitle:
        sourceType === "pdf"
          ? t("navigation:dashboard.source.pdfDocument")
          : t("navigation:dashboard.source.epubSource"),
      summary:
        item.summary ||
        (sourceType === "pdf"
          ? t("navigation:dashboard.source.pdfDocument")
          : t("navigation:dashboard.source.readingSource")),
      stat: isProblem
        ? problemLabel
        : indexStat || t("navigation:dashboard.source.ready"),
      coverGlyph: titleGlyph(item.title),
      coverTone: withTone(index),
      coverImage: resolveListCoverImageUrl(item),
      ...(isProblem
        ? {
            isProblem: true,
            problemLabel,
            problemDetail,
          }
        : {}),
    };
  });

export const buildPodcastSourceCards = (
  podcastFeeds: PodcastFeedItem[],
  { formatNumber, t }: SourceCardLocalization,
): SourceCard[] =>
  podcastFeeds.map((feed, index) => ({
    id: `podcast:feed:${feed.id}`,
    sourceType: "podcast" as const,
    itemId: String(feed.id),
    collectionId: "podcast" as const,
    title: safeTitle(
      feed.title,
      t("navigation:dashboard.continue.types.podcast"),
    ),
    subtitle: t("navigation:dashboard.source.podcastChannel"),
    summary:
      feed.description ||
      t("navigation:dashboard.modes.channelFeed.description"),
    stat:
      typeof feed.episode_count === "number"
        ? t("navigation:dashboard.episodeCount", {
            count: feed.episode_count,
            formattedCount: formatNumber(feed.episode_count),
          })
        : t("navigation:dashboard.source.subscribed"),
    coverGlyph: titleGlyph(feed.title),
    coverTone: withTone(index + 1),
    coverImage: resolveListCoverImageUrl(feed),
  }));

export const buildComicSourceCards = (
  comicCatalog: ComicCatalogItem[] = [],
  { formatNumber, t }: SourceCardLocalization,
): SourceCard[] =>
  comicCatalog.map((item, index) => {
    const itemId = safeTitle(item.id || item.filename, `comic-${index}`);
    const format = safeTitle(item.format, "comic").toUpperCase();
    const pageCount = Number.isFinite(item.page_count)
      ? item.page_count || 0
      : 0;
    const metadata =
      item.metadata && typeof item.metadata === "object" ? item.metadata : {};
    const hasDiagnosticError =
      typeof metadata.error === "string" && metadata.error.trim().length > 0;
    const isProblem = pageCount <= 0 || hasDiagnosticError;
    const problemLabel = t("navigation:dashboard.errors.unreadableArchive");
    const problemDetail = t(
      "navigation:dashboard.errors.unreadableArchiveMessage",
    );

    return {
      id: `comic:${itemId}`,
      sourceType: "comic" as const,
      itemId,
      collectionId: "visual-reading" as const,
      title: safeTitle(
        item.title || item.filename,
        t("navigation:dashboard.source.untitledComic"),
      ),
      subtitle: isProblem
        ? problemLabel
        : t("navigation:dashboard.source.comicFormat", { format }),
      summary: isProblem
        ? problemDetail
        : t("navigation:dashboard.source.comicSummary"),
      stat: isProblem
        ? t("navigation:dashboard.source.needsAttention")
        : t("navigation:dashboard.source.pageCount", {
            count: pageCount,
            formattedCount: formatNumber(pageCount),
          }),
      coverGlyph: titleGlyph(item.title || item.filename),
      coverTone: withTone(index + 3),
      coverImage: resolveListCoverImageUrl(item),
      isProblem,
      problemLabel: isProblem ? problemLabel : undefined,
      problemDetail: isProblem ? problemDetail : undefined,
    };
  });

export const buildSourceSummaryPreviewSources = (
  summary: SourceSummaryResponse | null,
  localization: SourceCardLocalization,
): Record<CollectionId, SourceCard[]> => {
  const { t } = localization;
  const collectionLabels = getCollectionLabels(t);
  const result: Record<CollectionId, SourceCard[]> = {
    reading: [],
    podcast: [],
    audiobook: [],
    "visual-reading": [],
  };

  if (!summary?.collections) return result;

  for (const collectionId of Object.keys(result) as CollectionId[]) {
    const previews = summary.collections[collectionId]?.previews || [];
    result[collectionId] = previews.map((item, index) => {
      const isProblem = item.is_problem === true;
      const problemCopy = isProblem ? getPreviewProblemCopy(item, t) : null;
      return {
        id: item.id,
        sourceType: item.source_type,
        itemId: item.item_id,
        collectionId,
        title: getContentDisplayTitle(
          item,
          item.source_type === "pdf"
            ? t("content:pdf.title")
            : t("navigation:dashboard.source.untitled"),
        ),
        subtitle: safeTitle(
          item.subtitle,
          collectionId === "reading" || collectionId === "audiobook"
            ? ""
            : collectionLabels[collectionId],
        ),
        summary:
          problemCopy?.detail || item.summary || collectionLabels[collectionId],
        stat:
          problemCopy?.label ||
          localizeKnownStat(item.stat, localization) ||
          t("navigation:dashboard.source.ready"),
        coverGlyph: titleGlyph(item.title),
        coverTone: withTone(index),
        coverImage: resolveListCoverImageUrl(item),
        ...(item.source_type === "audiobook"
          ? {
              audiobookOrigin: item.audiobook_origin ?? "remote",
              audiobookAvailability: item.audiobook_availability ?? ["remote"],
            }
          : {}),
        ...(problemCopy
          ? {
              isProblem: true,
              problemLabel: problemCopy.label,
              problemDetail: problemCopy.detail,
            }
          : {}),
      };
    });
  }

  return result;
};
