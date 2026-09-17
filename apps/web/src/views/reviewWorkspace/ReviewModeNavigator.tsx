import { Link } from "react-router-dom";
import type { MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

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
  return (
    <nav
      aria-label={t("learning:reviewHub.reviewModes")}
      className="mx-auto w-full max-w-5xl overflow-hidden rounded-[1.75rem] border border-border bg-surface-card/90 shadow-sm backdrop-blur-xl"
    >
      <div className="grid grid-cols-3 divide-x divide-border">
        {REVIEW_MODE_ORDER.map((mode, index) => {
          const active = mode === activeMode;
          const dueCount = data[mode].dueCount;
          const href = buildReviewWorkspaceTabHref(mode);
          return (
            <Link
              key={mode}
              to={href}
              aria-current={active ? "page" : undefined}
              onClick={(event) => {
                if (onBeforeNavigate && !onBeforeNavigate(mode, href)) {
                  event.preventDefault();
                }
              }}
              className="flex min-w-0 items-center justify-center gap-2 px-2 py-4 text-center transition-colors hover:bg-surface-raisedHover sm:px-4"
            >
              <span
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${
                  active
                    ? "border-text-primary bg-text-primary text-text-inverse"
                    : "border-border bg-surface-canvas text-text-secondary"
                }`}
              >
                {formatter.formatNumber(index + 1)}
              </span>
              <span className="min-w-0 text-start">
                <span className="block truncate text-xs font-semibold text-text-primary sm:text-sm">
                  <span className="sm:hidden">{t(SHORT_LABEL_KEYS[mode])}</span>
                  <span className="hidden sm:inline">
                    {t(LABEL_KEYS[mode])}
                  </span>
                </span>
                <span className="mt-0.5 block truncate text-[11px] text-text-muted">
                  {statusByMode?.[mode] ??
                    t("learning:reviewHub.due", {
                      count: dueCount,
                      formattedCount: formatter.formatNumber(dueCount),
                    })}
                </span>
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
