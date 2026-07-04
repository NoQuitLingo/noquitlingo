import { useState } from "react";
import { Cloud, HardDrive, Server } from "lucide-react";
import { useDesktopRuntime } from "../../context/DesktopRuntimeContext";

export default function DesktopFirstRun() {
  const {
    chooseCloud,
    chooseLocalOnly,
    chooseSelfHosted,
    cloudChoiceAvailable,
    officialCloudApiOrigin,
  } = useDesktopRuntime();
  const [selfHostedOrigin, setSelfHostedOrigin] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState<
    "cloud" | "local-only" | "self-hosted" | null
  >(null);

  const handleCloud = async () => {
    setError("");
    setSubmitting("cloud");
    try {
      const ok = await chooseCloud();
      if (!ok) {
        setError("Cloud is not configured in this desktop build.");
      }
    } finally {
      setSubmitting(null);
    }
  };

  const handleLocalOnly = async () => {
    setError("");
    setSubmitting("local-only");
    try {
      await chooseLocalOnly();
    } finally {
      setSubmitting(null);
    }
  };

  const handleSelfHosted = async () => {
    setError("");
    setSubmitting("self-hosted");
    try {
      const ok = await chooseSelfHosted(selfHostedOrigin);
      if (!ok) {
        setError("Enter a valid http or https server origin.");
      }
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <main className="min-h-screen bg-surface-canvas text-text-primary">
      <div className="mx-auto flex min-h-screen w-full max-w-5xl flex-col justify-center gap-8 px-6 py-10">
        <div className="space-y-3">
          <p className="text-sm font-medium uppercase tracking-normal text-text-muted">
            Desktop setup
          </p>
          <h1 className="text-3xl font-semibold tracking-normal md:text-4xl">
            Choose where LumoraLingo keeps your learning data
          </h1>
          <p className="max-w-3xl text-base leading-7 text-text-secondary">
            You can use the hosted service, connect your own server, or start
            with a local profile on this computer. Provider-backed AI, OCR,
            transcription, and voice features run only after you configure a
            provider.
          </p>
        </div>

        {error ? (
          <div className="rounded-md border border-status-error-border bg-status-error-bg px-4 py-3 text-sm text-status-error-fg">
            {error}
          </div>
        ) : null}

        <div className="grid gap-4 md:grid-cols-3">
          <button
            type="button"
            onClick={handleCloud}
            disabled={!cloudChoiceAvailable || submitting !== null}
            className="flex min-h-64 flex-col items-start gap-4 rounded-lg border border-action-primary-bg bg-surface-card p-5 text-left shadow-sm transition hover:border-action-primary-bg-hover disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span className="inline-flex h-11 w-11 items-center justify-center rounded-md bg-action-primary-bg text-action-primary-fg">
              <Cloud aria-hidden="true" size={22} />
            </span>
            <span>
              <span className="mb-1 block text-xs font-semibold uppercase tracking-normal text-action-primary-bg">
                Recommended
              </span>
              <span className="block text-lg font-semibold">
                Use LumoraLingo Cloud
              </span>
            </span>
            <span className="text-sm leading-6 text-text-secondary">
              Sync supported learning data after login. Imported books and
              downloaded media stay local unless a separate upload is confirmed.
            </span>
            <span className="mt-auto text-xs text-text-muted">
              {officialCloudApiOrigin || "Cloud origin is not configured"}
            </span>
          </button>

          <button
            type="button"
            onClick={handleLocalOnly}
            disabled={submitting !== null}
            className="flex min-h-64 flex-col items-start gap-4 rounded-lg border border-border-subtle bg-surface-card p-5 text-left shadow-sm transition hover:border-action-primary-bg disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span className="inline-flex h-11 w-11 items-center justify-center rounded-md bg-surface-raised text-text-primary">
              <HardDrive aria-hidden="true" size={22} />
            </span>
            <span className="block text-lg font-semibold">
              Keep everything on this computer
            </span>
            <span className="text-sm leading-6 text-text-secondary">
              Start with a local profile. Supported local features write to the
              local backend database immediately, and cloud sync stays off until
              you explicitly choose it.
            </span>
            <span className="mt-auto text-xs text-text-muted">
              No cloud account required
            </span>
          </button>

          <div className="flex min-h-64 flex-col gap-4 rounded-lg border border-border-subtle bg-surface-card p-5 shadow-sm">
            <span className="inline-flex h-11 w-11 items-center justify-center rounded-md bg-surface-raised text-text-primary">
              <Server aria-hidden="true" size={22} />
            </span>
            <div>
              <span className="block text-lg font-semibold">
                Connect to my server
              </span>
              <p className="mt-2 text-sm leading-6 text-text-secondary">
                Use a self-hosted backend while keeping a local outbox and cache
                for offline resilience.
              </p>
            </div>
            <label className="mt-auto block text-sm font-medium text-text-secondary">
              Server origin
              <input
                value={selfHostedOrigin}
                onChange={(event) => setSelfHostedOrigin(event.target.value)}
                placeholder="https://api.example.com"
                className="mt-2 w-full rounded-md border border-border-subtle bg-surface-canvas px-3 py-2 text-sm text-text-primary outline-none focus:border-action-primary-bg"
              />
            </label>
            <button
              type="button"
              onClick={handleSelfHosted}
              disabled={submitting !== null || !selfHostedOrigin.trim()}
              className="rounded-md bg-action-primary-bg px-4 py-2 text-sm font-medium text-action-primary-fg transition hover:bg-action-primary-bg-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              Connect to my server
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
