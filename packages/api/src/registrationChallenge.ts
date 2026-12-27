import type { RegistrationStatus } from "./auth";

export const REGISTRATION_CHALLENGE_MESSAGE =
  "noquitlingo.registration-challenge";
export const REGISTRATION_CHALLENGE_ACTION = "registration";
export const TURNSTILE_LAYOUT_MESSAGE =
  "noquitlingo.registration-challenge-layout";

// Use the documented widget sizes; compact also fits older hosted documents.
export const TURNSTILE_NORMAL_WIDTH = 300;
export const TURNSTILE_HEIGHT = { normal: 65, compact: 140 } as const;
export type TurnstileSize = keyof typeof TURNSTILE_HEIGHT;

export type RegistrationChallengeMessage =
  | { status: "token"; token: string }
  | { status: "expired" | "error" }
  | { status: "layout"; size: TurnstileSize };

/** Public configuration only. Signup credentials must never enter this URL. */
export function registrationChallengeUrl(
  settings: RegistrationStatus,
  requestId: string,
): string | null {
  if (!settings.turnstile_site_key || !settings.challenge_page_url) return null;
  try {
    const url = new URL(settings.challenge_page_url);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    url.hash = new URLSearchParams({
      sitekey: settings.turnstile_site_key,
      request_id: requestId,
    }).toString();
    return url.href;
  } catch {
    return null;
  }
}

export function isRegistrationChallengeDocument(
  candidate: string,
  expected: string,
): boolean {
  try {
    const actual = new URL(candidate);
    const intended = new URL(expected);
    return (
      !actual.username &&
      !actual.password &&
      actual.origin === intended.origin &&
      actual.pathname === intended.pathname &&
      actual.search === intended.search
    );
  } catch {
    return false;
  }
}

/** Android's WebMessageListener can report only the sending origin. Navigation
 * must still use the strict document predicate, and messages need the instance ID. */
export function isRegistrationChallengeMessageSource(
  candidate: string,
  expected: string,
): boolean {
  if (isRegistrationChallengeDocument(candidate, expected)) return true;
  try {
    const actual = new URL(candidate);
    return (
      actual.origin === new URL(expected).origin &&
      !actual.username &&
      !actual.password &&
      actual.pathname === "/" &&
      actual.search === "" &&
      actual.hash === ""
    );
  } catch {
    return false;
  }
}

/** Shared browser/native bridge boundary. Unknown or stale messages are ignored. */
export function parseRegistrationChallengeMessage(
  input: unknown,
  requestId: string,
): RegistrationChallengeMessage | null {
  try {
    const data =
      typeof input === "string" && input.length <= 8192
        ? JSON.parse(input)
        : input;
    if (!data || typeof data !== "object" || data.requestId !== requestId)
      return null;
    if (data.type === TURNSTILE_LAYOUT_MESSAGE)
      return data.size === "normal" || data.size === "compact"
        ? { status: "layout", size: data.size }
        : null;
    if (data.type !== REGISTRATION_CHALLENGE_MESSAGE) return null;
    if (
      data.status === "token" &&
      typeof data.token === "string" &&
      data.token.length > 0 &&
      data.token.length <= 2048
    ) {
      return { status: "token", token: data.token };
    }
    if (data.status === "expired" || data.status === "error")
      return { status: data.status };
    return null;
  } catch {
    return null;
  }
}
