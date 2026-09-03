import type { MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { CloudOff } from "lucide-react";
import { Link } from "react-router-dom";
import type { DesktopProviderDomain } from "../../utils/desktopBridge";
import type { FeatureCapability } from "../../utils/offlineCapabilities";
import type { DesktopProviderRuntimeCapability } from "../../utils/providerCapabilities";

type OfflineRequirementStateProps = {
  capability?: FeatureCapability;
  title?: string;
  description?: string;
};

const PROVIDER_LABEL_KEYS: Record<DesktopProviderDomain, MessageKey> = {
  ai: "desktop:offline.providers.ai",
  voice: "desktop:offline.providers.voice",
  ocr: "desktop:offline.providers.ocr",
  transcription: "desktop:offline.providers.transcription",
  realtime_caption: "desktop:offline.providers.realtimeCaption",
};

function getProviderStatusLabelKey(
  status: DesktopProviderRuntimeCapability,
): MessageKey {
  if (!status.configured) {
    return "desktop:offline.providerStatus.notConfigured";
  }
  if (status.mode === "local") {
    return "desktop:offline.providerStatus.local";
  }
  if (status.mode === "remote") {
    return "desktop:offline.providerStatus.remote";
  }
  return "desktop:offline.providerStatus.configured";
}

function getProviderStatusDescriptionKey(
  status: DesktopProviderRuntimeCapability,
): MessageKey {
  if (!status.configured) {
    return "desktop:offline.providerStatus.setup";
  }
  if (status.sendsContentOffDevice) {
    return "desktop:offline.providerStatus.offDevice";
  }
  return "desktop:offline.providerStatus.onDevice";
}

export default function OfflineRequirementState({
  capability,
  title,
  description,
}: OfflineRequirementStateProps) {
  const { formatMessage, t } = useI18n();
  const resolvedTitle = capability?.titleDescriptor
    ? formatMessage(capability.titleDescriptor)
    : (title ?? t("desktop:offline.defaultTitle"));
  const resolvedDescription = capability?.descriptionDescriptor
    ? formatMessage(capability.descriptionDescriptor)
    : (description ?? t("desktop:offline.defaultDescription"));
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
            aria-label={t("desktop:offline.serviceStatus")}
            className="rounded-md border border-border-subtle bg-surface-raised p-4"
          >
            <h2 className="text-sm font-semibold text-text-primary">
              {t("desktop:offline.serviceStatus")}
            </h2>
            <div className="mt-3 space-y-3">
              {providerStatus.map((status) => (
                <div
                  key={status.domain}
                  className="grid gap-1 sm:grid-cols-[140px_1fr]"
                >
                  <div className="text-sm font-medium text-text-primary">
                    {t(PROVIDER_LABEL_KEYS[status.domain])}
                  </div>
                  <div className="text-sm text-text-secondary">
                    <div className="font-medium text-text-primary">
                      {t(getProviderStatusLabelKey(status))}
                    </div>
                    <p className="mt-1 leading-5">
                      {t(getProviderStatusDescriptionKey(status))}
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
            {t("desktop:offline.actions.home")}
          </Link>
          <Link
            to="/settings"
            className="rounded-md border border-border-subtle px-4 py-2 text-sm font-medium text-text-primary transition hover:border-action-primary-bg"
          >
            {t("desktop:offline.actions.settings")}
          </Link>
        </div>
      </div>
    </main>
  );
}
