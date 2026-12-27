import {
  UsageAnalytics,
  type AnalyticsAdmission,
  type AnalyticsConfiguration,
  type AnalyticsStorage,
} from "@noquitlingo/shared/telemetry";

/** Public configuration is bound to ONE full backend and deployment mode. */
function readConfiguration(): AnalyticsConfiguration | null {
  const mode = import.meta.env.VITE_USAGE_ANALYTICS_MODE;
  if (mode !== "cloud" && mode !== "self-hosted") return null;
  return {
    mode,
    backend: import.meta.env.VITE_USAGE_ANALYTICS_BACKEND ?? "",
    host: import.meta.env.VITE_USAGE_ANALYTICS_HOST ?? "",
    token: import.meta.env.VITE_USAGE_ANALYTICS_TOKEN ?? "",
    environment: import.meta.env.VITE_USAGE_ANALYTICS_ENVIRONMENT,
    release: import.meta.env.VITE_USAGE_ANALYTICS_RELEASE ?? "",
    recipient: import.meta.env.VITE_USAGE_ANALYTICS_RECIPIENT ?? "",
    privacyNotice: import.meta.env.VITE_USAGE_ANALYTICS_PRIVACY_NOTICE ?? "",
    syntheticAccountIds: (
      import.meta.env.VITE_USAGE_ANALYTICS_SYNTHETIC_ACCOUNTS ?? ""
    )
      .split(",")
      .map((value: string) => value.trim())
      .filter(Boolean),
  };
}

export class WebUsageAnalytics extends UsageAnalytics {
  constructor(storage: AnalyticsStorage, randomUUID: () => string) {
    super({ storage, randomUUID });
  }

  async admit(
    admission: AnalyticsAdmission,
    configuration = readConfiguration(),
  ): Promise<void> {
    // Browser sessions have no Desktop runtime picker. Their explicitly bound
    // build declares cloud/self-hosted; Electron must keep its real runtime mode.
    const declaredAdmission =
      admission.platform === "web" &&
      admission.mode === "cloud" &&
      configuration
        ? { ...admission, mode: configuration.mode }
        : admission;
    await super.admit(declaredAdmission, configuration);
  }
}

let runtime: WebUsageAnalytics | null = null;

/** Called after client/auth admission, never as a startup/splash prerequisite. */
export function getWebUsageAnalytics(): WebUsageAnalytics | null {
  if (runtime) return runtime;
  if (typeof window === "undefined" || !readConfiguration()) return null;
  try {
    runtime = new WebUsageAnalytics(window.localStorage, () =>
      crypto.randomUUID(),
    );
    return runtime;
  } catch {
    return null;
  }
}

export function peekWebUsageAnalytics(): WebUsageAnalytics | null {
  return runtime;
}

export function retireWebUsageAnalytics(): void {
  runtime?.leave();
}
