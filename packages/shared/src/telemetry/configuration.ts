import {
  normalizeDestination,
  validMetadata,
  type AnalyticsEnvironment,
  type AnalyticsPlatform,
} from "./contracts";
import type { AnalyticsContext } from "./consent";

/** Public capture configuration; never place query/admin credentials here. */
export interface AnalyticsConfiguration {
  mode: "cloud" | "self-hosted";
  backend: string;
  host: string;
  token: string;
  environment: AnalyticsEnvironment;
  release: string;
  recipient: string;
  privacyNotice: string;
  syntheticAccountIds: readonly string[];
}
export interface AnalyticsAdmission {
  mode: AnalyticsContext["mode"];
  backend: string;
  account: string | null;
  admitted: boolean;
  platform: AnalyticsPlatform;
  isCurrent(): boolean;
}
export interface ResolvedAnalyticsConfiguration {
  context: AnalyticsContext;
  recipient: string;
  privacyNotice: string;
  captureOrigin: string;
}

function normalizeBackend(value: string): string | null {
  try {
    const url = new URL(value);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return null;
    return url.href.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/**
 * A binary's cloud capture token never authorizes reporting for a user-selected
 * server. The full configured backend AND mode must match current admission.
 * Missing configuration disables the optional control; no inferred vendor host.
 */
export function resolveAnalyticsConfiguration(
  configuration: AnalyticsConfiguration | null,
  admission: AnalyticsAdmission,
): ResolvedAnalyticsConfiguration | null {
  if (
    !configuration ||
    !admission.admitted ||
    !admission.account ||
    (admission.mode !== "cloud" && admission.mode !== "self-hosted") ||
    configuration.mode !== admission.mode
  )
    return null;
  const backend = normalizeBackend(admission.backend);
  if (!backend || backend !== normalizeBackend(configuration.backend))
    return null;
  const destination = normalizeDestination(configuration);
  const metadata = {
    platform: admission.platform,
    environment: configuration.environment,
    release: configuration.release,
  };
  if (
    !destination ||
    !validMetadata(metadata) ||
    typeof configuration.recipient !== "string" ||
    !configuration.recipient.trim() ||
    configuration.recipient.length > 100 ||
    !Array.isArray(configuration.syntheticAccountIds) ||
    configuration.syntheticAccountIds.length > 64 ||
    !configuration.syntheticAccountIds.every(
      (id) => typeof id === "string" && id.length > 0 && id.length <= 256,
    )
  )
    return null;
  try {
    if (!admission.isCurrent()) return null;
    const notice = new URL(configuration.privacyNotice);
    if (
      notice.protocol !== "https:" ||
      notice.username ||
      notice.password ||
      notice.search ||
      notice.hash
    )
      return null;
    return {
      context: {
        mode: admission.mode,
        backend,
        account: admission.account,
        synthetic: configuration.syntheticAccountIds.includes(
          admission.account,
        ),
        isCurrent: admission.isCurrent,
        destination,
        metadata,
      },
      recipient: configuration.recipient.trim(),
      privacyNotice: notice.href,
      captureOrigin: destination.host,
    };
  } catch {
    return null;
  }
}
