import { getResolvedMobileUiLocale } from "../i18n/mobileI18n";
import {
  getCachedAuthenticatedSseHeader,
  resolveAuthenticatedSseHeader,
} from "./sseAuthCache";

import { createUsageIdempotencyKey } from "@noquitlingo/api";

type SseHeaders = Record<string, string>;

export async function buildAuthenticatedSseOptions<
  T extends { headers?: SseHeaders },
>(options: T): Promise<T> {
  const headers: SseHeaders = {
    ...(options.headers || {}),
  };

  if (!headers["Accept-Language"]) {
    headers["Accept-Language"] = getResolvedMobileUiLocale();
  }

  if (!headers["Idempotency-Key"])
    headers["Idempotency-Key"] = createUsageIdempotencyKey();

  if (!headers.Authorization) {
    const authorizationHeader = await resolveAuthenticatedSseHeader();
    if (authorizationHeader) {
      headers.Authorization = authorizationHeader;
    }
  }

  return {
    ...options,
    headers,
  };
}

export function buildCachedAuthenticatedSseOptions<
  T extends { headers?: SseHeaders },
>(options: T): T | null {
  const headers: SseHeaders = {
    ...(options.headers || {}),
  };

  if (!headers["Accept-Language"]) {
    headers["Accept-Language"] = getResolvedMobileUiLocale();
  }

  if (!headers["Idempotency-Key"])
    headers["Idempotency-Key"] = createUsageIdempotencyKey();

  if (!headers.Authorization) {
    const authorizationHeader = getCachedAuthenticatedSseHeader();
    if (!authorizationHeader) {
      return null;
    }
    headers.Authorization = authorizationHeader;
  }

  return {
    ...options,
    headers,
  };
}
