import type { ActivityPlatform } from "@lumoralingo/shared/current-activity";

export function getActivityPlatform(): ActivityPlatform {
  return typeof window !== "undefined" && window.lumoraDesktop
    ? "desktop"
    : "web";
}
