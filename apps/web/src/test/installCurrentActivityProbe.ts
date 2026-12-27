import { createCurrentActivityTestProbe } from "@noquitlingo/shared/current-activity";

declare global {
  interface Window {
    __NOQUITLINGO_CURRENT_ACTIVITY__?: ReturnType<
      typeof createCurrentActivityTestProbe
    >;
  }
}

export function installCurrentActivityProbeForE2E() {
  if (!import.meta.env.VITE_ENABLE_CURRENT_ACTIVITY_PROBE) return;
  Object.defineProperty(window, "__NOQUITLINGO_CURRENT_ACTIVITY__", {
    value: createCurrentActivityTestProbe(),
    configurable: true,
  });
}
