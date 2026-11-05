import {
  AnalyticsConsent,
  AnalyticsInvitation,
  LearningAnalytics,
  resolveAnalyticsConfiguration,
  type AnalyticsAdmission,
  type AnalyticsConfiguration,
  type AnalyticsStorage,
  type ResolvedAnalyticsConfiguration,
} from "@lumoralingo/shared/telemetry";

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

export class WebUsageAnalytics {
  readonly consent: AnalyticsConsent;
  readonly invitation: AnalyticsInvitation;
  readonly learning: LearningAnalytics;
  private disclosure: ResolvedAnalyticsConfiguration | null = null;

  constructor(storage: AnalyticsStorage, randomUUID: () => string) {
    this.consent = new AnalyticsConsent({ storage, randomUUID });
    this.invitation = new AnalyticsInvitation(storage);
    this.learning = new LearningAnalytics(this.consent, randomUUID);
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
    this.disclosure = resolveAnalyticsConfiguration(
      configuration,
      declaredAdmission,
    );
    await this.consent.enter(this.disclosure?.context ?? null);
  }

  leave(): void {
    this.disclosure = null;
    this.consent.leave();
  }

  getDisclosure(): {
    recipient: string;
    privacyNotice: string;
    captureOrigin: string;
  } | null {
    if (
      !this.disclosure ||
      !this.disclosure.context.isCurrent() ||
      this.disclosure.context.synthetic
    )
      return null;
    const { recipient, privacyNotice, captureOrigin } = this.disclosure;
    return { recipient, privacyNotice, captureOrigin };
  }

  async choose(decision: "granted" | "denied"): Promise<boolean> {
    // Even a failed Settings decision must not cause a later invitation to nag.
    this.invitation.suppress();
    return this.consent.choose(decision);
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

export function retireWebUsageAnalytics(): void {
  runtime?.leave();
}
