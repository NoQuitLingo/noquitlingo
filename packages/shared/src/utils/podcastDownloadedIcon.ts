// Both Lucide renderers use the same 24-unit download tray, with a check in place of the arrow.
export const PODCAST_DOWNLOADED_ICON = {
  name: "download-check",
  size: 24,
  node: [
    ["path", { d: "m6 9 4 4 8-8", key: "check" }],
    ["path", { d: "M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4", key: "tray" }],
  ] satisfies ["path", { d: string; key: string }][],
};
