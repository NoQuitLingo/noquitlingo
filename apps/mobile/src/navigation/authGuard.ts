import { mobileRoutes } from "./routes";

type RouteMode = string | string[] | undefined;

type AuthGuardInput = {
  hasUser: boolean;
  segments: readonly string[];
  mode?: RouteMode;
};

const ADD_ACCOUNT_MODE = "add-account";
const SEGMENT_KEY_SEPARATOR = "\u001f";

function isAddAccountMode(mode: RouteMode): boolean {
  return Array.isArray(mode)
    ? mode.includes(ADD_ACCOUNT_MODE)
    : mode === ADD_ACCOUNT_MODE;
}

function normalizeRouteMode(mode: RouteMode): string {
  return Array.isArray(mode)
    ? mode.join(SEGMENT_KEY_SEPARATOR)
    : mode ?? "";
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
  segments,
  mode,
}: AuthGuardInput): string | null {
  const inAuthGroup = segments[0] === "auth";
  const isLoginRoute = segments[1] === "login";
  const isDedicatedAddAccountRoute = segments[1] === "add-account";
  if (!hasUser && !inAuthGroup) {
    return mobileRoutes.authLogin();
  }

  if (hasUser && inAuthGroup) {
    if (
      isDedicatedAddAccountRoute ||
      (isLoginRoute && isAddAccountMode(mode))
    ) {
      return null;
    }

    return mobileRoutes.tabHome();
  }

  return null;
}

export function getMobileLoginSuccessRedirect({
  mode,
}: {
  mode?: RouteMode;
}): string | null {
  return isAddAccountMode(mode) ? mobileRoutes.tabSettings() : null;
}
