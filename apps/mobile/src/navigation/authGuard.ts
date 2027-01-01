import { mobileRoutes } from "./routes";

type RouteMode = string | string[] | undefined;

type AuthGuardInput = {
  hasUser: boolean;
  requiresVerification?: boolean;
  homeIntroPending?: boolean;
  segments: readonly string[];
  mode?: RouteMode;
  deviceDictionarySettingsAvailable?: boolean;
};

const ADD_ACCOUNT_MODE = "add-account";
const REAUTHENTICATE_MODE = "reauthenticate";
const VERIFY_EMAIL_ROUTE = "/auth/verify-email";
const SEGMENT_KEY_SEPARATOR = "\u001f";

export function isMobileStandaloneLookupRoute(
  segments: readonly string[],
): boolean {
  return segments.length === 1 && segments[0] === "dictionary";
}

function isAddAccountMode(mode: RouteMode): boolean {
  return Array.isArray(mode)
    ? mode.includes(ADD_ACCOUNT_MODE)
    : mode === ADD_ACCOUNT_MODE;
}

function isReauthenticationMode(mode: RouteMode): boolean {
  return Array.isArray(mode)
    ? mode.includes(REAUTHENTICATE_MODE)
    : mode === REAUTHENTICATE_MODE;
}

function normalizeRouteMode(mode: RouteMode): string {
  return Array.isArray(mode) ? mode.join(SEGMENT_KEY_SEPARATOR) : (mode ?? "");
}

export function getMobileAuthGuardRedirectRequestKey({
  hasUser,
  segments,
  mode,
  redirectTarget,
}: AuthGuardInput & { redirectTarget: string | null }): string {
  return [
    hasUser ? "user" : "anonymous",
    segments.join(SEGMENT_KEY_SEPARATOR),
    normalizeRouteMode(mode),
    redirectTarget ?? "",
  ].join(SEGMENT_KEY_SEPARATOR);
}

export function getMobileAuthGuardRedirect({
  hasUser,
  requiresVerification = false,
  homeIntroPending = false,
  segments,
  mode,
  deviceDictionarySettingsAvailable = false,
}: AuthGuardInput): string | null {
  if (isMobileStandaloneLookupRoute(segments)) return null;
  if (
    deviceDictionarySettingsAvailable &&
    segments.length === 2 &&
    segments[0] === "settings" &&
    segments[1] === "device-dictionaries"
  )
    return null;
  const inAuthGroup = segments[0] === "auth";
  const isLoginRoute = segments[1] === "login";
  const isVerifyEmailRoute = segments[1] === "verify-email";
  // The add-account sign-in and registration routes keep the current session.
  const isDedicatedAddAccountRoute = segments[1] === "add-account";
  // Unlike sign-in and registration, verification needs a current user.
  if (!hasUser && (!inAuthGroup || isVerifyEmailRoute)) {
    return mobileRoutes.authLogin();
  }

  if (hasUser && requiresVerification) {
    if (
      inAuthGroup &&
      (isVerifyEmailRoute ||
        isDedicatedAddAccountRoute ||
        (isLoginRoute &&
          (isAddAccountMode(mode) || isReauthenticationMode(mode))))
    )
      return null;
    return VERIFY_EMAIL_ROUTE;
  }

  if (hasUser && inAuthGroup) {
    if (
      isDedicatedAddAccountRoute ||
      (isLoginRoute && (isAddAccountMode(mode) || isReauthenticationMode(mode)))
    ) {
      return null;
    }

    return homeIntroPending && (isLoginRoute || isVerifyEmailRoute)
      ? mobileRoutes.welcome()
      : mobileRoutes.tabHome();
  }

  return null;
}

export function getMobileLoginSuccessRedirect({
  mode,
  returnTo,
  requiresVerification = false,
}: {
  mode?: RouteMode;
  returnTo?: RouteMode;
  requiresVerification?: boolean;
}): string | null {
  if (isReauthenticationMode(mode)) {
    const destination = Array.isArray(returnTo) ? returnTo[0] : returnTo;
    return destination === "/settings/account" ||
      destination === mobileRoutes.tabSettings()
      ? destination
      : mobileRoutes.tabHome();
  }
  if (!isAddAccountMode(mode)) return null;
  // Settings is protected until the newly added account verifies its email.
  return requiresVerification ? VERIFY_EMAIL_ROUTE : mobileRoutes.tabSettings();
}
