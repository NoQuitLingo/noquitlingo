import type {
  ActivityFactProjection,
  ActivityPlatform,
  ActivitySemanticTypeV1,
} from "../types";

export type ActivityAnalyticsDisposition =
  | "emit"
  | "none"
  | "evidence_owned"
  | "specialized_pipeline";

export type ActivityPrivacyClass =
  | "content_free"
  | "local_content"
  | "identifier_only";

export type ActivityCapabilityProjection =
  | "ongoing"
  | "recent_action"
  | "ongoing_and_recent"
  | "pattern_input"
  | "diagnostic"
  | "none";

export type ActivityCapabilityCoverage = "journey" | "contract" | "none";

export interface ActivityFactDefinition {
  type: ActivitySemanticTypeV1;
  projection: ActivityFactProjection;
  analytics: ActivityAnalyticsDisposition;
  privacy: ActivityPrivacyClass;
  test: string;
}

export interface ActivityCapabilityDefinition<TFactKey extends string> {
  projection: ActivityCapabilityProjection;
  authority: string;
  platforms: readonly ActivityPlatform[];
  factKeys: readonly TFactKey[];
  coverage: ActivityCapabilityCoverage;
  test: string;
  reason?: string;
}

export interface ActivityDomainDefinition<
  TDomain extends string,
  TFacts extends Record<string, ActivityFactDefinition>,
  TCapabilities extends Record<
    string,
    ActivityCapabilityDefinition<keyof TFacts & string>
  >,
> {
  domain: TDomain;
  facts: TFacts;
  capabilities: TCapabilities;
}

export function defineActivityDomain<
  const TDomain extends string,
  const TFacts extends Record<string, ActivityFactDefinition>,
  const TCapabilities extends Record<
    string,
    ActivityCapabilityDefinition<keyof TFacts & string>
  >,
>(definition: ActivityDomainDefinition<TDomain, TFacts, TCapabilities>) {
  return definition;
}
