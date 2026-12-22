import Constants from "expo-constants";
import {
  validateBackendOriginInput,
  type BackendOriginInputResult,
} from "@lumoralingo/shared";

// A build override can select a server for new sign-ins, never retarget saved accounts.
export const OFFICIAL_MOBILE_API_ORIGIN = "https://api.noquitlingo.net";

export function detectExpoApiBaseUrl(): string {
  const configured =
    process.env.EXPO_PUBLIC_API_BASE_URL?.trim() ||
    (Constants.expoConfig?.extra?.apiBaseUrl as string | undefined)?.trim();
  if (configured) {
    const result = validateBackendOriginInput(configured);
    // Do not silently send a password to another host on a misconfigured build.
    return result.ok ? result.origin : "";
  }

  // Development servers (including Maestro) are never a release default.
  if ((globalThis as { __DEV__?: boolean }).__DEV__) {
    const host = Constants.expoConfig?.hostUri?.split(":")[0] || "localhost";
    return `http://${host}:8000`;
  }
  return OFFICIAL_MOBILE_API_ORIGIN;
}

export function resolveSignInServer(
  backendOverrideEnabled: boolean,
  backendBaseUrl: string,
): BackendOriginInputResult {
  return validateBackendOriginInput(
    backendOverrideEnabled ? backendBaseUrl : detectExpoApiBaseUrl(),
  );
}
