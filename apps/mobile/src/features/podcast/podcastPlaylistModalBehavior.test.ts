import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const mobileRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");

describe("podcast add-to-playlist modal behavior", () => {
  it.each([
    ["podcast detail", "app/podcast/[id].tsx"],
    ["podcast player", "app/podcast/player.tsx"],
  ])("keeps the chooser open after adding from %s", (_label, routeFile) => {
    const source = readFileSync(join(mobileRoot, routeFile), "utf8");

    expect(source).not.toContain("schedulePlaylistModalClose");
  });
});
