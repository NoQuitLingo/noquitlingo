import { Link } from "react-router-dom";

import {
  REVIEW_MODE_ORDER,
  buildReviewWorkspaceTabHref,
  type ReviewModeId,
  type ReviewWorkspaceData,
} from "./workspaceData";

const LABELS: Record<ReviewModeId, string> = {
  sentence: "Sentence Review",
  reading: "Article Review",
  podcast: "Podcast Review",
};

const SHORT_LABELS: Record<ReviewModeId, string> = {
  sentence: "Sentence",
  reading: "Article",
  podcast: "Podcast",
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
  return (
    <nav
      aria-label="Review modes"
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
              className="flex min-w-0 items-center justify-center gap-2 px-2 py-4 text-center transition-colors hover:bg-surface-raised sm:px-4"
            >
              <span
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${
                  active
                    ? "border-text-primary bg-text-primary text-text-inverse"
                    : "border-border bg-surface-canvas text-text-secondary"
                }`}
              >
                {index + 1}
              </span>
              <span className="min-w-0 text-left">
                <span className="block truncate text-xs font-semibold text-text-primary sm:text-sm">
                  <span className="sm:hidden">{SHORT_LABELS[mode]}</span>
                  <span className="hidden sm:inline">{LABELS[mode]}</span>
                </span>
                <span className="mt-0.5 block truncate text-[11px] text-text-muted">
                  {statusByMode?.[mode] ?? `${dueCount} due`}
                </span>
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
