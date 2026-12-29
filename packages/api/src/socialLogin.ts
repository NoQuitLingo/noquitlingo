import { ApiError, apiErrorFromResponse, authService } from "./auth";
import { tokenSubject } from "./cachedSession";
import { runWithRequestDeadline } from "./requestDeadline";
import type { components } from "./schema";

type Schemas = components["schemas"];
export type SocialProvider = Schemas["SocialLoginStart"]["provider"];
export type SocialChannel = Schemas["SocialLoginStart"]["channel"];
export type ProviderSession = Schemas["SocialLoginSession"] & {
  origin: string;
};

export function isSocialProvider(value: unknown): value is SocialProvider {
  return value === "apple" || value === "google";
}

export function isSocialReceipt(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function isSocialCancellation(error: unknown): boolean {
  return error instanceof ApiError && error.code === "auth.social.cancelled";
}

function socialOrigin(origin: string): string | null {
  try {
    const parsed = new URL(origin);
    return parsed.origin === origin &&
      (parsed.protocol === "https:" ||
        (parsed.protocol === "http:" &&
          ["localhost", "127.0.0.1"].includes(parsed.hostname)))
      ? origin
      : null;
  } catch {
    return null;
  }
}

async function request<T>(
  origin: string,
  path: string,
  signal: AbortSignal | undefined,
  payload?:
    | Schemas["SocialLoginStart"]
    | Schemas["SocialLoginFinish"]
    | Schemas["SocialInviteSignup"]
    | Schemas["DesktopSocialLoginFinish"],
): Promise<T> {
  if (!socialOrigin(origin))
    throw new ApiError(503, "Provider sign-in unavailable.");
  return runWithRequestDeadline(
    async (ownedSignal) => {
      const response = await authService.fetchBackend(
        `${origin}/api/auth/social/${path}`,
        {
          method: payload ? "POST" : "GET",
          credentials: "omit",
          redirect: "error",
          cache: "no-store",
          signal: ownedSignal,
          ...(payload && {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          }),
        },
        origin,
      );
      if (!response.ok)
        throw await apiErrorFromResponse(response, "Provider sign-in failed.");
      return await response.json();
    },
    25_000,
    signal,
  );
}

export type SocialSignInOptions = {
  providers: SocialProvider[];
  emailRegistrationAllowed: boolean | null;
  providerRegistrationAllowed: boolean | null;
  emailInviteSignupAvailable?: boolean;
  providerInviteSignupAvailable?: boolean;
  inviteContinuationAvailable?: boolean;
};

/** Discovery follows the chosen sign-in origin, not the active account. */
export async function getSocialSignInOptions(
  origin: string,
  channel: SocialChannel,
  signal?: AbortSignal,
): Promise<SocialSignInOptions> {
  const result = socialOrigin(origin)
    ? await request<Partial<Schemas["SocialLoginProviders"]>>(
        origin,
        `providers?channel=${channel}`,
        signal,
      )
    : null;
  // Older self-hosted servers may only send the provider list.
  return {
    providers: Array.isArray(result?.providers)
      ? result.providers.filter(isSocialProvider)
      : [],
    emailRegistrationAllowed:
      typeof result?.email_registration_allowed === "boolean"
        ? result.email_registration_allowed
        : null,
    providerRegistrationAllowed:
      typeof result?.provider_registration_allowed === "boolean"
        ? result.provider_registration_allowed
        : null,
    emailInviteSignupAvailable: result?.email_invite_signup_available === true,
    providerInviteSignupAvailable:
      result?.provider_invite_signup_available === true,
    inviteContinuationAvailable: result?.invite_continuation_available === true,
  };
}

export async function getSocialProviders(
  origin: string,
  channel: SocialChannel,
  signal?: AbortSignal,
) {
  return (await getSocialSignInOptions(origin, channel, signal)).providers;
}

export async function startSocialLogin(
  origin: string,
  payload: Schemas["SocialLoginStart"],
  signal?: AbortSignal,
) {
  const result = await request<Schemas["SocialLoginStarted"]>(
    origin,
    "start",
    signal,
    payload,
  );
  if (!isSocialReceipt(result?.attempt_id))
    throw new ApiError(502, "Invalid sign-in attempt.");
  if (payload.provider === "apple" && payload.channel === "ios") {
    if (!isSocialReceipt(result.nonce))
      throw new ApiError(502, "Invalid sign-in attempt.");
    return { attemptId: result.attempt_id, nonce: result.nonce } as const;
  }
  const expected =
    payload.provider === "apple"
      ? "https://appleid.apple.com/auth/authorize"
      : "https://accounts.google.com/o/oauth2/v2/auth";
  if (
    typeof result.authorization_url !== "string" ||
    !result.authorization_url.startsWith(`${expected}?`)
  )
    throw new ApiError(502, "Invalid provider authorization URL.");
  return {
    attemptId: result.attempt_id,
    url: result.authorization_url,
  } as const;
}

export async function finishSocialLogin(
  origin: string,
  payload: Schemas["SocialLoginFinish"],
  signal?: AbortSignal,
): Promise<ProviderSession> {
  const tokens = await request<Schemas["SocialLoginSession"]>(
    origin,
    "finish",
    signal,
    payload,
  );
  return validateProviderSession(tokens, origin, payload.expected_user_id);
}

// Only opted-in Web and Mobile sign-ins can receive a challenge instead of tokens.
export async function finishSocialLoginWithInvitation(
  origin: string,
  provider: SocialProvider,
  payload: Schemas["SocialLoginFinish"],
  signal: AbortSignal,
): Promise<ProviderSession | Schemas["SocialInviteChallenge"]> {
  const result = await request<
    Schemas["SocialLoginSession"] | Schemas["SocialInviteChallenge"]
  >(origin, "finish", signal, {
    ...payload,
    allow_invitation_continuation: true,
  });
  if (!result || typeof result !== "object")
    throw new ApiError(502, "Invalid provider session.");
  if ("continuation_id" in result) {
    if (
      payload.expected_user_id ||
      result.provider !== provider ||
      !isSocialReceipt(result.continuation_id)
    )
      throw new ApiError(502, "Invalid invitation challenge.");
    return { provider, continuation_id: result.continuation_id };
  }
  return validateProviderSession(result, origin, payload.expected_user_id);
}

export async function continueSocialSignup(
  origin: string,
  payload: Schemas["SocialInviteSignup"],
  signal: AbortSignal,
): Promise<ProviderSession> {
  const tokens = await request<Schemas["SocialLoginSession"]>(
    origin,
    "continue-signup",
    signal,
    payload,
  );
  if (tokens?.account_created !== true)
    throw new ApiError(502, "Invalid sign-up session.");
  return validateProviderSession(tokens, origin, undefined);
}

export async function finishDesktopSocialLogin(
  origin: string,
  payload: Schemas["DesktopSocialLoginFinish"],
  signal?: AbortSignal,
): Promise<ProviderSession | null> {
  const tokens = await request<Schemas["SocialLoginSession"] | null>(
    origin,
    "desktop/finish",
    signal,
    payload,
  );
  return tokens === null
    ? null
    : validateProviderSession(tokens, origin, payload.expected_user_id);
}

function validateProviderSession(
  tokens: Schemas["SocialLoginSession"],
  origin: string,
  expectedUserId: number | null | undefined,
): ProviderSession {
  if (
    !Number.isSafeInteger(tokens?.user_id) ||
    tokens.user_id <= 0 ||
    (expectedUserId && tokens.user_id !== expectedUserId) ||
    typeof tokens.email !== "string" ||
    !tokens.email ||
    tokens.email.length > 255 ||
    typeof tokens.access_token !== "string" ||
    typeof tokens.refresh_token !== "string" ||
    tokenSubject(tokens.access_token) !== String(tokens.user_id) ||
    tokenSubject(tokens.refresh_token) !== String(tokens.user_id) ||
    !Number.isFinite(tokens.expires_in) ||
    tokens.expires_in <= 0
  )
    throw new ApiError(502, "Invalid provider session.");
  // Older servers don't report account creation. Don't infer it locally.
  return {
    ...tokens,
    origin,
    account_created: tokens.account_created === true,
  };
}
