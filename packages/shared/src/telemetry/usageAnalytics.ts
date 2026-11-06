import { AnalyticsConsent, type AnalyticsConsentOptions } from "./consent";
import {
  resolveAnalyticsConfiguration,
  type AnalyticsAdmission,
  type AnalyticsConfiguration,
  type ResolvedAnalyticsConfiguration,
} from "./configuration";
import { AnalyticsInvitation } from "./invitation";
import { ActiveUseClock } from "./activeUse";
import { LearningAnalytics } from "./learning";

/** One optional owner; platform composition supplies storage, transport and proof. */
export class UsageAnalytics {
  readonly consent: AnalyticsConsent;
  readonly invitation: AnalyticsInvitation;
  readonly learning: LearningAnalytics;
  private disclosure: ResolvedAnalyticsConfiguration | null = null;

  constructor(options: AnalyticsConsentOptions) {
    this.consent = new AnalyticsConsent(options);
    this.invitation = new AnalyticsInvitation(options.storage);
    this.learning = new LearningAnalytics(this.consent, options.randomUUID);
  }

  /** Local eligibility is not optional event collection. Its installation-local
   * owner survives ordinary credential expiry, but not an account/backend handoff.
   * Platforms provide that separate identity fence; it cannot authorize sends. */
  createActiveUse(isCurrent: () => boolean): ActiveUseClock {
    return new ActiveUseClock(this.invitation, isCurrent);
  }

  async admit(
    admission: AnalyticsAdmission,
    configuration: AnalyticsConfiguration | null,
  ): Promise<void> {
    this.disclosure = resolveAnalyticsConfiguration(configuration, admission);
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
    // A failed Settings decision must not cause a later invitation to nag.
    this.invitation.suppress();
    return this.consent.choose(decision);
  }
}
