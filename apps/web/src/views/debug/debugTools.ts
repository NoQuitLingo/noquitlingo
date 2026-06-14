export interface DebugTool {
  path: string;
  title: string;
  description: string;
  devOnly?: boolean;
}

export const DEBUG_TOOLS: DebugTool[] = [
  {
    path: "/debug/review-schedule",
    title: "Review Schedule",
    description:
      "Inspect SM-2 scheduling decisions and upcoming review distribution.",
    devOnly: true,
  },
  {
    path: "/debug/memory-curve",
    title: "Memory Curve",
    description:
      "Inspect retention buckets, interval distributions, and recent review logs.",
    devOnly: true,
  },
  {
    path: "/debug/analytics-tracker",
    title: "Analytics Tracker",
    description:
      "Inspect frontend tracker queue state, recent payloads, and flush attempts.",
    devOnly: true,
  },
  {
    path: "/debug/voxtral-realtime",
    title: "Voxtral Realtime",
    description:
      "Stream microphone audio to vLLM's realtime WebSocket transcription endpoint.",
    devOnly: true,
  },
  {
    path: "/debug/voice-lab",
    title: "Voice Lab",
    description:
      "Exercise voice provider integrations for TTS, STT, live audio, and agent loops.",
    devOnly: true,
  },
  {
    path: "/debug/practice",
    title: "Practice",
    description:
      "Exercise the one-sentence practice flow, history, settings, and feedback APIs.",
    devOnly: true,
  },
];

export function getVisibleDebugTools(isDev: boolean): DebugTool[] {
  return DEBUG_TOOLS.filter((tool) => (tool.devOnly ? isDev : true));
}
