import { useState } from "react";

const COACH_ACTIONS = [
  "Help me build a skeleton",
  "Ask me a follow-up",
  "Deep analysis",
  "Alternative expressions",
  "Recommend next",
];

export default function PracticeCoachPanel() {
  const [activeAction, setActiveAction] = useState<string | null>(null);

  return (
    <aside className="rounded-[1.75rem] border border-border bg-surface-card/90 p-4 shadow-sm">
      <p className="text-xs uppercase tracking-[0.24em] text-text-muted">
        AI Coach
      </p>
      <h2 className="mt-2 text-lg font-semibold text-text-primary">
        Keep it light
      </h2>
      <p className="mt-2 text-sm leading-6 text-text-secondary">
        Ask for a hint, a follow-up, or a deeper explanation after you have tried
        your own sentence.
      </p>
      <div className="mt-4 flex flex-col gap-2">
        {COACH_ACTIONS.map((action) => (
          <button
            key={action}
            type="button"
            onClick={() => setActiveAction(action)}
            className="rounded-2xl border border-border bg-surface-canvas/70 px-3 py-2 text-left text-sm font-medium text-text-secondary transition-colors hover:border-action-primary-bg/40 hover:text-text-primary"
          >
            {action}
          </button>
        ))}
      </div>
      {activeAction ? (
        <p className="mt-4 rounded-2xl border border-border bg-surface-canvas/70 px-3 py-2 text-sm leading-6 text-text-secondary">
          {activeAction} will use your current attempt once the full coach
          actions are connected.
        </p>
      ) : null}
    </aside>
  );
}
