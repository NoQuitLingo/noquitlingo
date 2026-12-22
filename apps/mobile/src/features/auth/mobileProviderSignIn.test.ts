import { authService } from "@lumoralingo/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redirectSystemPath } from "../../../app/+native-intent";
import {
  readMobileProviderReceipt,
  signInWithMobileProvider,
} from "./mobileProviderSignIn";

const native = vi.hoisted(() => ({
  platform: { OS: "android" },
  openBrowser: vi.fn(),
  appleSignIn: vi.fn(),
}));
vi.mock("react-native", () => ({ Platform: native.platform }));
vi.mock("expo", () => ({
  requireOptionalNativeModule: (name: string) =>
    name === "ExpoWebBrowser" ? {} : null,
}));
vi.mock("expo-constants", () => ({
  default: {
    executionEnvironment: "standalone",
    expoConfig: { scheme: "noquitlingo" },
  },
  ExecutionEnvironment: { StoreClient: "storeClient" },
}));
vi.mock("expo-crypto", () => ({
  getRandomBytesAsync: async (size: number) => new Uint8Array(size).fill(10),
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async () => "b".repeat(64),
}));
vi.mock("expo-web-browser", () => ({
  openAuthSessionAsync: native.openBrowser,
}));
vi.mock("expo-apple-authentication", () => ({
  isAvailableAsync: async () => true,
  AppleAuthenticationScope: { EMAIL: 1 },
  signInAsync: native.appleSignIn,
}));

const callback = "noquitlingo://auth/provider-return";
const receipt = "a".repeat(43);
const handoff = `${callback}?receipt=${receipt}`;

it("accepts a provider receipt with or without the empty fragment returned by iOS", () => {
  expect(readMobileProviderReceipt(handoff, callback)).toBe(receipt);
  expect(readMobileProviderReceipt(`${handoff}#`, callback)).toBe(receipt);
});

it.each([
  `${handoff}#unexpected`,
  `${handoff}&receipt=${receipt}#`,
  `${handoff.slice(0, -1)}#`,
  `noquitlingo://auth/other?receipt=${receipt}#`,
  `noquitlingo-linkeddev://auth/provider-return?receipt=${receipt}`,
])("rejects an invalid provider handoff (case %#)", (url) => {
  expect(readMobileProviderReceipt(url, callback)).toBeNull();
});

it("keeps provider links out of warm routes and strips receipts on cold launch", () => {
  for (const path of [
    handoff,
    `${callback}#invalid`,
    `noquitlingo-linkeddev:///auth/provider-return?receipt=${receipt}`,
    `noquitlingo-linkedoffline://auth/provider-return?receipt=${receipt}`,
    "noquitlingo://auth/complete",
  ]) {
    expect(redirectSystemPath({ path, initial: false })).toBeNull();
    expect(redirectSystemPath({ path, initial: true })).toBe("/auth/login");
  }
});

describe("native provider session", () => {
  const origin = "https://native.test";
  const authorize = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams(
    {
      redirect_uri: `${origin}/api/auth/social/google/callback`,
    },
  )}`;
  const attempt = "s".repeat(43);
  const request = vi.fn<typeof fetch>();
  const token = `fixture.${btoa('{"sub":"42"}')}.fixture`;
  const session = {
    user_id: 42,
    email: "reader@native.test",
    access_token: token,
    refresh_token: token,
    expires_in: 300,
  };

  beforeEach(() => {
    native.platform.OS = "android";
    vi.stubGlobal("fetch", request);
    request.mockResolvedValueOnce(
      Response.json({ attempt_id: attempt, authorization_url: authorize }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it("offers a fresh attempt after Android foregrounds without a receipt", async () => {
    const signIn = () =>
      signInWithMobileProvider(origin, "google", new AbortController().signal, {
        termsVersion: "1.0",
        invitationCode: "invite",
      });
    native.openBrowser
      .mockResolvedValueOnce({ type: "dismiss" })
      .mockResolvedValueOnce({ type: "success", url: handoff });
    await expect(signIn()).rejects.toMatchObject({ status: 400 });
    expect(request).toHaveBeenCalledTimes(1);
    const retry = "r".repeat(43);
    request
      .mockResolvedValueOnce(
        Response.json({ attempt_id: retry, authorization_url: authorize }),
      )
      .mockResolvedValueOnce(Response.json(session));
    await expect(signIn()).resolves.toMatchObject({ origin, user_id: 42 });
    expect(native.openBrowser).toHaveBeenLastCalledWith(authorize, callback);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      `${origin}/api/auth/social/start`,
      `${origin}/api/auth/social/start`,
      `${origin}/api/auth/social/finish`,
    ]);
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({
      channel: "android",
      provider: "google",
      terms_version: "1.0",
      challenge: "b".repeat(64),
    });
    expect(JSON.parse(String(request.mock.calls[2][1]?.body))).toEqual({
      attempt_id: retry,
      verifier: "0a".repeat(32),
      callback_receipt: receipt,
      invitation_code: "invite",
    });
  });

  it("keeps the iOS Apple sheet separate from the browser return", async () => {
    native.platform.OS = "ios";
    const nonce = "n".repeat(43);
    request
      .mockReset()
      .mockResolvedValueOnce(Response.json({ attempt_id: attempt, nonce }))
      .mockResolvedValueOnce(Response.json(session));
    native.appleSignIn.mockResolvedValueOnce({ authorizationCode: "native" });
    await signInWithMobileProvider(
      origin,
      "apple",
      new AbortController().signal,
      { expectedUserId: "42" },
    );
    expect(native.openBrowser).not.toHaveBeenCalled();
    expect(native.appleSignIn).toHaveBeenCalledWith(
      expect.objectContaining({ nonce }),
    );
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({
      attempt_id: attempt,
      verifier: "0a".repeat(32),
      native_code: "native",
      expected_user_id: 42,
    });
  });

  it("does not claim a late iOS browser receipt for a retired owner", async () => {
    native.platform.OS = "ios";
    native.openBrowser.mockImplementationOnce(async () => {
      authService.invalidateRuntime();
      return { type: "success", url: `${handoff}#` };
    });
    await expect(
      signInWithMobileProvider(origin, "google", new AbortController().signal),
    ).resolves.toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not claim a session on explicit browser cancellation", async () => {
    native.openBrowser.mockResolvedValueOnce({ type: "cancel" });
    await expect(
      signInWithMobileProvider(origin, "google", new AbortController().signal),
    ).resolves.toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });
});
