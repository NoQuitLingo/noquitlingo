import { useState } from "react";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { Cloud, HardDrive, Server } from "lucide-react";
import { useDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";

export default function DesktopFirstRun() {
  const { formatMessage, t } = useI18n();
  const {
    chooseCloud,
    chooseLocalOnly,
    chooseSelfHosted,
    cloudChoiceAvailable,
  } = useDesktopRuntime();
  const [selfHostedOrigin, setSelfHostedOrigin] = useState("");
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [submitting, setSubmitting] = useState<
    "cloud" | "local-only" | "self-hosted" | null
  >(null);

  const handleCloud = async () => {
    setError(null);
    setSubmitting("cloud");
    try {
      const ok = await chooseCloud();
      if (!ok) {
        setError(describeMessage("desktop:firstRun.errors.cloudBuild"));
      }
    } catch (error) {
      setError(
        resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "desktop:firstRun.errors.cloudTitle",
            ),
            messageDescriptor: describeMessage(
              "desktop:firstRun.errors.cloudMessage",
            ),
          },
          { operation: "desktop.first_run.cloud" },
        ).messageDescriptor,
      );
    } finally {
      setSubmitting(null);
    }
  };

  const handleLocalOnly = async () => {
    setError(null);
    setSubmitting("local-only");
    try {
      await chooseLocalOnly();
    } catch (error) {
      setError(
        resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "desktop:firstRun.errors.localTitle",
            ),
            messageDescriptor: describeMessage(
              "desktop:firstRun.errors.localMessage",
            ),
          },
          { operation: "desktop.first_run.local_only" },
        ).messageDescriptor,
      );
    } finally {
      setSubmitting(null);
    }
  };

  const handleSelfHosted = async () => {
    setError(null);
    setSubmitting("self-hosted");
    try {
      const ok = await chooseSelfHosted(selfHostedOrigin);
      if (!ok) {
        setError(describeMessage("desktop:firstRun.errors.invalidServer"));
      }
    } catch (error) {
      setError(
        resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "desktop:firstRun.errors.serverTitle",
            ),
            messageDescriptor: describeMessage(
              "desktop:firstRun.errors.serverMessage",
            ),
          },
          { operation: "desktop.first_run.self_hosted" },
        ).messageDescriptor,
      );
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <main className="min-h-screen bg-surface-canvas text-text-primary">
      <div className="mx-auto flex min-h-screen w-full max-w-5xl flex-col justify-center gap-8 px-6 py-10">
        <div className="space-y-3">
          <p className="text-sm font-medium uppercase tracking-normal text-text-muted">
            {t("desktop:firstRun.eyebrow")}
          </p>
          <h1 className="text-3xl font-semibold tracking-normal md:text-4xl">
            {t("desktop:firstRun.title")}
          </h1>
          <p className="max-w-3xl text-base leading-7 text-text-secondary">
            {t("desktop:firstRun.description")}
          </p>
        </div>

        {error ? (
          <div
            role="alert"
            className="rounded-md border border-status-error-border bg-status-error-bg px-4 py-3 text-sm text-status-error-fg"
          >
            {formatMessage(error)}
          </div>
        ) : null}

        <div className="grid gap-4 md:grid-cols-3">
          <button
            type="button"
            onClick={handleCloud}
            aria-busy={submitting === "cloud" || undefined}
            disabled={!cloudChoiceAvailable || submitting !== null}
            className="flex min-h-64 flex-col items-start gap-4 rounded-lg border border-action-primary-bg bg-surface-card p-5 text-start shadow-sm transition hover:border-action-primary-bg-hover disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span className="inline-flex h-11 w-11 items-center justify-center rounded-md bg-action-primary-bg text-action-primary-fg">
              <Cloud aria-hidden="true" size={22} />
            </span>
            <span>
              <span className="mb-1 block text-xs font-semibold uppercase tracking-normal text-action-primary-bg">
                {t("desktop:firstRun.recommended")}
              </span>
              <span className="block text-lg font-semibold">
                {t("desktop:firstRun.cloud.title")}
              </span>
            </span>
            <span className="text-sm leading-6 text-text-secondary">
              {t("desktop:firstRun.cloud.description")}
            </span>
            <span className="mt-auto text-xs text-text-muted">
              {t("desktop:firstRun.cloud.hint")}
            </span>
          </button>

          <button
            type="button"
            onClick={handleLocalOnly}
            aria-busy={submitting === "local-only" || undefined}
            disabled={submitting !== null}
            className="flex min-h-64 flex-col items-start gap-4 rounded-lg border border-border-subtle bg-surface-card p-5 text-start shadow-sm transition hover:border-action-primary-bg disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span className="inline-flex h-11 w-11 items-center justify-center rounded-md bg-surface-raised text-text-primary">
              <HardDrive aria-hidden="true" size={22} />
            </span>
            <span className="block text-lg font-semibold">
              {t("desktop:firstRun.local.title")}
            </span>
            <span className="text-sm leading-6 text-text-secondary">
              {t("desktop:firstRun.local.description")}
            </span>
            <span className="mt-auto text-xs text-text-muted">
              {t("desktop:firstRun.local.hint")}
            </span>
          </button>

          <div className="flex min-h-64 flex-col gap-4 rounded-lg border border-border-subtle bg-surface-card p-5 shadow-sm">
            <span className="inline-flex h-11 w-11 items-center justify-center rounded-md bg-surface-raised text-text-primary">
              <Server aria-hidden="true" size={22} />
            </span>
            <div>
              <span className="block text-lg font-semibold">
                {t("desktop:firstRun.server.title")}
              </span>
              <p className="mt-2 text-sm leading-6 text-text-secondary">
                {t("desktop:firstRun.server.description")}
              </p>
            </div>
            <label className="mt-auto block text-sm font-medium text-text-secondary">
              {t("desktop:firstRun.server.address")}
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
              aria-busy={submitting === "self-hosted" || undefined}
              disabled={submitting !== null || !selfHostedOrigin.trim()}
              className="rounded-md bg-action-primary-bg px-4 py-2 text-sm font-medium text-action-primary-fg transition hover:bg-action-primary-bg-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {t("desktop:firstRun.server.connect")}
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
