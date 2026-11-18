import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthService } from "./auth";

const storage = {
  getItem: (key: string) =>
    key === "access_token"
      ? "synthetic-access"
      : key === "token_expiry"
        ? String(Date.now() + 900_000)
        : null,
  setItem: () => {},
  removeItem: () => {},
};
afterEach(() => vi.unstubAllGlobals());

describe("authenticated email verification transport", () => {
  it("uses the selected backend/bearer and never accepts a target account from the UI", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          available: true,
          is_verified: false,
          retry_after_seconds: 0,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          is_verified: false,
          expires_in: 600,
          retry_after_seconds: 60,
        }),
      )
      .mockResolvedValueOnce(Response.json({ is_verified: true }));
    vi.stubGlobal("fetch", fetcher);
    const service = new AuthService(storage);
    service.setBaseUrl("https://selected.example");
    await service.getEmailVerificationStatus();
    await service.sendEmailVerification(undefined, "fresh-send-proof");
    await service.confirmEmailVerification("012345");
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "https://selected.example/api/auth/email-verification/status",
      "https://selected.example/api/auth/email-verification/send",
      "https://selected.example/api/auth/email-verification/confirm",
    ]);
    for (const [, init] of fetcher.mock.calls) {
      expect(new Headers(init.headers).get("Authorization")).toBe(
        "Bearer synthetic-access",
      );
    }
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({
      turnstile_token: "fresh-send-proof",
    });
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({
      code: "012345",
    });
  });

  it("honors owner cancellation before dispatch", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const controller = new AbortController();
    controller.abort();
    await expect(
      new AuthService(storage).sendEmailVerification(controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
