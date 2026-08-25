import type { ActivityFactProjection, ActivitySemanticTypeV1 } from "../types";

export type ActivityAnalyticsDisposition =
  | "emit"
  | "none"
  | "evidence_owned"
  | "specialized_pipeline";

export type ActivityPrivacyClass =
  | "content_free"
  | "local_content"
  | "identifier_only";

export interface ActivityFactDefinition {
  type: ActivitySemanticTypeV1;
  projection: ActivityFactProjection;
  analytics: ActivityAnalyticsDisposition;
  privacy: ActivityPrivacyClass;
  test: string;
}

export interface ActivityDomainDefinition<
  TDomain extends string,
  TFacts extends Record<string, ActivityFactDefinition>,
> {
  domain: TDomain;
  facts: TFacts;
}

export function defineActivityDomain<
  const TDomain extends string,
  const TFacts extends Record<string, ActivityFactDefinition>,
>(definition: ActivityDomainDefinition<TDomain, TFacts>) {
  return definition;
}
