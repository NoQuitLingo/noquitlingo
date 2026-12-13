import type { components } from "../assistant-v2";
import { apiGet, apiPost } from "../auth";
import { runWithRequestDeadline } from "../requestDeadline";

export type LiveAssistantProviders = components["schemas"]["Providers"];
export type LiveAssistantProviderId =
  LiveAssistantProviders["providers"][number];

export function isLiveAssistantProvider(
  value: unknown,
): value is LiveAssistantProviderId {
  return value === "gemini" || value === "openai" || value === "openai_live";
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
          "/_fixture/assistant/v2/renew",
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
  listProviders(
    options: { signal?: AbortSignal; surface?: "fixture" | "api" } = {},
  ): Promise<LiveAssistantProviders> {
    // Discovery must use the same surface as the live socket, never fall back
    // to a different recipient list when that surface is unavailable.
    const path =
      options.surface === "api"
        ? "/api/assistant/v2/providers"
        : "/_fixture/assistant/v2/providers";
    return runWithRequestDeadline(
      async (signal) => {
        const data = await apiGet<LiveAssistantProviders>(path, {
          signal,
          cache: "no-store",
        });
        if (
          !Array.isArray(data?.providers) ||
          !data.providers.every(isLiveAssistantProvider)
        ) {
          throw new Error("Invalid assistant provider configuration");
        }
        return { providers: [...new Set(data.providers)] };
      },
      10_000,
      options.signal,
    );
  },
};
