import {
  validateBackendOriginInput,
  type BackendOriginInputResult,
} from "@lumoralingo/shared";

export function resolveSignInServer(
  backendOverrideEnabled: boolean,
  backendBaseUrl: string,
): BackendOriginInputResult {
  return backendOverrideEnabled
    ? validateBackendOriginInput(backendBaseUrl)
    : { ok: true, origin: "https://app.lumoralingo.com" };
}
