import { useEffect, useId, useState } from "react";
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Headphones,
  X,
} from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import { Button } from "../ui";

export interface NavSetupGuideProps {
  storageKey: string | null;
  hasContent: boolean;
  hasHistory: boolean;
  refreshing: boolean;
  onChooseBookFile?: () => void;
  onFindPodcast: () => void;
  onOpenLibrary: () => void;
  onRefresh: () => void;
}

// A local UI preference, never a learning-progress or content-membership record.
function readDismissed(key: string | null) {
  try {
    return key ? localStorage.getItem(key) === "dismissed" : false;
  } catch {
    return false;
  }
}

export default function NavSetupGuide({
  storageKey,
  hasContent,
  hasHistory,
  refreshing,
  onChooseBookFile,
  onFindPodcast,
  onOpenLibrary,
  onRefresh,
}: NavSetupGuideProps) {
  const { t, formatter } = useI18n();
  const bodyId = useId();
  const titleId = useId();
  const [dismissed, setDismissed] = useState(() => readDismissed(storageKey));
  const [collapsed, setCollapsed] = useState(false);
  const [bookHelp, setBookHelp] = useState(false);
  const saveDismissed = (value: boolean) => {
    setDismissed(value);
    setBookHelp(false);
    try {
      if (storageKey) {
        if (value) localStorage.setItem(storageKey, "dismissed");
        else localStorage.removeItem(storageKey);
      }
    } catch {
      /* Storage may be unavailable; keep this visit usable. */
    }
  };
  useEffect(() => {
    if (!hasHistory) return;
    setDismissed(true);
    try {
      if (storageKey) localStorage.setItem(storageKey, "dismissed");
    } catch {
      /* Completion still hides the guide for this visit. */
    }
  }, [hasHistory, storageKey]);

  if (hasHistory) return null;
  const choices = (
    <div className="mt-5 flex flex-wrap gap-3">
      <Button type="button" size="sm" onClick={() => setBookHelp(true)}>
        <BookOpen aria-hidden="true" className="h-4 w-4" />
        {t("navigation:dashboard.setup.addBook")}
      </Button>
      <Button type="button" size="sm" variant="outline" onClick={onFindPodcast}>
        <Headphones aria-hidden="true" className="h-4 w-4" />
        {t("navigation:dashboard.setup.findPodcast")}
      </Button>
    </div>
  );
  const help = bookHelp ? (
    <div
      role="region"
      aria-label={t("navigation:dashboard.setup.addBook")}
      className="mt-5 rounded-lg border border-border-default bg-surface-card p-4"
    >
      {onChooseBookFile && (
        <Button
          type="button"
          size="sm"
          className="mb-4"
          onClick={onChooseBookFile}
        >
          {t("navigation:dashboard.setup.chooseBookFile")}
        </Button>
      )}
      <p className="text-sm leading-relaxed text-text-secondary">
        {t("navigation:dashboard.setup.bookHelp")}
      </p>
      <code
        dir="ltr"
        className="mt-2 inline-block rounded bg-surface-muted px-2 py-1 text-xs"
      >
        library/books
      </code>
      {!onChooseBookFile && (
        <p className="mt-2 text-xs leading-relaxed text-text-muted">
          {t("navigation:dashboard.setup.hostHelp")}
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={refreshing}
          onClick={onRefresh}
        >
          {t("common:actions.refresh")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setBookHelp(false)}
        >
          {t("common:actions.close")}
        </Button>
      </div>
    </div>
  ) : null;
  if (dismissed)
    return (
      <div className="mb-8">
        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              saveDismissed(false);
              setCollapsed(false);
            }}
          >
            {t("navigation:dashboard.setup.show")}
          </Button>
        </div>
        {hasContent && (
          <>
            {choices}
            {help}
          </>
        )}
        {!hasContent && (
          <section
            aria-label={t("navigation:dashboard.setup.addContent")}
            className="border-t border-border-default py-6"
          >
            <h2 className="font-sans text-base font-semibold">
              {t("navigation:dashboard.setup.addContent")}
            </h2>
            <p className="mt-2 text-sm text-text-secondary">
              {t("navigation:dashboard.setup.choose")}
            </p>
            {choices}
            {help}
          </section>
        )}
      </div>
    );
  return (
    <section
      aria-labelledby={titleId}
      className="mb-8 rounded-xl border border-border-default bg-surface-card"
    >
      <div className="flex items-start justify-between gap-3 p-5">
        <div>
          <h2 id={titleId} className="font-sans text-base font-semibold">
            {t("navigation:dashboard.setup.title")}
          </h2>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <p className="text-xs text-text-secondary">
              {t("navigation:dashboard.setup.progress", {
                completed: formatter.formatNumber(hasContent ? 1 : 0),
              })}
            </p>
            <div
              role="progressbar"
              aria-label={t("navigation:dashboard.setup.title")}
              aria-valuemin={0}
              aria-valuemax={2}
              aria-valuenow={hasContent ? 1 : 0}
              className="flex h-1.5 w-24 shrink-0 gap-1 overflow-hidden rounded-full bg-border-default"
            >
              <span
                className={`h-full flex-1 ${hasContent ? "bg-action-primary-bg" : ""}`}
              />
              <span className="flex-1" />
            </div>
          </div>
        </div>
        <div className="flex shrink-0 gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={t(
              collapsed
                ? "navigation:dashboard.setup.expand"
                : "navigation:dashboard.setup.collapse",
            )}
            aria-expanded={!collapsed}
            aria-controls={bodyId}
            onClick={() => setCollapsed(!collapsed)}
          >
            {collapsed ? (
              <ChevronDown aria-hidden="true" className="h-4 w-4" />
            ) : (
              <ChevronUp aria-hidden="true" className="h-4 w-4" />
            )}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={t("navigation:dashboard.setup.dismiss")}
            onClick={() => saveDismissed(true)}
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </Button>
        </div>
      </div>
      <div
        id={bodyId}
        hidden={collapsed}
        className="border-t border-border-default p-3"
      >
        <ol>
          {[false, true].map((second) => {
            const active = second === hasContent;
            const done = !second && hasContent;
            return (
              <li
                key={String(second)}
                className={`rounded-lg p-4 ${active ? "bg-surface-muted/70" : ""}`}
              >
                <div className="flex items-center gap-3">
                  <span
                    aria-hidden="true"
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${done ? "border-action-primary-bg bg-action-primary-bg text-text-inverse" : "border-border-default text-text-muted"}`}
                  >
                    {done ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      formatter.formatNumber(second ? 2 : 1)
                    )}
                  </span>
                  <h3
                    className={`font-sans text-sm font-semibold ${!active && !done ? "text-text-muted" : ""}`}
                  >
                    {t(
                      second
                        ? "navigation:dashboard.setup.openContent"
                        : "navigation:dashboard.setup.addContent",
                    )}
                  </h3>
                </div>
                {active ? (
                  <div className="ms-9 mt-3">
                    <p className="text-sm leading-relaxed text-text-secondary">
                      {t(
                        hasContent
                          ? "navigation:dashboard.setup.ready"
                          : "navigation:dashboard.setup.choose",
                      )}
                    </p>
                    {hasContent ? (
                      <Button
                        type="button"
                        size="sm"
                        className="mt-5"
                        onClick={onOpenLibrary}
                      >
                        {t("navigation:dashboard.setup.openLibrary")}
                      </Button>
                    ) : (
                      <>
                        {choices}
                        {help}
                      </>
                    )}
                  </div>
                ) : second ? (
                  <p className="ms-9 mt-2 text-xs text-text-muted">
                    {t("navigation:dashboard.setup.locked")}
                  </p>
                ) : (
                  <div className="ms-9">
                    {choices}
                    {help}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
        <div className="px-4 pb-2 pt-4">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => saveDismissed(true)}
          >
            {t("navigation:dashboard.setup.later")}
          </Button>
        </div>
      </div>
    </section>
  );
}
