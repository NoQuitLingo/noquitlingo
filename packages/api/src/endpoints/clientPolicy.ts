import { apiGet, authService, AuthRuntimeChangedError } from "../auth";
import { runWithRequestDeadline } from "../requestDeadline";
import type { components } from "../schema";

export type ClientCapabilities =
  components["schemas"]["ClientCapabilitiesResponse"];

export const CLIENT_CAPABILITIES_TIMEOUT_MS = 4_000;

export function readClientCapabilities(
  scope: string,
  parent?: AbortSignal,
  timeoutMs = CLIENT_CAPABILITIES_TIMEOUT_MS,
): Promise<ClientCapabilities> {
  const current = authService.captureRuntimeGuard();
  return runWithRequestDeadline(
    async (signal) => {
      const assertCurrent = () => {
        if (
          !current() ||
          authService.getSessionScope() !== scope ||
          signal.aborted
        ) {
          throw new AuthRuntimeChangedError();
        }
      };
      assertCurrent();
      const capabilities = await apiGet<ClientCapabilities>(
        "/api/client-capabilities",
        {
          signal,
          cache: "no-store",
        },
      );
      assertCurrent();
      if (
        capabilities?.schema_version !== 1 ||
        (capabilities.backend_version !== null &&
          typeof capabilities.backend_version !== "string") ||
        !capabilities.features ||
        typeof capabilities.features !== "object" ||
        Array.isArray(capabilities.features)
      ) {
        throw new Error("Invalid client capabilities");
      }
      return capabilities;
    },
    timeoutMs,
    parent,
  );
}
