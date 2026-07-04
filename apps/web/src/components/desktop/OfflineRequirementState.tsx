import { Link } from "react-router-dom";
import { CloudOff } from "lucide-react";
import type { FeatureCapability } from "../../utils/offlineCapabilities";
import type { DesktopProviderRuntimeCapability } from "../../utils/providerCapabilities";

type OfflineRequirementStateProps = {
  capability?: FeatureCapability;
  title?: string;
  description?: string;
};

const PROVIDER_LABELS: Record<string, string> = {
  ai: "AI",
  voice: "Voice",
  ocr: "OCR",
  transcription: "Transcription",
  realtime_caption: "Live captions",
};

function getProviderStatusLabel(status: DesktopProviderRuntimeCapability) {
  if (!status.configured) {
    return "Not configured";
  }
  if (status.mode === "local") {
    return "Local endpoint configured";
  }
  if (status.mode === "remote") {
    return "Remote endpoint configured";
  }
  return "Configured";
}

function getProviderStatusDescription(status: DesktopProviderRuntimeCapability) {
  if (!status.configured) {
    return "Configure this provider in Settings before supported adapters can use it.";
  }
  if (status.sendsContentOffDevice) {
    return "Requires network and may send selected content outside this device when invoked.";
  }
  return "Can remain local-first when this feature's adapter is available.";
}

export default function OfflineRequirementState({
  capability,
  title = "This feature needs Cloud or a self-hosted server",
  description = "This route has not been connected to the local backend data source yet. Local-Only mode keeps you in supported local surfaces instead of sending you to cloud login.",
}: OfflineRequirementStateProps) {
  const resolvedTitle = capability?.title || title;
  const resolvedDescription = capability?.description || description;
  const providerStatus = capability?.providerStatus?.filter(
    (status) => capability.providerDomains?.includes(status.domain) ?? true,
  );

  return (
    <main className="min-h-screen bg-surface-canvas px-6 py-8 text-text-primary">
      <div className="mx-auto flex min-h-[60vh] w-full max-w-2xl flex-col justify-center gap-5">
        <span className="inline-flex h-12 w-12 items-center justify-center rounded-md bg-surface-raised">
          <CloudOff aria-hidden="true" size={24} />
        </span>
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-normal">
            {resolvedTitle}
          </h1>
          <p className="text-sm leading-6 text-text-secondary">
            {resolvedDescription}
          </p>
        </div>
        {providerStatus?.length ? (
          <section
            aria-label="Provider status"
            className="rounded-md border border-border-subtle bg-surface-raised p-4"
          >
            <h2 className="text-sm font-semibold text-text-primary">
              Provider status
            </h2>
            <div className="mt-3 space-y-3">
              {providerStatus.map((status) => (
                <div
                  key={status.domain}
                  className="grid gap-1 sm:grid-cols-[140px_1fr]"
                >
                  <div className="text-sm font-medium text-text-primary">
                    {PROVIDER_LABELS[status.domain] || status.domain}
                  </div>
                  <div className="text-sm text-text-secondary">
                    <div className="font-medium text-text-primary">
                      {getProviderStatusLabel(status)}
                    </div>
                    <p className="mt-1 leading-5">
                      {getProviderStatusDescription(status)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </section>
        ) : null}
        <div className="flex flex-wrap gap-3">
          <Link
            to="/nav"
            className="rounded-md bg-action-primary-bg px-4 py-2 text-sm font-medium text-action-primary-fg transition hover:bg-action-primary-bg-hover"
          >
            Home
          </Link>
          <Link
            to="/settings"
            className="rounded-md border border-border-subtle px-4 py-2 text-sm font-medium text-text-primary transition hover:border-action-primary-bg"
          >
            Settings
          </Link>
        </div>
      </div>
    </main>
  );
}
