import { expect, it, vi } from "vitest";

vi.mock("./releases.json", () => ({
  default: [
    {
      id: "android-fix",
      versions: { android: "2.1.0" },
      highlights: { "en-US": ["Resume a downloaded lesson."] },
    },
    {
      id: "app-info",
      versions: { android: "2.0.0", ios: "1.9.0" },
      highlights: {
        "en-US": ["Copy your app version."],
        "zh-CN": ["复制应用版本。"],
      },
    },
  ],
}));

import { readReleaseNotes } from "./index";

it("returns localized notes only for releases that apply to the current client", () => {
  expect(readReleaseNotes("ios", "zh-CN")).toEqual([
    { id: "app-info", version: "1.9.0", highlights: ["复制应用版本。"] },
  ]);
  expect(
    readReleaseNotes("android", "en-US").map((note) => note.version),
  ).toEqual(["2.1.0", "2.0.0"]);
});
