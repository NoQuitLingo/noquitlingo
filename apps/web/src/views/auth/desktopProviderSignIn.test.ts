import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthRuntimeChangedError, RequestTimeoutError } from "@noquitlingo/api";
import { setDesktopLocalAuthRuntime } from "../../utils/desktopLocalAuthRuntime";
import { signInWithDesktopProvider } from "./desktopProviderSignIn";

vi.mock("./browserProviderSignIn", () => ({
  createProviderAttemptProof: async () => ({
    verifier: "a".repeat(64),
    challenge: "b".repeat(64),
  }),
}));

const origin = "https://native.test";
const attempt = "s".repeat(43);
const authorizationUrl = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams(
  {
    redirect_uri: `${origin}/api/auth/social/google/callback`,
  },
)}`;
const request = vi.fn<typeof fetch>();
const openExternal = vi.fn(async () => true);

function signIn(signal = new AbortController().signal) {
  return signInWithDesktopProvider({
    provider: "google",
    origin,
    expectedUserId: 42,
    signal,
    isCurrent: () => true,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { noQuitLingoDesktop: { openExternal } });
  vi.stubGlobal("fetch", request);
  request.mockResolvedValueOnce(
    Response.json({ attempt_id: attempt, authorization_url: authorizationUrl }),
  );
});

afterEach(() => {
  setDesktopLocalAuthRuntime(undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("polls through null without needing an accepted browser prompt", async () => {
  const token = `fixture.${btoa('{"sub":"42"}')}.fixture`;
  request.mockResolvedValueOnce(Response.json(null)).mockResolvedValueOnce(
    Response.json({
      user_id: 42,
      email: "reader@native.test",
      access_token: token,
      refresh_token: token,
      expires_in: 300,
    }),
  );
  const pending = signIn();
  await vi.advanceTimersByTimeAsync(1999);
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(authorizationUrl);
  expect(request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(request).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  await expect(pending).resolves.toMatchObject({ user_id: 42, origin });

  const finish = [
    "POST",
    `${origin}/api/auth/social/desktop/finish`,
    { attempt_id: attempt, verifier: "a".repeat(64), expected_user_id: 42 },
  ];
  expect(
    request.mock.calls.map(([url, init]) => [
      init?.method,
      url,
      JSON.parse(String(init?.body)),
    ]),
  ).toEqual([
    [
      "POST",
      `${origin}/api/auth/social/start`,
      { channel: "desktop", provider: "google", challenge: "b".repeat(64) },
    ],
    finish,
    finish,
  ]);
});

it("never overlaps finish requests and aborts an outstanding poll on cancellation", async () => {
  const controller = new AbortController();
  request.mockReturnValueOnce(new Promise<Response>(() => {}));
  const pending = signIn(controller.signal);
  await vi.advanceTimersByTimeAsync(8000);
  expect(request).toHaveBeenCalledTimes(2);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
});

it("times out after ten minutes without approval and stops polling", async () => {
  request.mockImplementation(async () => Response.json(null));
  const timeout = expect(signIn()).rejects.toBeInstanceOf(RequestTimeoutError);
  await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
  await timeout;
  const calls = request.mock.calls.length;
  await vi.advanceTimersByTimeAsync(4000);
  expect(request).toHaveBeenCalledTimes(calls);
});

it("cannot finish after the owner changes to Local-Only", async () => {
  const retired = expect(signIn()).rejects.toBeInstanceOf(
    AuthRuntimeChangedError,
  );
  await vi.advanceTimersByTimeAsync(0);
  setDesktopLocalAuthRuntime({
    profileId: "local",
    backendBaseUrl: "http://127.0.0.1",
  });
  await vi.advanceTimersByTimeAsync(2000);
  await retired;
  expect(request).toHaveBeenCalledTimes(1);
});

it("does not open a start response from a different provider origin", async () => {
  request.mockReset().mockResolvedValueOnce(
    Response.json({
      attempt_id: attempt,
      authorization_url: "https://web.test/o/oauth2/v2/auth?state=fixture",
    }),
  );
  await expect(signIn()).rejects.toMatchObject({ status: 502 });
  expect(openExternal).not.toHaveBeenCalled();
});
