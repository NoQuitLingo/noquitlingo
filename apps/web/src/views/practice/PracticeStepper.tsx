interface PracticeStepperProps {
  sessionId: number;
  starterPrompt: string;
}

export default function PracticeStepper({
  sessionId: _sessionId,
  starterPrompt,
}: PracticeStepperProps) {
  return (
    <section className="rounded-[1.75rem] border border-border bg-bg-surface/90 p-5 shadow-sm">
      <p className="text-xs uppercase tracking-[0.24em] text-text-muted">
        Minimum Loop
      </p>
      <h2 className="mt-2 text-xl font-semibold text-text-primary">
        Write first, then revise once
      </h2>
      <p className="mt-3 rounded-2xl border border-border bg-bg-base/70 px-4 py-3 text-sm leading-6 text-text-secondary">
        {starterPrompt}
      </p>
      <p className="mt-3 text-sm text-text-muted">
        The feedback and revision controls come next in this flow.
      </p>
    </section>
  );
}
