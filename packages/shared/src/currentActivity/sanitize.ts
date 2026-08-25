import {
  DEFAULT_CURRENT_ACTIVITY_LIMITS,
  UNSAFE_CURRENT_ACTIVITY_KEY_PATTERN,
} from "./limits";
import type { CurrentActivityLimits } from "./types";

export interface CurrentActivitySanitizeResult<T = unknown> {
  value: T;
  droppedFieldCount: number;
}

interface SanitizeOptions {
  limits?: Partial<CurrentActivityLimits>;
  maxDepth?: number;
}

interface SanitizeState {
  droppedFieldCount: number;
  seen: WeakSet<object>;
  limits: CurrentActivityLimits;
  maxDepth: number;
}

const DEFAULT_MAX_DEPTH = 8;

function truncateString(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 1))}…`;
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function sanitizeInternal(
  value: unknown,
  state: SanitizeState,
  depth: number,
): unknown {
  if (value == null) return value;

  if (typeof value === "string") {
    return truncateString(value, state.limits.textFieldChars);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (
    typeof value === "undefined" ||
    typeof value === "function" ||
    typeof value === "symbol"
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
      if (UNSAFE_CURRENT_ACTIVITY_KEY_PATTERN.test(key)) {
        state.droppedFieldCount += 1;
        continue;
      }
      const sanitized = sanitizeInternal(entryValue, state, depth + 1);
      if (sanitized !== undefined) output[key] = sanitized;
    }
    state.seen.delete(value);
    return output;
  }

  state.droppedFieldCount += 1;
  return undefined;
}

export function sanitizeCurrentActivityValue<T = unknown>(
  value: unknown,
  options: SanitizeOptions = {},
): T {
  return sanitizeCurrentActivityValueWithStats<T>(value, options).value;
}

export function sanitizeCurrentActivityValueWithStats<T = unknown>(
  value: unknown,
  options: SanitizeOptions = {},
): CurrentActivitySanitizeResult<T> {
  const state: SanitizeState = {
    droppedFieldCount: 0,
    seen: new WeakSet<object>(),
    limits: { ...DEFAULT_CURRENT_ACTIVITY_LIMITS, ...options.limits },
    maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
  };
  const sanitized = sanitizeInternal(value, state, 0);
  return {
    value: (sanitized === undefined ? null : sanitized) as T,
    droppedFieldCount: state.droppedFieldCount,
  };
}
