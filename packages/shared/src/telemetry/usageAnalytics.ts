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

export interface AnalyticsInvitationOffer {
  readonly recipient: string;
  readonly privacyNotice: string;
  readonly captureOrigin: string;
  isCurrent(): boolean;
  choose(decision: "granted" | "denied"): Promise<boolean>;
}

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
    return new ActiveUseClock(
      this.invitation,
      isCurrent,
      undefined,
      () => this.learning.needsActiveTime,
    );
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

  /** Browser callers must hold the installation-wide Web Lock while presenting.
   * The returned choice is bound to THIS admission, never the next account. */
  claimInvitation(state: {
    visible: boolean;
    naturalStop: boolean;
    playing: boolean;
  }): AnalyticsInvitationOffer | null {
    const context = this.disclosure;
    const disclosure = this.getDisclosure();
    const snapshot = this.consent.snapshot();
    const isCurrent = () =>
      context !== null &&
      this.disclosure === context &&
      context.context.isCurrent();
    if (
      !disclosure ||
      !snapshot.available ||
      snapshot.error ||
      !this.invitation.claimOffer({
        ...state,
        allowedContext: isCurrent(),
        hasDecision: snapshot.decision !== "unset",
      })
    )
      return null;
    return {
      ...disclosure,
      isCurrent,
      choose: (decision) =>
        isCurrent() && this.consent.snapshot().decision === "unset"
          ? this.choose(decision)
          : Promise.resolve(false),
    };
  }

  async choose(decision: "granted" | "denied"): Promise<boolean> {
    // A failed Settings decision must not cause a later invitation to nag.
    this.invitation.suppress();
    return this.consent.choose(decision);
  }
}
