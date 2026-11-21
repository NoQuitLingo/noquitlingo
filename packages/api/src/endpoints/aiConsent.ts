import {
  apiErrorFromResponse,
  authFetch,
  authService,
  AuthRuntimeChangedError,
} from "../auth";
import { runWithRequestDeadline } from "../requestDeadline";
import type { components } from "../schema";

export type AiConsentRead = components["schemas"]["AiConsentRead"];
export type AiConsentChoice = components["schemas"]["AiConsentChoice"];
export type AiConsentUpdate = components["schemas"]["AiConsentUpdate"];
export type AiConsentFeature = AiConsentChoice["feature"];

const path = "/api/settings/ai-consent";

function requestConsent(
  scope: string,
  payload?: AiConsentUpdate,
  parent?: AbortSignal,
): Promise<AiConsentRead> {
  const current = authService.captureRuntimeGuard();
  const assertCurrent = (signal: AbortSignal) => {
    if (
      !current() ||
      authService.getSessionScope() !== scope ||
      signal.aborted
    ) {
      throw new AuthRuntimeChangedError();
    }
  };
  return runWithRequestDeadline(
    async (signal) => {
      assertCurrent(signal);
      const response = await authFetch(path, {
        signal,
        cache: "no-store",
        ...(payload && {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          mutationNotification: "none",
        }),
      });
      assertCurrent(signal);
      if (!response.ok) {
        throw await apiErrorFromResponse(
          response,
          "AI permissions are unavailable.",
        );
      }
      const result: AiConsentRead = await response.json();
      assertCurrent(signal);
      if (!Array.isArray(result.choices)) {
        throw new Error("Invalid consent snapshot");
      }
      return result;
    },
    10_000,
    parent,
  );
}

export const aiConsentApi = {
  read: (scope: string, signal?: AbortSignal) =>
    requestConsent(scope, undefined, signal),
  update: (scope: string, payload: AiConsentUpdate, signal?: AbortSignal) =>
    requestConsent(scope, payload, signal),
};
