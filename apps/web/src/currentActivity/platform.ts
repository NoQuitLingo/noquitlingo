import type { ActivityPlatform } from "@noquitlingo/shared/current-activity";

export function getActivityPlatform(): ActivityPlatform {
  return typeof window !== "undefined" && window.noQuitLingoDesktop
    ? "desktop"
    : "web";
}
