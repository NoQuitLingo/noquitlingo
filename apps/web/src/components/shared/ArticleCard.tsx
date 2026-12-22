import { useI18n } from "@noquitlingo/i18n/react";
import { BookOpen, GraduationCap, CheckCircle, Clock } from "lucide-react";

type ArticleStatus = "not_started" | "in_progress" | "completed";

interface StudyProgress {
  total?: number;
  studied_count?: number;
  clear_count?: number;
}

interface ContentProgress {
  anchor?: { kind: "sentence" | "page"; index: number } | null;
  current_index?: number;
  total?: number;
}

interface UnifiedArticle {
  title: string;
  source_id: string;
  sentence_count: number;
  content_progress?: ContentProgress;
  study_progress?: StudyProgress;
  has_review_items?: boolean;
  status?: ArticleStatus;
}

interface ArticleCardProps {
  article: UnifiedArticle;
  onRead: (sourceId: string) => void;
  onStudy: (sourceId: string) => void;
  compact?: boolean;
}

/**
 * Shared ArticleCard component for unified library view
 * Shows article with combined reading/study status and dual-mode entry buttons
 */
const ArticleCard = ({
  article,
  onRead,
  onStudy,
  compact = false,
}: ArticleCardProps) => {
  const { formatter, t } = useI18n();
  const {
    title,
    source_id,
    sentence_count,
    content_progress = {},
    study_progress = {},
    has_review_items = false,
    status = "not_started",
  } = article;

  const { studied_count = 0, clear_count = 0 } = study_progress;
  const progressCurrent = content_progress.current_index || 0;
  const progressTotal = content_progress.total || sentence_count;
  const progressPercent =
    progressTotal > 0 ? Math.round((progressCurrent / progressTotal) * 100) : 0;
  const clearRate =
    studied_count > 0 ? Math.round((clear_count / studied_count) * 100) : 0;
  const progressPercentLabel = formatter.formatNumber(progressPercent / 100, {
    style: "percent",
    maximumFractionDigits: 0,
  });
  const clearRateLabel = formatter.formatNumber(clearRate / 100, {
    style: "percent",
    maximumFractionDigits: 0,
  });

  // Status badge config
  const statusConfig: Record<
    ArticleStatus,
    {
      label: string;
      color: string;
      icon: typeof Clock | typeof CheckCircle | null;
    }
  > = {
    not_started: {
      label: t("reading:library.statuses.new"),
      color: "bg-surface-raised text-text-secondary border border-border",
      icon: null,
    },
    in_progress: {
      label: progressPercentLabel,
      color: "bg-status-warning-fg/20 text-status-warning-fg",
      icon: Clock,
    },
    completed: {
      label: t("reading:library.statuses.done"),
      color: "bg-action-primary-bg/20 text-action-primary-bg",
      icon: CheckCircle,
    },
  };

  const normalizedStatus: ArticleStatus = status || "not_started";
  const statusInfo = statusConfig[normalizedStatus] || statusConfig.not_started;
  const StatusIcon = statusInfo.icon;

  if (compact) {
    // Compact mode for mobile or list view
    return (
      <div className="border border-border bg-surface-card p-3 hover:border-action-primary-bg/50 transition-colors">
        <div className="flex items-start justify-between gap-2">
          <div className="flex-1 min-w-0">
            <h3 className="font-serif text-sm text-text-primary truncate">
              {title}
            </h3>
            <div className="flex items-center gap-2 mt-1 text-[10px] text-text-muted">
              <span>
                {t("reading:library.counts.sentence", {
                  count: sentence_count,
                  formattedCount: formatter.formatNumber(sentence_count),
                })}
              </span>
            </div>
          </div>
          <span
            className={`px-2 py-0.5 text-[10px] font-bold uppercase ${statusInfo.color} flex items-center gap-1`}
          >
            {StatusIcon && <StatusIcon className="w-3 h-3" />}
            {statusInfo.label}
          </span>
        </div>
        <div className="flex gap-2 mt-3">
          <button
            onClick={() => onRead(source_id)}
            className="flex-1 flex items-center justify-center gap-1 py-1.5 text-xs border border-border text-text-secondary hover:text-text-primary hover:border-text-primary transition-colors"
          >
            <BookOpen className="w-3 h-3" />
            {t("reading:library.actions.read")}
          </button>
          <button
            onClick={() => onStudy(source_id)}
            className="flex-1 flex items-center justify-center gap-1 py-1.5 text-xs bg-action-primary-bg text-action-primary-fg font-bold hover:bg-action-primary-bg/80 transition-colors"
          >
            <GraduationCap className="w-3 h-3" />
            {status === "in_progress"
              ? t("reading:library.actions.continueProgress", {
                  progress: progressPercentLabel,
                })
              : t("reading:library.actions.study")}
          </button>
        </div>
      </div>
    );
  }

  // Full mode with more details
  return (
    <div className="border border-border bg-surface-card hover:border-action-primary-bg/50 transition-colors group">
      {/* Header */}
      <div className="p-4 border-b border-border/50">
        <div className="flex items-start justify-between gap-3">
          <h3 className="font-serif text-lg text-text-primary group-hover:text-action-primary-bg transition-colors">
            {title}
          </h3>
          <span
            className={`px-2 py-1 text-[10px] font-bold uppercase shrink-0 ${statusInfo.color} flex items-center gap-1`}
          >
            {StatusIcon && <StatusIcon className="w-3 h-3" />}
            {statusInfo.label}
          </span>
        </div>
        <div className="flex items-center gap-3 mt-2 text-xs text-text-muted">
          <span>
            {t("reading:library.counts.sentence", {
              count: sentence_count,
              formattedCount: formatter.formatNumber(sentence_count),
            })}
          </span>
          {studied_count > 0 && (
            <>
              <span className="text-border">·</span>
              <span>
                {t("reading:library.counts.clearRate", {
                  percent: clearRateLabel,
                })}
              </span>
            </>
          )}
          {has_review_items && (
            <>
              <span className="text-border">·</span>
              <span className="text-status-warning-fg">
                {t("reading:library.counts.reviewItems")}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Progress bar (if in progress) */}
      {status === "in_progress" && (
        <div className="px-4 py-2 bg-surface-raised">
          <div className="h-1 bg-border rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-action-primary-bg to-action-primary-bg/70"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <div className="mt-1 text-[10px] text-text-muted">
            {t("reading:library.counts.progress", {
              current: formatter.formatNumber(progressCurrent),
              total: formatter.formatNumber(progressTotal),
            })}
          </div>
        </div>
      )}

      {/* Action buttons */}
      <div className="flex">
        <button
          onClick={() => onRead(source_id)}
          className="flex-1 flex items-center justify-center gap-2 py-3 text-sm border-e border-border text-text-secondary hover:text-text-primary hover:bg-surface-raisedHover transition-colors"
        >
          <BookOpen className="w-4 h-4" />
          <span>{t("reading:library.actions.read")}</span>
        </button>
        <button
          onClick={() => onStudy(source_id)}
          className="flex-1 flex items-center justify-center gap-2 py-3 text-sm bg-action-primary-bg/10 text-action-primary-bg hover:bg-action-primary-bg hover:text-action-primary-fg font-bold transition-colors"
        >
          <GraduationCap className="w-4 h-4" />
          <span>
            {status === "in_progress"
              ? t("reading:library.actions.continueProgress", {
                  progress: progressPercentLabel,
                })
              : status === "completed"
                ? t("reading:library.actions.review")
                : t("reading:library.actions.study")}
          </span>
        </button>
      </div>
    </div>
  );
};

export default ArticleCard;
