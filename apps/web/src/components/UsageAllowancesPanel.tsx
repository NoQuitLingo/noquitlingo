import { useUsageAllowancePresentation } from "@lumoralingo/shared";

export function UsageAllowancesPanel() {
  const view = useUsageAllowancePresentation();
  if (!view.visible) return null;
  return (
    <section
      className="mt-6 space-y-4 border-t border-border-default pt-6"
      aria-label={view.title}
    >
      <div className="flex items-center justify-between gap-4">
        <h3 className="font-semibold text-text-primary">{view.title}</h3>
        <button
          type="button"
          onClick={view.refresh}
          className="rounded px-3 py-2 text-sm text-text-primary focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          {view.refreshLabel}
        </button>
      </div>
      {view.message ? (
        <p role="status" className="text-sm text-text-secondary">
          {view.message}
        </p>
      ) : null}
      {view.pending ? (
        <p className="text-sm text-text-secondary">{view.pending}</p>
      ) : null}
      {view.concurrency ? (
        <p className="text-sm text-text-secondary">{view.concurrency}</p>
      ) : null}
      <dl className="space-y-4">
        {view.rows.map((row) => (
          <div key={row.id}>
            <dt className="text-sm font-medium text-text-primary">
              {row.title}
            </dt>
            <dd className="space-y-1 text-sm text-text-secondary">
              {row.unavailable ? <p>{row.unavailable}</p> : null}
              {row.windows.map((window) => (
                <div key={window.period} className="py-1">
                  <p>{window.summary}</p>
                  <p>{window.consumption}</p>
                  <p>{window.reset}</p>
                </div>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
