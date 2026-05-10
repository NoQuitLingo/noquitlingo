import { mobileRoutes } from "./routes";

type RouteMode = string | string[] | undefined;

type AuthGuardInput = {
  hasUser: boolean;
  segments: readonly string[];
  mode?: RouteMode;
};

const ADD_ACCOUNT_MODE = "add-account";
const publicUnauthenticatedSegments = new Set(["reading-benchmark"]);

function isAddAccountMode(mode: RouteMode): boolean {
  return Array.isArray(mode)
    ? mode.includes(ADD_ACCOUNT_MODE)
    : mode === ADD_ACCOUNT_MODE;
}

export function getMobileAuthGuardRedirect({
  hasUser,
  segments,
  mode,
}: AuthGuardInput): string | null {
  const inAuthGroup = segments[0] === "auth";
  const isLoginRoute = segments[1] === "login";
  const isDedicatedAddAccountRoute = segments[1] === "add-account";
  const isPublicUnauthenticatedRoute = publicUnauthenticatedSegments.has(
    segments[0] || "",
  );

  if (!hasUser && !inAuthGroup && !isPublicUnauthenticatedRoute) {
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
