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
