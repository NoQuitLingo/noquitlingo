import { useId } from "react";
import { Link } from "react-router-dom";
import { BookOpen, Brain, Headphones } from "lucide-react";
import type { MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";

import {
  REVIEW_MODE_ORDER,
  buildReviewWorkspaceTabHref,
  type ReviewModeId,
  type ReviewWorkspaceData,
} from "./workspaceData";

const LABEL_KEYS: Record<ReviewModeId, MessageKey> = {
  sentence: "learning:reviewHub.modes.sentence.title",
  reading: "learning:reviewHub.modes.reading.title",
  podcast: "learning:reviewHub.modes.podcast.title",
};

const SHORT_LABEL_KEYS: Record<ReviewModeId, MessageKey> = {
  sentence: "learning:reviewHub.modes.sentence.short",
  reading: "learning:reviewHub.modes.reading.short",
  podcast: "learning:reviewHub.modes.podcast.short",
};

const ICONS = { sentence: Brain, reading: BookOpen, podcast: Headphones };

export function ReviewModeNavigator({
  activeMode,
  data,
  onBeforeNavigate,
  statusByMode,
}: {
  activeMode: ReviewModeId | null;
  data: ReviewWorkspaceData;
  onBeforeNavigate?: (mode: ReviewModeId, href: string) => boolean;
  statusByMode?: Partial<Record<ReviewModeId, string>>;
}) {
  const { formatter, t } = useI18n();
  const statusIdPrefix = useId();
  return (
    <nav
      aria-label={t("learning:reviewHub.reviewModes")}
      className="relative z-40 shrink-0 border-b border-border-default bg-surface-canvas/95 backdrop-blur-xl"
    >
      <div className="no-scrollbar mx-auto flex w-full max-w-7xl items-center gap-0.5 overflow-x-auto px-4 pt-3 sm:gap-1 sm:px-6 sm:pt-4 lg:px-8">
        {REVIEW_MODE_ORDER.map((mode) => {
          const active = mode === activeMode;
          const dueCount = data[mode].dueCount;
          const href = buildReviewWorkspaceTabHref(mode);
          const status =
            statusByMode?.[mode] ??
            t("learning:reviewHub.due", {
              count: dueCount,
              formattedCount: formatter.formatNumber(dueCount),
            });
          const Icon = ICONS[mode];
          const statusId = `${statusIdPrefix}-${mode}`;
          return (
            <Link
              key={mode}
              to={href}
              aria-current={active ? "page" : undefined}
              aria-label={t(LABEL_KEYS[mode])}
              aria-describedby={statusId}
              title={status}
              onClick={(event) => {
                if (onBeforeNavigate && !onBeforeNavigate(mode, href)) {
                  event.preventDefault();
                }
              }}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-focus-ring/50 sm:gap-2 sm:px-4 sm:py-3 ${
                active
                  ? "border-action-primary-bg text-action-primary-bg"
                  : "rounded-t-lg border-transparent text-text-muted hover:text-text-primary hover:bg-surface-cardHover"
              }`}
            >
              <Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
              <span>{t(SHORT_LABEL_KEYS[mode])}</span>
              <span id={statusId} className="sr-only">
                {status}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
