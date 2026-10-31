import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthService } from "./auth";
import {
  createUsageIdempotencyKey,
  safeUsageParams,
  usageFailureFromPayload,
} from "./usageErrors";

const storage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("hosted usage client protocol", () => {
  it("retains one action key across a 401 renewal, then creates a new key for a new action", async () => {
    const service = new AuthService(storage);
    vi.spyOn(service, "getAccessToken").mockResolvedValue("synthetic-bearer");
    vi.spyOn(service, "isTokenExpired").mockResolvedValue(false);
    const refresh = vi
      .spyOn(service, "refreshAccessToken")
      .mockResolvedValue("renewed");
    const keys: string[] = [];
    const fetch = vi.fn(async (_url: unknown, options?: RequestInit) => {
      keys.push(new Headers(options?.headers).get("Idempotency-Key")!);
      return new Response(null, { status: keys.length === 1 ? 401 : 200 });
    });
    await service.authFetch("/api/ai/action", { method: "POST" }, fetch);
    await service.authFetch("/api/ai/action", { method: "POST" }, fetch);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it.each([403, 429, 503])(
    "does not renew or retry a usage rejection (%s), and preserves a caller key",
    async (status) => {
      const service = new AuthService(storage);
      vi.spyOn(service, "getAccessToken").mockResolvedValue("synthetic-bearer");
      vi.spyOn(service, "isTokenExpired").mockResolvedValue(false);
      const refresh = vi.spyOn(service, "refreshAccessToken");
      const fetch = vi.fn(
        async (_url: unknown, _options?: RequestInit) =>
          new Response(null, { status }),
      );
      const key = createUsageIdempotencyKey();
      const response = await service.authFetch(
        "/api/ai/action",
        { method: "POST", headers: { "Idempotency-Key": key } },
        fetch,
      );
      expect(response.status).toBe(status);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(
        new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Idempotency-Key"),
      ).toBe(key);
      expect(refresh).not.toHaveBeenCalled();
    },
  );

  it("recognizes the HTTP and stream envelopes and retains only safe usage parameters", () => {
    const params = {
      feature: "ocr",
      reset_at: "2026-11-01T00:00:00Z",
      limit_type: "monthly",
      endpoint: "https://private.test",
      credential: "secret",
      available_actions: ["purchase"],
    };
    const expected = {
      feature: "ocr",
      reset_at: params.reset_at,
      limit_type: "monthly",
      available_actions: ["wait"],
    };
    expect(safeUsageParams(params)).toEqual(expected);
    expect(
      usageFailureFromPayload({
        error: "usage.quota_exhausted",
        params,
        retryable: true,
      }),
    ).toEqual({
      code: "usage.quota_exhausted",
      params: expected,
      retryable: false,
    });
    expect(
      usageFailureFromPayload({
        type: "error",
        code: "usage.quota_exhausted",
        params,
      }),
    ).toEqual({
      code: "usage.quota_exhausted",
      params: expected,
      retryable: false,
    });
    expect(
      usageFailureFromPayload({ code: "private-provider-error" }),
    ).toBeNull();
    expect(
      safeUsageParams({
        reset_at: "invalid",
        retry_after_seconds: Infinity,
        feature: "private",
      }),
    ).toEqual({ available_actions: ["wait"] });
  });
});
