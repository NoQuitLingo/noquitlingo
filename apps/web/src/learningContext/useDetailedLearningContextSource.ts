import { useMemo } from "react";
import type {
  LearningContextAttention,
  LearningContextResourceRef,
  LearningContextRole,
  LearningContextSurface,
} from "@lumoralingo/shared";

import { useLearningContextSource } from "../utils/learningContext";
import { getLearningContextPlatform } from "./platform";

export interface DetailedLearningContextInput {
  ownerId: string;
  domain: string;
  kind: string;
  title: string;
  data: Record<string, unknown>;
  resource?: LearningContextResourceRef;
  priority?: number;
  role?: LearningContextRole;
  attention?: LearningContextAttention;
}

export function buildDetailedLearningContextSurface(
  input: DetailedLearningContextInput,
  updatedAt = new Date().toISOString(),
): LearningContextSurface {
  return {
    id: input.ownerId,
    platform: getLearningContextPlatform(),
    kind: input.kind,
    title: input.title,
    priority: input.priority ?? 40,
    updatedAt,
    resource: input.resource,
    focus: {
      type: input.kind,
      data: input.data,
    },
  };
}

export function useDetailedLearningContextSource(
  input: DetailedLearningContextInput | null,
): void {
  const signature = input
    ? JSON.stringify({
        ownerId: input.ownerId,
        domain: input.domain,
        kind: input.kind,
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
      surface: buildDetailedLearningContextSurface(input),
      domain: input.domain,
      role: input.role ?? "primary",
      attention: input.attention ?? "visible",
      signature,
    };
    // The serialized signature is the bounded semantic dependency. Equivalent
    // plain data should not refresh Context timestamps on unrelated renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  useLearningContextSource(
    input?.ownerId ?? "web:detailed-context",
    registration,
  );
}
