import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import {
  ANALYTICS_POLICY_VERSION,
  analyticsQueueKey,
  isRandomId,
  isRecord,
  normalizeDestination,
  validMetadata,
  type AnalyticsDestination,
  type AnalyticsMetadata,
  type AnalyticsMilestone,
  type AnalyticsStorage,
} from "./contracts";
import { purgeOwnedAnalyticsQueue } from "./queueStorage";
import type {
  AnalyticsAdapter,
  AnalyticsAdapterOptions,
} from "./posthogAdapter";

export type ConsentDecision = "unset" | "denied" | "granted";
export interface AnalyticsContext {
  mode: "cloud" | "self-hosted" | "local-only" | "unset";
  /** Exact normalized API base, including any installation-specific path. Local only. */
  backend: string;
  /** Auth-admitted account identifier, or an explicit anonymous identity. Local only. */
  account: string;
  synthetic: boolean;
  /** Captured auth/runtime generation; remains false after A→B→A or logout. */
  isCurrent(): boolean;
  destination: AnalyticsDestination;
  metadata: AnalyticsMetadata;
}
interface ConsentRecord {
  version: number;
  scope: string;
  decision: ConsentDecision;
  updatedAt: number;
  grantId: string;
}
interface Admission {
  scope: string;
  identity: string;
  context: AnalyticsContext;
}
export interface ConsentSnapshot {
  decision: ConsentDecision;
  available: boolean;
  collecting: boolean;
  error: "storage" | "sdk" | null;
}
export interface AnalyticsConsentOptions {
  storage: AnalyticsStorage;
  randomUUID(): string;
  now?: () => number;
  transport?: typeof fetch;
  /** Native modules are resolved only after a saved grant, then admission is rechecked. */
  loadTransport?: () => Promise<typeof fetch>;
  /** Test seam for the lazy module, not a substitute SDK in adapter contract tests. */
  loadAdapter?: () => Promise<{
    createPostHogAdapter(
      options: AnalyticsAdapterOptions,
    ): AnalyticsAdapter | null;
  }>;
}

const INSTALLATION_KEY = "noquitlingo:analytics:installation:v1";
const consentKey = (scope: string) =>
  `noquitlingo:analytics:consent:v1:${scope}`;
const digest = (installation: string, value: unknown) =>
  bytesToHex(
    hmac(sha256, utf8ToBytes(installation), utf8ToBytes(JSON.stringify(value))),
  );

function parseRecord(
  raw: string | null,
  scope: string,
  now: number,
): ConsentRecord | null {
  if (!raw || raw.length > 1024) return null;
  const value: unknown = JSON.parse(raw);
  if (
    !isRecord(value) ||
    value.version !== ANALYTICS_POLICY_VERSION ||
    value.scope !== scope ||
    !["unset", "denied", "granted"].includes(String(value.decision)) ||
    !isRandomId(value.grantId) ||
    typeof value.updatedAt !== "number" ||
    value.updatedAt < 0 ||
    value.updatedAt > now
  )
    return null;
  return value as unknown as ConsentRecord;
}

/** One owner per client runtime. Not a store setting and never account-synced. */
export class AnalyticsConsent {
  private epoch = 0;
  private gate = false;
  private admission: Admission | null = null;
  private record: ConsentRecord | null = null;
  private adapter: AnalyticsAdapter | null = null;
  private error: ConsentSnapshot["error"] = null;
  private persistenceFailed = false;
  private lastSnapshot: ConsentSnapshot | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;

  constructor(private readonly options: AnalyticsConsentOptions) {
    this.now = options.now ?? Date.now;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): ConsentSnapshot {
    const next: ConsentSnapshot = {
      decision: this.record?.decision ?? "unset",
      available: this.admission !== null,
      collecting: this.gate && (this.adapter?.status().active ?? false),
      error: this.error,
    };
    const previous = this.lastSnapshot;
    if (
      previous &&
      previous.decision === next.decision &&
      previous.available === next.available &&
      previous.collecting === next.collecting &&
      previous.error === next.error
    )
      return previous;
    this.lastSnapshot = next;
    return next;
  }

