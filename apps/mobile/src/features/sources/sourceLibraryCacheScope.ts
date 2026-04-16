import { normalizeBackendOrigin } from "@lumoralingo/shared";

type BuildSourceLibraryCacheScopeInput = {
  activeAccountId: string | null | undefined;
  activeBackendBaseUrl: string | null | undefined;
  backendOverrideEnabled: boolean;
  backendOverrideBaseUrl: string | null | undefined;
};

const normalizeScopeToken = (value: string | null | undefined): string =>
  (value || "").trim();

const normalizeScopeOrigin = (value: string | null | undefined): string => {
  const trimmed = normalizeScopeToken(value);
  if (!trimmed) {
    return "";
  }

  try {
    return normalizeBackendOrigin(trimmed);
  } catch {
    return trimmed.toLowerCase();
  }
};

export const buildSourceLibraryCacheScope = ({
  activeAccountId,
  activeBackendBaseUrl,
  backendOverrideEnabled,
  backendOverrideBaseUrl,
}: BuildSourceLibraryCacheScopeInput): string => {
  const accountToken = normalizeScopeToken(activeAccountId) || "anonymous";
  const backendToken = normalizeScopeOrigin(activeBackendBaseUrl) || "default";
  const overrideToken = backendOverrideEnabled
    ? normalizeScopeOrigin(backendOverrideBaseUrl) || "override"
    : "override-disabled";

  return [accountToken, backendToken, overrideToken].join("::");
};
