import { recordActivityFact } from "../store";
import type {
  ActivityFactV1,
  ActivitySemanticTypeV1,
  ActivityResourceRef,
} from "../types";
import type { ActivityFactDefinition } from "./definition";

let fallbackFactCounter = 0;

export interface CreateDomainActivityFactInput {
  definition: ActivityFactDefinition;
  domain: string;
  sourceId: string;
  resource?: ActivityResourceRef;
  payload?: Record<string, unknown>;
  sessionId?: string;
  sequence?: number;
  occurredAt?: string;
  id?: string;
}

function createFactId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  fallbackFactCounter += 1;
  return `activity-fact-${Date.now()}-${fallbackFactCounter}`;
}

function nonEmpty(value: unknown, label: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw new TypeError(`${label} must be non-empty.`);
  return normalized;
}

function timestamp(value: string | undefined): string {
  const result = value ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(result))) {
    throw new TypeError("occurredAt must be a valid timestamp.");
  }
  return result;
}

export function createDomainActivityFact(
  input: CreateDomainActivityFactInput,
): ActivityFactV1 {
  const resource = input.resource?.type
    ? {
        ...input.resource,
        type: nonEmpty(input.resource.type, "resource.type"),
        id: input.resource.id?.trim() || undefined,
      }
    : undefined;
  if (
    input.sequence !== undefined &&
    (!Number.isSafeInteger(input.sequence) || input.sequence < 1)
  ) {
    throw new TypeError("sequence must be a positive safe integer.");
  }
  const sessionId = input.sessionId?.trim() || undefined;
  const deterministicId =
    sessionId && input.sequence !== undefined
      ? `${nonEmpty(input.domain, "domain")}:${sessionId}:${input.sequence}:${input.definition.type}`
      : undefined;
  return {
    id: input.id
      ? nonEmpty(input.id, "id")
      : (deterministicId ?? createFactId()),
    type: input.definition.type as ActivitySemanticTypeV1,
    domain: nonEmpty(input.domain, "domain"),
    occurredAt: timestamp(input.occurredAt),
    sourceId: nonEmpty(input.sourceId, "sourceId"),
    sessionId,
    sequence: input.sequence,
    resource,
    projection: input.definition.projection,
    payload: input.payload,
  };
}

/** Domain-owned publication boundary. Do not import this from UI modules. */
export function publishDomainActivityFact(
  input: CreateDomainActivityFactInput,
): ActivityFactV1 {
  const fact = createDomainActivityFact(input);
  recordActivityFact(fact);
  return fact;
}
