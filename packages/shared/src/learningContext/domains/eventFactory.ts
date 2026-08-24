import type {
  ContextEventTypeV1,
  ContextEventV1,
  LearningContextResourceRef,
} from "../types";

let fallbackEventCounter = 0;

export interface CreateDomainContextEventInput {
  type: ContextEventTypeV1;
  domain: string;
  sourceId: string;
  surfaceId?: string;
  resource: LearningContextResourceRef;
  payload?: Record<string, unknown>;
  observedAt?: string;
  id?: string;
}

function createEventId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  fallbackEventCounter += 1;
  return `context-event-${Date.now()}-${fallbackEventCounter}`;
}

function requireNonEmpty(value: unknown, label: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new TypeError(`${label} must be a non-empty string.`);
  }
  return normalized;
}

function normalizeObservedAt(value: string | undefined): string {
  const observedAt = value ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(observedAt))) {
    throw new TypeError("observedAt must be a valid timestamp.");
  }
  return observedAt;
}

export function createDomainContextEvent(
  input: CreateDomainContextEventInput,
): ContextEventV1 {
  const sourceId = requireNonEmpty(input.sourceId, "sourceId");
  const resourceType = requireNonEmpty(input.resource?.type, "resource.type");
  const resourceId = requireNonEmpty(input.resource?.id, "resource.id");

  return {
    id: input.id ? requireNonEmpty(input.id, "id") : createEventId(),
    type: input.type,
    domain: requireNonEmpty(input.domain, "domain"),
    observedAt: normalizeObservedAt(input.observedAt),
    sourceId,
    surfaceId: input.surfaceId?.trim() || sourceId,
    resource: {
      ...input.resource,
      type: resourceType,
      id: resourceId,
    },
    payload: input.payload,
  };
}
