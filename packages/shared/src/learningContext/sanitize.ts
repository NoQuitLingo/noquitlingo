import {
  DEFAULT_LEARNING_CONTEXT_LIMITS,
  UNSAFE_LEARNING_CONTEXT_KEY_PATTERN,
} from "./limits";
import type { LearningContextLimits } from "./types";

export interface LearningContextSanitizeResult<T = unknown> {
  value: T;
  droppedFieldCount: number;
}

interface SanitizeOptions {
  limits?: Partial<LearningContextLimits>;
  maxDepth?: number;
}

interface SanitizeState {
  droppedFieldCount: number;
  seen: WeakSet<object>;
  limits: LearningContextLimits;
  maxDepth: number;
}

const DEFAULT_MAX_DEPTH = 8;

function truncateString(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 1))}…`;
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeInternal(value: unknown, state: SanitizeState, depth: number): unknown {
  if (value == null) return value;

  if (typeof value === "string") {
    return truncateString(value, state.limits.textFieldChars);
  }
  const valueType = typeof value;
  if (valueType === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (valueType === "boolean") {
    return value;
  }
  if (valueType === "bigint") {
    return value.toString();
  }
  if (
    valueType === "undefined" ||
    valueType === "function" ||
    valueType === "symbol"
  ) {
    state.droppedFieldCount += 1;
    return undefined;
  }

  if (depth >= state.maxDepth) {
    state.droppedFieldCount += 1;
    return undefined;
  }

  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }

  if (Array.isArray(value)) {
    return value
      .slice(0, state.limits.genericArrayItems)
      .map((item) => sanitizeInternal(item, state, depth + 1))
      .filter((item) => item !== undefined);
  }

  if (value instanceof Set) {
    return sanitizeInternal(Array.from(value), state, depth + 1);
  }

  if (value instanceof Map) {
    return sanitizeInternal(Object.fromEntries(value), state, depth + 1);
  }

  if (typeof value === "object") {
    if (state.seen.has(value)) {
      state.droppedFieldCount += 1;
      return undefined;
    }

    state.seen.add(value);
    const source = isPlainObject(value)
      ? value
      : Object.fromEntries(Object.entries(value as Record<string, unknown>));
    const output: Record<string, unknown> = {};

    for (const [key, entryValue] of Object.entries(source)) {
      if (UNSAFE_LEARNING_CONTEXT_KEY_PATTERN.test(key)) {
        state.droppedFieldCount += 1;
        continue;
      }

      const sanitized = sanitizeInternal(entryValue, state, depth + 1);
      if (sanitized !== undefined) {
        output[key] = sanitized;
      }
    }

    state.seen.delete(value);
    return output;
  }

  state.droppedFieldCount += 1;
  return undefined;
}

export function sanitizeLearningContextValue<T = unknown>(
  value: unknown,
  options: SanitizeOptions = {},
): T {
  return sanitizeLearningContextValueWithStats<T>(value, options).value;
}

export function sanitizeLearningContextValueWithStats<T = unknown>(
  value: unknown,
  options: SanitizeOptions = {},
): LearningContextSanitizeResult<T> {
  const state: SanitizeState = {
    droppedFieldCount: 0,
    seen: new WeakSet<object>(),
    limits: {
      ...DEFAULT_LEARNING_CONTEXT_LIMITS,
      ...options.limits,
    },
    maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
  };

  const sanitized = sanitizeInternal(value, state, 0);
  return {
    value: (sanitized === undefined ? null : sanitized) as T,
    droppedFieldCount: state.droppedFieldCount,
  };
}
