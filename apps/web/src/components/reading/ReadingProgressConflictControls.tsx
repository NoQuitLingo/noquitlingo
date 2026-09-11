import { useId } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  useReadingProgressDecision,
  type ReadingProgressConflict,
} from "@lumoralingo/shared";
import { getWebClientCache } from "../../lib/webClientCache";

export function ReadingProgressConflictControls({
  conflict,
  onResolved,
}: {
  conflict: ReadingProgressConflict;
  onResolved: () => void | Promise<unknown>;
}) {
  const { data, actions } = useReadingProgressDecision(
    conflict,
    getWebClientCache(),
    onResolved,
  );
  return (
    <ReadingProgressConflictView
      candidates={conflict.candidates}
      busy={data.busy}
      failed={data.failed}
      onChoose={(choice) => {
        void actions.choose(choice);
      }}
      onRefresh={() => {
        void onResolved();
      }}
    />
  );
}

export function ReadingProgressConflictView({
  candidates,
  busy,
  failed,
  onChoose,
  onRefresh,
}: {
  candidates: ReadonlyArray<{ index: number }>;
  busy: boolean;
  failed: boolean;
  onChoose: (choice: "remote" | number) => void;
  onRefresh: () => void;
}) {
  const { t, formatter } = useI18n();
  const titleId = useId();
  const buttonClass =
    "rounded-lg border border-border px-4 py-2 text-sm text-text-primary disabled:opacity-50";
  return (
    <section
      aria-labelledby={titleId}
      data-testid="reading-progress-conflict"
      className="border-b border-border bg-surface-card px-5 py-3"
    >
      <h2 id={titleId} className="font-semibold">
        {t("reading:progressConflict.title")}
      </h2>
      <p className="mt-1 text-sm text-text-secondary">
        {t("reading:progressConflict.description")}
      </p>
      {busy && (
        <p role="status" className="mt-2 text-sm">
          {t("reading:progressConflict.busy")}
        </p>
      )}
      {failed && (
        <p role="alert" className="mt-2 text-sm">
          {t("reading:progressConflict.failed")}
        </p>
      )}
      <div className="mt-3 flex max-h-48 flex-wrap gap-2 overflow-y-auto">
        {failed ? (
          <button className={buttonClass} onClick={onRefresh}>
            {t("reading:progressConflict.refresh")}
          </button>
        ) : (
          <>
            <button
              className={buttonClass}
              disabled={busy}
              onClick={() => onChoose("remote")}
            >
              {t("reading:progressConflict.keepRemote")}
            </button>
            {candidates.map((candidate, index) => (
              <button
                key={index}
                className={buttonClass}
                disabled={busy}
                onClick={() => onChoose(index)}
              >
                {t("reading:progressConflict.useLocal", {
                  number: formatter.formatNumber(candidate.index + 1),
                })}
              </button>
            ))}
          </>
        )}
      </div>
    </section>
  );
}
