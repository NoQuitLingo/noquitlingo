import { useMemo } from "react";
import type {
  ActivityAttention,
  ActivityContributionV1,
  ActivityResourceRef,
  ActivityRole,
} from "@lumoralingo/shared/current-activity";

import { useActivitySource } from "../utils/currentActivity";
import { getActivityPlatform } from "./platform";

export interface DetailedActivityInput {
  ownerId: string;
  domain: string;
  activity: string;
  title: string;
  data: Record<string, unknown>;
  resource?: ActivityResourceRef;
  priority?: number;
  role?: ActivityRole;
  attention?: ActivityAttention;
}

export function buildDetailedActivityContribution(
  input: DetailedActivityInput,
  updatedAt = new Date().toISOString(),
): ActivityContributionV1 {
  return {
    id: input.ownerId,
    platform: getActivityPlatform(),
    domain: input.domain,
    activity: input.activity,
    title: input.title,
    priority: input.priority ?? 40,
    updatedAt,
    resource: input.resource,
    state: {
      type: "generic",
      kind: input.activity,
      data: input.data,
    },
  };
}

export function useDetailedActivitySource(
  input: DetailedActivityInput | null,
): void {
  const signature = input
    ? JSON.stringify({
        ownerId: input.ownerId,
        domain: input.domain,
        activity: input.activity,
        title: input.title,
        data: input.data,
        resource: input.resource,
        priority: input.priority,
        role: input.role,
        attention: input.attention,
      })
    : "";
  const registration = useMemo(() => {
    if (!input) return null;
    return {
      contribution: buildDetailedActivityContribution(input),
      role: input.role ?? "primary",
      attention: input.attention ?? "visible",
      signature,
    };
    // Equivalent bounded data must not refresh timestamps on unrelated renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  useActivitySource(input?.ownerId ?? "web:detailed-activity", registration);
}
