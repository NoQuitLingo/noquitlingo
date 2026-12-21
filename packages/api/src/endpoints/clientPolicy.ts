import { apiGet, authService, AuthRuntimeChangedError } from "../auth";
import { runWithRequestDeadline } from "../requestDeadline";
import type { components } from "../schema";

export type ClientCapabilities =
  components["schemas"]["ClientCapabilitiesResponse"];

export const CLIENT_CAPABILITIES_TIMEOUT_MS = 4_000;

export class InvalidClientCapabilitiesError extends Error {}

export function isClientCapabilities(
  value: unknown,
): value is ClientCapabilities {
  const caps = value as Partial<ClientCapabilities> | null;
  const assistant = caps?.features?.live_assistant;
  return (
    caps?.schema_version === 1 &&
    (caps.backend_version === null ||
      typeof caps.backend_version === "string") &&
    !!caps.features &&
    typeof caps.features === "object" &&
    !Array.isArray(caps.features) &&
    Object.values(caps.features).every(
      (feature) =>
        feature === null ||
        feature?.state === "available" ||
        feature?.state === "locked",
    ) &&
    (assistant?.state !== "available" ||
      ((assistant.surface === "api" || assistant.surface === "fixture") &&
        Array.isArray(assistant.models) &&
        assistant.models.every(
          (model) =>
            typeof model?.id === "string" &&
            typeof model.provider === "string" &&
            typeof model.name === "string" &&
            !!model.name.trim(),
        ))) &&
    [
      caps.features.captions,
      caps.features.dictation,
      caps.features.lookup_dictation,
    ].every(
      (caption) =>
        caption?.state !== "available" ||
        (caption.mode === "streaming" &&
          Number.isInteger(caption.max_seconds) &&
          caption.max_seconds > 0),
    )
  );
}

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
      if (!isClientCapabilities(capabilities)) {
        throw new InvalidClientCapabilitiesError("Invalid client capabilities");
      }
      return capabilities;
    },
    timeoutMs,
    parent,
  );
}
