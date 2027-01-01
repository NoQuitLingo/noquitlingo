import type { I18nRuntime } from "@noquitlingo/i18n";
import {
  getServerHostLabel,
  validateBackendOriginInput,
} from "@noquitlingo/shared";
import { isDesktopRuntime } from "../utils/desktopBridge";
import type { AccountProfile } from "./accountProfiles";

export function getActiveAccountServerLabel(
  account: AccountProfile | null,
  t: I18nRuntime["t"],
): string | null {
  if (!account) return t("auth:account.noServerSelected");
  if (isDesktopRuntime()) {
    // A build override can point at a custom server. Only hide the official service.
    const server = validateBackendOriginInput(account.backendBaseUrl);
    if (server.ok && server.origin === "https://api.noquitlingo.net")
      return null;
  }
  return getServerHostLabel(
    account.backendBaseUrl,
    t("auth:account.unknownServer"),
  );
}
