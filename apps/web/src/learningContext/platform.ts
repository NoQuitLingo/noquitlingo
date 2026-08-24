import type { LearningContextPlatform } from "@lumoralingo/shared";

export function getLearningContextPlatform(): LearningContextPlatform {
  return typeof window !== "undefined" && window.lumoraDesktop
    ? "desktop"
    : "web";
}
