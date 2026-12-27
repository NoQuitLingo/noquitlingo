import type { MessageKey } from "@noquitlingo/i18n";
import { validateBackendOriginInput } from "@noquitlingo/shared";
import {
  readStoredBackendOverrideSettings,
  type BackendOverrideSettingsLike,
} from "../../api/auth";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import {
  getOfficialCloudApiOrigin,
  getRuntimeOrigin,
} from "../../utils/runtimeOrigin";

export class SignInConfigurationError extends Error {
  constructor(readonly messageId: MessageKey) {
    super(messageId);
  }
}

export function resolveSignInBackendOrigin({
  backendOverrideEnabled,
  backendBaseUrl,
}: Required<BackendOverrideSettingsLike>): string {
  if (!backendOverrideEnabled) {
    if (!isDesktopRuntime()) return getRuntimeOrigin();
    const origin = getOfficialCloudApiOrigin();
    if (!origin)
      throw new SignInConfigurationError("desktop:firstRun.errors.cloudBuild");
    return origin;
  }

  const validation = validateBackendOriginInput(backendBaseUrl);
  if ("reason" in validation) {
    throw new SignInConfigurationError(
      validation.reason === "empty"
        ? "auth:login.errors.serverAddressMissing"
        : "auth:login.errors.serverAddressInvalid",
    );
  }
  return validation.origin;
}

export function resolveSignupBackendOrigin(
  settings = readStoredBackendOverrideSettings(),
): string | null {
  try {
    return resolveSignInBackendOrigin(settings);
  } catch (error) {
    if (error instanceof SignInConfigurationError) return null;
    throw error;
  }
}
