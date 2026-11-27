import {
  ApiError,
  apiGet,
  authService,
  AuthRuntimeChangedError,
} from "../auth";
import { runWithRequestDeadline } from "../requestDeadline";
import type { components } from "../schema";

export type ClientPolicy = components["schemas"]["ClientPolicyResponse"];

export function readClientPolicy(
  scope: string,
  parent?: AbortSignal,
): Promise<ClientPolicy | null> {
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
      try {
        const policy = await apiGet<ClientPolicy>("/api/client-policy", {
          signal,
          cache: "no-store",
        });
        assertCurrent();
        return policy;
      } catch (error) {
        assertCurrent();
        // Older servers don't advertise a policy. That does not grant opt-ins.
        if (error instanceof ApiError && error.is(404)) return null;
        throw error;
      }
    },
    2_500,
    parent,
  );
}
