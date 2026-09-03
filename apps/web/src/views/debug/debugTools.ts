import type { MessageKey } from "@lumoralingo/i18n";

export interface DebugTool {
  path: string;
  titleKey: MessageKey;
  descriptionKey: MessageKey;
  devOnly?: boolean;
}

export const DEBUG_TOOLS: DebugTool[] = [
  {
    path: "/debug/analytics-tracker",
    titleKey: "diagnostics:index.tools.analytics.title",
    descriptionKey: "diagnostics:index.tools.analytics.description",
    devOnly: true,
  },
  {
    path: "/debug/voxtral-realtime",
    titleKey: "diagnostics:index.tools.voxtral.title",
    descriptionKey: "diagnostics:index.tools.voxtral.description",
    devOnly: true,
  },
  {
    path: "/debug/voice-lab",
    titleKey: "diagnostics:index.tools.voiceLab.title",
    descriptionKey: "diagnostics:index.tools.voiceLab.description",
    devOnly: true,
  },
  {
    path: "/debug/practice",
    titleKey: "diagnostics:index.tools.practice.title",
    descriptionKey: "diagnostics:index.tools.practice.description",
    devOnly: true,
  },
];

export function getVisibleDebugTools(isDev: boolean): DebugTool[] {
  return DEBUG_TOOLS.filter((tool) => (tool.devOnly ? isDev : true));
}
