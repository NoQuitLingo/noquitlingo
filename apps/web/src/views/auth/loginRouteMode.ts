const ADD_ACCOUNT_LOGIN_MODE = "add-account";

function isTruthyFlag(value: string | null): boolean {
  if (!value) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export function isAddAccountLoginMode(search: string): boolean {
  const params = new URLSearchParams(search);
  const mode = params.get("mode")?.trim().toLowerCase();
  if (mode === ADD_ACCOUNT_LOGIN_MODE) {
    return true;
  }
  return isTruthyFlag(params.get("addAccount"));
}

export function buildAddAccountLoginPath(): string {
  return `/login?mode=${ADD_ACCOUNT_LOGIN_MODE}`;
}

export function buildAddAccountRegistrationPath(): string {
  return `/register?mode=${ADD_ACCOUNT_LOGIN_MODE}`;
}

/** Restore only an in-app destination, never an external URL or another login. */
export function getLoginReturnPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/nav";
  try {
    const url = new URL(value, "https://app.invalid");
    if (
      url.origin !== "https://app.invalid" ||
      /^\/(login|register)\/?$/.test(url.pathname)
    )
      return "/nav";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/nav";
  }
}
