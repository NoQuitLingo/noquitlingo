import {
  ApiError,
  authService,
  continueSocialSignup,
  finishSocialLogin,
  finishSocialLoginWithInvitation,
  SIGNUP_TERMS_VERSION,
  isSocialCancellation,
  isSocialReceipt,
  startSocialLogin,
  type ProviderSession,
  type SocialChannel,
  type SocialProvider,
} from "@noquitlingo/api";
import { requireOptionalNativeModule } from "expo";
import Constants, { ExecutionEnvironment } from "expo-constants";
import * as Crypto from "expo-crypto";
import { Platform } from "react-native";

export function mobileSocialChannel(): SocialChannel | null {
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient)
    return null;
  return Platform.OS === "ios" || Platform.OS === "android"
    ? Platform.OS
    : null;
}

function callbackUrl(): string | null {
  const scheme = Constants.expoConfig?.scheme;
  return typeof scheme === "string" &&
    /^noquitlingo(?:-[a-z0-9]{1,32})?$/.test(scheme)
    ? `${scheme}://auth/provider-return`
    : null;
}

export async function supportsMobileProvider(
  provider: SocialProvider,
): Promise<boolean> {
  if (!mobileSocialChannel()) return false;
  if (provider === "apple" && Platform.OS === "ios") {
    const { isAvailableAsync } = await import("expo-apple-authentication");
    return isAvailableAsync();
  }
  return Boolean(
    callbackUrl() && requireOptionalNativeModule("ExpoWebBrowser"),
  );
}

export function readMobileProviderReceipt(
  url: string,
  callback: string,
): string | null {
  const prefix = `${callback}?receipt=`;
  if (!url.startsWith(prefix)) return null;
  // iOS can preserve an empty fragment from Google's redirect. Strip only a final '#'.
  const receipt = url.slice(prefix.length, url.endsWith("#") ? -1 : undefined);
  return isSocialReceipt(receipt) ? receipt : null;
}

export type ProviderInvitation = {
  provider: SocialProvider;
  rejectedCode: boolean;
  complete: (
    code: string,
    signal: AbortSignal,
  ) => Promise<ProviderSession | null>;
};

export async function signInWithMobileProvider(
  origin: string,
  provider: SocialProvider,
  signal: AbortSignal,
  {
    expectedUserId,
    termsVersion,
    invitationCode,
    onInvitationRequired,
  }: {
    expectedUserId?: string;
    termsVersion?: string;
    invitationCode?: string;
    onInvitationRequired?: (challenge: ProviderInvitation) => void;
  } = {},
) {
  const current = authService.captureRuntimeGuard();
  const cancelled = () => signal.aborted || !current();
  const channel = mobileSocialChannel();
  if (!channel || !(await supportsMobileProvider(provider)))
    throw new ApiError(503, "Provider sign-in unavailable.");
  const random = await Crypto.getRandomBytesAsync(32);
  const verifier = Array.from(random, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const challenge = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    verifier,
  );
  if (cancelled()) return null;
  try {
    const started = await startSocialLogin(
      origin,
      { provider, channel, challenge, terms_version: termsVersion },
      signal,
    );
    if (cancelled()) return null;
    let native_code: string | undefined;
    let callback_receipt: string | undefined;
    if ("nonce" in started && started.nonce) {
      const apple = await import("expo-apple-authentication");
      if (cancelled()) return null;
      const result = await apple.signInAsync({
        nonce: started.nonce,
        requestedScopes: [apple.AppleAuthenticationScope.EMAIL],
      });
      native_code = result.authorizationCode ?? undefined;
    } else if ("url" in started && started.url) {
      const callback = callbackUrl();
      if (!callback) throw new ApiError(503, "Provider sign-in unavailable.");
      const browser = await import("expo-web-browser");
      if (cancelled()) return null;
      const result = await browser.openAuthSessionAsync(started.url, callback);
      // Android's Custom Tab reports dismiss on foreground without a redirect,
      // including a blocked return. Let the existing sign-in notice offer retry.
      if (
        result.type === "cancel" ||
        (result.type === "dismiss" && channel === "ios")
      )
        return null;
      if (result.type === "success")
        callback_receipt =
          readMobileProviderReceipt(result.url, callback) ?? undefined;
    }
    if (cancelled()) return null;
    if (!native_code && !callback_receipt)
      throw new ApiError(400, "Invalid browser handoff.");
    const payload = {
      attempt_id: started.attemptId,
      verifier,
      native_code,
      callback_receipt,
      expected_user_id: expectedUserId ? Number(expectedUserId) : undefined,
      invitation_code: invitationCode,
    };
    const result =
      onInvitationRequired && !expectedUserId
        ? await finishSocialLoginWithInvitation(
            origin,
            provider,
            payload,
            signal,
          )
        : await finishSocialLogin(origin, payload, signal);
    if (cancelled()) return null;
    if ("continuation_id" in result) {
      // Keep the verifier in memory, pinned to this sign-in and its origin.
      onInvitationRequired?.({
        provider,
        rejectedCode: Boolean(invitationCode),
        complete: async (code, nextSignal) => {
          if (nextSignal.aborted || !current()) return null;
          const session = await continueSocialSignup(
            origin,
            {
              continuation_id: result.continuation_id,
              verifier,
              invitation_code: code,
              terms_version: SIGNUP_TERMS_VERSION,
            },
            nextSignal,
          );
          return nextSignal.aborted || !current() ? null : session;
        },
      });
      return null;
    }
    return result;
  } catch (error) {
    if (
      cancelled() ||
      isSocialCancellation(error) ||
      (error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ERR_REQUEST_CANCELED")
    )
      return null;
    throw error;
  }
}
