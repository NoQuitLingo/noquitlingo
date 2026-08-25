import type { DetailedActivityInput } from "./useDetailedActivitySource";

interface DesktopRuntimeState {
  isDesktop: boolean;
  loading: boolean;
  runtimeMode: "unset" | "cloud" | "local-only" | "self-hosted";
  cloudChoiceAvailable: boolean;
}

export function resolveDesktopRuntimeActivity(
  state: DesktopRuntimeState,
): DetailedActivityInput | null {
  if (!state.isDesktop) return null;
  const phase = state.loading
    ? "loading_runtime"
    : state.runtimeMode === "unset"
      ? "choose_data_location"
      : null;
  if (!phase) return null;
  return {
    ownerId: "web:desktop-runtime",
    domain: "desktop_runtime",
    activity: phase,
    title:
      phase === "loading_runtime"
        ? "Starting LumoraLingo"
        : "Choose where learning data is stored",
    priority: 60,
    role: "primary",
    attention: "focused",
    data: {
      phase,
      runtimeMode: state.runtimeMode,
      availableChoices:
        phase === "choose_data_location"
          ? [
              ...(state.cloudChoiceAvailable ? ["cloud"] : []),
              "local-only",
              "self-hosted",
            ]
          : undefined,
    },
  };
}
