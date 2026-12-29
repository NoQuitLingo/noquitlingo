import {
  AuthRuntimeChangedError,
  isSocialProvider,
  isSocialReceipt,
  startSocialLogin,
  type SocialProvider,
  type SocialSignInOptions,
} from "@noquitlingo/api";
import { getRuntimeOrigin } from "../../utils/runtimeOrigin";

const KEY = "noquitlingo-provider-sign-in-v1";
const CALLBACK_PREFIX = "#provider-return=";
const MAX_AGE = 10 * 60 * 1000;

type LoginIntent = {
  kind: "login";
  returnTo: string;
  addAccount: boolean;
  termsVersion?: string;
  allowInvitationContinuation?: boolean;
};
type ReauthenticateIntent = {
  kind: "reauthenticate";
  subject: string;
  scope: string;
  returnTo: string;
};
type DeleteIntent = { kind: "delete"; subject: string; scope: string };
type Intent = (LoginIntent | ReauthenticateIntent | DeleteIntent) & {
  previousAccount: string | null;
};
interface PendingSignIn {
  attemptId: string;
  verifier: string;
  expires: number;
  intent: Intent;
  inviteProvider?: SocialProvider;
  submittedInvitation?: boolean;
}

export function browserInviteProviders(options: SocialSignInOptions | null) {
  return options?.providerInviteSignupAvailable &&
    options.inviteContinuationAvailable
    ? options.providers
    : [];
}

export function providerReturnReceipt(hash: string): string | null {
  const value = hash.startsWith(CALLBACK_PREFIX)
    ? hash.slice(CALLBACK_PREFIX.length)
    : null;
  return isSocialReceipt(value) ? value : null;
}

export async function createProviderAttemptProof() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const hex = (input: Uint8Array) =>
    Array.from(input, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const verifier = hex(bytes);
  const challenge = hex(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    ),
  );
  return { verifier, challenge };
}

export async function startBrowserProviderSignIn(
  provider: SocialProvider,
  intent: Intent,
  current: () => boolean,
  signal?: AbortSignal,
  invitationCode?: string,
) {
  const inviteProvider =
    intent.kind === "login" && intent.allowInvitationContinuation
      ? provider
      : undefined;
  const { verifier, challenge } = await createProviderAttemptProof();
  if (!current() || signal?.aborted) throw new AuthRuntimeChangedError();
  const started = await startSocialLogin(
    getRuntimeOrigin(),
    {
      channel: "web",
      challenge,
      provider,
      terms_version: intent.kind === "login" ? intent.termsVersion : undefined,
      invitation_code: inviteProvider ? invitationCode : undefined,
    },
    signal,
  );
  if (!current() || signal?.aborted) throw new AuthRuntimeChangedError();
  if (!("url" in started && started.url))
    throw new Error("Provider unavailable in browser.");
  const pending: PendingSignIn = {
    attemptId: started.attemptId,
    verifier,
    intent,
    inviteProvider,
    submittedInvitation: Boolean(invitationCode),
    expires: Date.now() + MAX_AGE,
  };
  // A full-page system-browser flow works with pop-up blocking and with Apple
  // form_post. Never serialize an invitation, session token, or provider code.
  window.sessionStorage.setItem(KEY, JSON.stringify(pending));
  window.location.assign(started.url);
}

export function forgetBrowserProviderSignIn() {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    /* The browser may disable storage. */
  }
}

export function takeBrowserProviderSignIn(): PendingSignIn | null {
  const raw = window.sessionStorage.getItem(KEY);
  window.sessionStorage.removeItem(KEY);
  if (!raw) return null;
  try {
    const pending = JSON.parse(raw) as PendingSignIn;
    return isSocialReceipt(pending.attemptId) &&
      /^[a-f0-9]{64}$/.test(pending.verifier) &&
      Number.isFinite(pending.expires) &&
      pending.expires > Date.now() &&
      (pending.inviteProvider === undefined ||
        (pending.intent?.kind === "login" &&
          isSocialProvider(pending.inviteProvider))) &&
      (pending.intent?.kind === "login" ||
        ((pending.intent?.kind === "delete" ||
          pending.intent?.kind === "reauthenticate") &&
          /^[1-9][0-9]*$/.test(pending.intent.subject) &&
          Number.isSafeInteger(Number(pending.intent.subject)) &&
          typeof pending.intent.scope === "string"))
      ? pending
      : null;
  } catch {
    return null;
  }
}
