import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lumoralingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/api")>()),
  authService: {
    getAccessToken: vi.fn(),
  },
}));

import { authService } from "@lumoralingo/api";
import { buildAuthenticatedSseOptions } from "./authenticatedSse";
import { invalidateAuthenticatedSseHeader } from "./sseAuthCache";

describe("buildAuthenticatedSseOptions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateAuthenticatedSseHeader();
  });

  it("adds a bearer token to SSE headers when an access token exists", async () => {
    vi.mocked(authService.getAccessToken).mockResolvedValue("secret-token");

    const result = await buildAuthenticatedSseOptions({
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: '{"hello":"world"}',
    });

    expect(result.headers).toEqual({
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "Accept-Language": "en-US",
      Authorization: "Bearer secret-token",
      "Idempotency-Key": expect.any(String),
    });
  });

  it("preserves existing headers when no access token exists", async () => {
    vi.mocked(authService.getAccessToken).mockResolvedValue(null);

    const result = await buildAuthenticatedSseOptions({
      method: "POST",
      headers: {
        Accept: "text/event-stream",
      },
    });

    expect(result.headers).toEqual({
      Accept: "text/event-stream",
      "Accept-Language": "en-US",
      "Idempotency-Key": expect.any(String),
    });
  });

  it("does not overwrite an existing authorization header", async () => {
    vi.mocked(authService.getAccessToken).mockResolvedValue("secret-token");

    const result = await buildAuthenticatedSseOptions({
      headers: {
        Accept: "text/event-stream",
        Authorization: "Bearer already-set",
        "Idempotency-Key": "intentional-action",
      },
    });

    expect(result.headers).toEqual({
      Accept: "text/event-stream",
      "Accept-Language": "en-US",
      Authorization: "Bearer already-set",
      "Idempotency-Key": "intentional-action",
    });
  });
});
