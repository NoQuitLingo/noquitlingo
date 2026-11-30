import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthService, type RegistrationStatus } from "./auth";
import {
  isRegistrationChallengeDocument,
  isRegistrationChallengeMessageSource,
  parseRegistrationChallengeMessage,
  registrationChallengeUrl,
  REGISTRATION_CHALLENGE_MESSAGE,
} from "./registrationChallenge";

const storage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};
const settings: RegistrationStatus = {
  registration_allowed: false,
  invite_signup_available: true,
  retry_after_seconds: 0,
  email_verification_required: true,
  message: "Registration requires an invitation",
  turnstile_required: true,
  turnstile_site_key: "public-key",
  challenge_page_url: "https://app.example/auth/bot-check",
};
afterEach(() => vi.unstubAllGlobals());

describe("registration transport", () => {
  it("bootstraps security retry state without bearer or cookie authority", async () => {
    const fetcher = vi
      .fn()
      .mockImplementation(async () =>
        Response.json({ retry_after_seconds: 60 }),
      );
    vi.stubGlobal("fetch", fetcher);
    const service = new AuthService(storage);
    service.setBaseUrl("https://api.example");
    service.setSessionScope("pending-native-signup");
    service.setRetainedLocalAccessEnabled(true);
    await service.getSecurityRetry();
    await service.reportSecurityFailure();
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [, init] of fetcher.mock.calls) {
      expect(init.credentials).toBe("omit");
      expect(new Headers(init.headers).has("Authorization")).toBe(false);
    }
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({
      reason: "widget_failure",
    });
  });
  it("checks requirements, reports bot-check failures and registers on the chosen server", async () => {
    const target = "https://selected.example";
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json(settings))
      .mockResolvedValueOnce(Response.json({ retry_after_seconds: 60 }))
      .mockResolvedValueOnce(Response.json({ id: 1 }, { status: 201 }));
    vi.stubGlobal("fetch", fetcher);
    const service = new AuthService(storage);
    service.setBaseUrl("https://saved-account.example");
    service.setRequestHeadersProvider(() => ({
      Authorization: "Bearer fixture",
    }));

    await expect(
      service.checkRegistrationStatus({ origin: target }),
    ).resolves.toEqual(settings);
    await service.reportSecurityFailure(undefined, target);
    await service.register(
      {
        email: "reader@example.com",
        password: "password123",
        terms_version: "1.0",
        username: null,
        turnstile_token: "one-time-proof",
      },
      target,
    );

    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      `${target}/api/auth/registration-status`,
      `${target}/api/auth/security-retry`,
      `${target}/api/auth/register`,
    ]);
    for (const [, init] of fetcher.mock.calls) {
      expect(init.credentials).toBe("omit");
      expect(new Headers(init.headers).has("Authorization")).toBe(false);
    }
    expect(service.getBaseUrl()).toBe("https://saved-account.example");
  });

  it("forwards the Terms shown at signup and the one-time proof", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(Response.json({ id: 1 }, { status: 201 }));
    vi.stubGlobal("fetch", fetch);
    const service = new AuthService(storage);
    service.setBaseUrl("https://api.example");
    await service.register({
      email: "reader@example.com",
      password: "password123",
      username: null,
      turnstile_token: "one-time-proof",
      terms_version: "1.0",
      invitation_code: "fixture-invitation",
    });
    expect(fetch).toHaveBeenCalledWith(
      "https://api.example/api/auth/register",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          email: "reader@example.com",
          password: "password123",
          username: null,
          turnstile_token: "one-time-proof",
          terms_version: "1.0",
          invitation_code: "fixture-invitation",
        }),
      }),
    );
  });
  it.each([
    () => Promise.reject(new Error("offline")),
    () => Promise.resolve(new Response(null, { status: 503 })),
    () => Promise.resolve(Response.json({})),
  ])(
    "does not turn status failures into permission to register",
    async (fetch) => {
      vi.stubGlobal("fetch", vi.fn(fetch));
      await expect(
        new AuthService(storage).checkRegistrationStatus(),
      ).rejects.toThrow();
    },
  );
  it("rejects a status response from a retired backend", async () => {
    let resolve!: (value: Response) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((done) => {
      markStarted = done;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        markStarted();
        return new Promise<Response>((done) => {
          resolve = done;
        });
      }),
    );
    const service = new AuthService(storage);
    const pending = service.checkRegistrationStatus();
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    await started;
    service.setBaseUrl("https://other.example");
    resolve(Response.json(settings));
    await rejected;
  });
  it("keeps an explicit legacy self-host response usable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ registration_allowed: true })),
    );
    await expect(
      new AuthService(storage).checkRegistrationStatus(),
    ).resolves.toMatchObject({ turnstile_required: false });
  });
});

describe("registration challenge bridge", () => {
  it("builds an HTTPS URL containing public configuration only", () => {
    const url = registrationChallengeUrl(settings, "attempt-1")!;
    const params = new URLSearchParams(new URL(url).hash.slice(1));
    expect([...params.keys()].sort()).toEqual(["request_id", "sitekey"]);
    expect(params.get("request_id")).toBe("attempt-1");
    expect(
      registrationChallengeUrl(
        { ...settings, challenge_page_url: "http://app.example/check" },
        "x",
      ),
    ).toBeNull();
    expect(
      registrationChallengeUrl(
        {
          ...settings,
          challenge_page_url: "https://user:password@app.example/check",
        },
        "x",
      ),
    ).toBeNull();
    expect(
      isRegistrationChallengeDocument(
        "https://other.example/auth/bot-check",
        url,
      ),
    ).toBe(false);
    expect(
      isRegistrationChallengeDocument("https://app.example/other", url),
    ).toBe(false);
    expect(
      isRegistrationChallengeMessageSource("https://app.example", url),
    ).toBe(true);
    expect(isRegistrationChallengeDocument("https://app.example", url)).toBe(
      false,
    );
    expect(
      isRegistrationChallengeMessageSource("https://app.example/other", url),
    ).toBe(false);
    expect(
      isRegistrationChallengeMessageSource("https://other.example", url),
    ).toBe(false);
  });
  it("accepts only bounded, current-instance bridge messages", () => {
    const data = {
      type: REGISTRATION_CHALLENGE_MESSAGE,
      requestId: "attempt-1",
      status: "token",
      token: "proof",
    };
    expect(
      parseRegistrationChallengeMessage(JSON.stringify(data), "attempt-1"),
    ).toEqual({ status: "token", token: "proof" });
    expect(parseRegistrationChallengeMessage(data, "attempt-2")).toBeNull();
    expect(
      parseRegistrationChallengeMessage(
        { ...data, token: "x".repeat(2049) },
        "attempt-1",
      ),
    ).toBeNull();
    expect(
      parseRegistrationChallengeMessage("not-json", "attempt-1"),
    ).toBeNull();
    expect(
      parseRegistrationChallengeMessage(
        { ...data, status: "expired" },
        "attempt-1",
      ),
    ).toEqual({ status: "expired" });
  });
});
