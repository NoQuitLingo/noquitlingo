import { useState } from "react";
import type { MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

const COACH_ACTIONS: MessageKey[] = [
  "learning:practice.coach.actions.skeleton",
  "learning:practice.coach.actions.followUp",
  "learning:practice.coach.actions.deepAnalysis",
  "learning:practice.coach.actions.alternatives",
  "learning:practice.coach.actions.recommendNext",
];

export default function PracticeCoachPanel() {
  const { t } = useI18n();
  const [activeAction, setActiveAction] = useState<MessageKey | null>(null);

  return (
    <aside className="rounded-[1.75rem] border border-border bg-surface-card/90 p-4 shadow-sm">
      <p className="text-xs uppercase tracking-[0.24em] text-text-muted">
        {t("learning:practice.coach.eyebrow")}
      </p>
      <h2 className="mt-2 text-lg font-semibold text-text-primary">
        {t("learning:practice.coach.title")}
      </h2>
      <p className="mt-2 text-sm leading-6 text-text-secondary">
        {t("learning:practice.coach.description")}
      </p>
      <div className="mt-4 flex flex-col gap-2">
        {COACH_ACTIONS.map((action) => (
          <button
            key={action}
            type="button"
            onClick={() => setActiveAction(action)}
            className="rounded-2xl border border-border bg-surface-canvas/70 px-3 py-2 text-start text-sm font-medium text-text-secondary transition-colors hover:border-action-primary-bg/40 hover:text-text-primary"
          >
            {t(action)}
          </button>
        ))}
      </div>
      {activeAction ? (
        <p className="mt-4 rounded-2xl border border-border bg-surface-canvas/70 px-3 py-2 text-sm leading-6 text-text-secondary">
          {t("learning:practice.coach.notConnected", {
            action: t(activeAction),
          })}
        </p>
      ) : null}
    </aside>
  );
}