  private publish(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        /* Optional observers cannot break product actions. */
      }
    }
  }

  /** Synchronous gate closure happens before logout, account/destination/mode changes. */
  leave(): void {
    this.epoch++;
    this.gate = false;
    this.retireAdapter();
    this.admission = null;
    this.record = null;
    this.error = null;
    this.publish();
  }

  /** Call only after auth/runtime admission. A cached user is not authority. */
  async enter(input: AnalyticsContext | null): Promise<void> {
    this.leave();
    if (
      !input ||
      (input.mode !== "cloud" && input.mode !== "self-hosted") ||
      input.synthetic ||
      !input.account ||
      input.account.length > 256 ||
      !validMetadata(input.metadata)
    )
      return;
    const destination = normalizeDestination(input.destination);
    if (!destination) return;
    try {
      if (!input.isCurrent()) return;
      const backend = new URL(input.backend);
      if (
        !["http:", "https:"].includes(backend.protocol) ||
        backend.username ||
        backend.password ||
        backend.search ||
        backend.hash
      )
        return;
      const base = backend.href.replace(/\/+$/, "");
      let installation = this.options.storage.getItem(INSTALLATION_KEY);
      if (!installation) {
        installation = this.options.randomUUID();
        if (!isRandomId(installation))
          throw new Error("invalid installation code");
        this.options.storage.setItem(INSTALLATION_KEY, installation);
      }
      if (!isRandomId(installation))
        throw new Error("invalid installation code");
      const context = {
        ...input,
        backend: base,
        destination,
        metadata: { ...input.metadata },
      };
      const binding = [
        input.mode,
        base,
        input.account,
        destination.host,
        destination.token,
        input.metadata.environment,
      ];
      const scope = digest(installation, [
        "analytics-consent",
        ANALYTICS_POLICY_VERSION,
        ...binding,
      ]);
      // Purpose-specific, installation/account/destination scoped. Never sent to Sentry.
      const identity = `ph1_${digest(installation, ["posthog-usage", ...binding])}`;
      this.admission = { scope, identity, context };
      this.record = this.persistenceFailed
        ? null
        : parseRecord(
            this.options.storage.getItem(consentKey(scope)),
            scope,
            this.now(),
          );
      if (this.persistenceFailed) this.error = "storage";
    } catch {
      this.error = "storage";
      this.record = null;
      this.publish();
      return;
    }
    this.publish();
    if (this.record?.decision === "granted") await this.activate();
  }

  /** Browser storage events revoke an in-flight owner without polling. */
  async synchronizeStoredDecision(key: string | null): Promise<void> {
    const admission = this.admission;
    if (
      admission &&
      (key === null ||
        key === INSTALLATION_KEY ||
        key === consentKey(admission.scope))
    ) {
      await this.enter(admission.context);
    }
  }

  /** Grant must be durably saved first. Revocation closes transmission FIRST. */
  async choose(decision: "granted" | "denied"): Promise<boolean> {
    const admission = this.admission;
    this.epoch++;
    this.gate = false;
    this.retireAdapter();
    this.error = null;
    this.record = null;
    try {
      if (!admission || !admission.context.isCurrent()) {
        this.leave();
        return false;
      }
    } catch {
      this.leave();
      return false;
    }
    try {
      const grantId = this.options.randomUUID();
      if (!isRandomId(grantId)) throw new Error("invalid grant code");
      const record: ConsentRecord = {
        version: ANALYTICS_POLICY_VERSION,
        scope: admission.scope,
        decision,
        updatedAt: this.now(),
        grantId,
      };
      this.options.storage.setItem(
        consentKey(admission.scope),
        JSON.stringify(record),
      );
      this.options.storage.removeItem(analyticsQueueKey(admission.scope));
      this.record = record;
      this.persistenceFailed = false;
    } catch {
      // Try deleting a previously granted record if replacement failed. Still
      // report failure: a storage device that rejects both cannot promise a
      // durable revocation across process death. This runtime remains OFF.
      try {
        this.options.storage.removeItem(consentKey(admission.scope));
      } catch {
        /* UI error remains. */
      }
      this.persistenceFailed = true;
      this.error = "storage";
      this.publish();
      return false;
    }
    this.publish();
    if (decision === "granted") await this.activate();
    return this.error === null;
  }

  private async activate(): Promise<void> {
    const admission = this.admission;
    const record = this.record;
    const epoch = this.epoch;
    if (!admission || record?.decision !== "granted" || this.error) return;
    const stillCurrent = () =>
      this.epoch === epoch &&
      this.admission === admission &&
      this.record === record &&
      admission.context.isCurrent();
    const allowed = () => {
      if (
        !this.gate ||
        this.epoch !== epoch ||
        this.admission !== admission ||
        this.record !== record
      )
        return false;
      try {
        if (!admission.context.isCurrent()) return false;
        // Also closes a second browser tab on its very next capture/send. No
        // polling, and no cached authority when persisted consent was revoked.
        const saved = parseRecord(
          this.options.storage.getItem(consentKey(admission.scope)),
          admission.scope,
          this.now(),
        );
        return (
          saved?.decision === "granted" && saved.grantId === record.grantId
        );
      } catch {
        return false;
      }
    };
    try {
      const module = await (
        this.options.loadAdapter ?? (() => import("./posthogAdapter"))
      )();
      if (!stillCurrent()) return;
      const transport = this.options.loadTransport
        ? await this.options.loadTransport()
        : this.options.transport;
      if (!stillCurrent()) return;
      this.gate = true;
      this.adapter = module.createPostHogAdapter({
        destination: admission.context.destination,
        metadata: admission.context.metadata,
        scope: admission.scope,
        distinctId: admission.identity,
        grantedAt: record.updatedAt,
        grantId: record.grantId,
        allowed,
        storage: this.options.storage,
        now: this.now,
        transport,
      });
      if (!this.adapter) {
        this.gate = false;
        this.error = "sdk";
      }
    } catch {
      if (this.epoch !== epoch) return;
      this.gate = false;
      this.error = "sdk";
    }
    this.publish();
  }

  capture(milestone: AnalyticsMilestone): boolean {
    try {
      return this.gate && (this.adapter?.capture(milestone) ?? false);
    } catch {
      this.failAdapter();
      return false;
    }
  }

  async flush(): Promise<void> {
    try {
      if (this.gate) await this.adapter?.flush();
    } catch {
      this.failAdapter();
    }
  }

  private failAdapter(): void {
    this.gate = false;
    this.retireAdapter();
    this.error = "sdk";
    this.publish();
  }

  private retireAdapter(): void {
    try {
      const purged = this.adapter
        ? this.adapter.discard()
        : this.admission && this.record
          ? purgeOwnedAnalyticsQueue(
              this.options.storage,
              this.admission.scope,
              this.record.grantId,
            )
          : true;
      if (!purged) this.persistenceFailed = true;
    } catch {
      this.persistenceFailed = true;
    }
    this.adapter = null;
  }
}
