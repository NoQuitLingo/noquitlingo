import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const sourceRoot = dirname(fileURLToPath(import.meta.url));

const titlebarAwareViewportFiles = [
  "../../views/audiobook/AudiobookPlayerView.tsx",
  "./views/OverviewView.tsx",
  "./views/CompletedView.tsx",
  "./views/BookShelfView.tsx",
];

describe("sentence study fullscreen titlebar guardrails", () => {
  it("uses titlebar-aware safe viewport classes for fullscreen route roots", () => {
    for (const relativePath of titlebarAwareViewportFiles) {
      const source = readFileSync(resolve(sourceRoot, relativePath), "utf8");
      expect(source).toContain("h-safe-viewport-titlebar");
      expect(source).not.toMatch(/(?:^|\s)h-safe-viewport(?:\s|")/);
    }
  });

  it("offsets the fixed studying route root below the desktop titlebar", () => {
    const source = readFileSync(
      resolve(sourceRoot, "./views/StudyingView.tsx"),
      "utf8",
    );
    expect(source).toContain("top-[var(--lumoralingo-titlebar-height,0px)]");
    expect(source).not.toContain('className="fixed inset-0 flex flex-col');
  });
});
