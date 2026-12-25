import { assistantModelProviders } from "../assistant-models.generated";
import type { components } from "../assistant-v2";
import { apiPost } from "../auth";
import { runWithRequestDeadline } from "../requestDeadline";

type Start = components["schemas"]["Start"];
export type LiveAssistantProviderId = Start["provider"];
export type LiveAssistantModelId = Start["model_id"];

export function isLiveAssistantModel(
  value: unknown,
): value is LiveAssistantModelId {
  return (
    typeof value === "string" && Object.hasOwn(assistantModelProviders, value)
  );
}

export function liveAssistantProviderForModel(
  id: LiveAssistantModelId,
): LiveAssistantProviderId {
  return assistantModelProviders[id];
}

export const liveAssistantApi = {
  /** Renew only the attached Lab transport. The server returns its remaining lifetime. */
  renewLabAccess(
    startEventId: string,
    isCurrent: () => boolean,
    signal: AbortSignal,
  ) {
    return runWithRequestDeadline(
      async (signal) => {
        const seconds = await apiPost<number>(
          "/api/_fixture/assistant/v2/renew",
          { start_event_id: startEventId },
          { signal, isCurrent, mutationNotification: "none" },
        );
        if (!Number.isSafeInteger(seconds) || seconds <= 0)
          throw new Error("Invalid assistant renewal");
        return seconds * 1000;
      },
      10_000,
      signal,
    );
  },
};
