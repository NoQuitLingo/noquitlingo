import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const sourcePaths = [
  "app/(tabs)/podcast.tsx",
  "app/podcast/[id].tsx",
  "app/podcast/preview.tsx",
  "app/podcast/player.tsx",
  "app/podcast/playlists.tsx",
  "app/podcast/playlist/[playlistId].tsx",
  "app/podcast/opml.tsx",
  "app/podcast/intensive.tsx",
  "src/components/podcast/PodcastDetailView.tsx",
];

const borderUtilityPattern = /(^|\s)border(?:$|\s|-)/;
const tagPattern = /<(View|TouchableOpacity|TextInput|Image)\b/;

const getOpeningElements = (source: string) => {
  const lines = source.split(/\r?\n/);
  const elements: Array<{ tag: string; attrs: string; lineNumber: number }> = [];

  for (let index = 0; index < lines.length; index += 1) {
    const tag = lines[index].match(tagPattern)?.[1];
    if (!tag) continue;

    const lineNumber = index + 1;
    const chunks = [lines[index]];
    while (
      !chunks[chunks.length - 1].trim().endsWith(">") &&
      !chunks[chunks.length - 1].trim().endsWith("/>") &&
      index < lines.length - 1
    ) {
      index += 1;
      chunks.push(lines[index]);
    }

    elements.push({ tag, attrs: chunks.join("\n"), lineNumber });
  }

  return elements;
};

describe("podcast tab border styling", () => {
  it("does not rely on NativeWind border colors without explicit RN styles", () => {
    const missingExplicitBorderStyles: string[] = [];

    for (const sourcePath of sourcePaths) {
      const source = readFileSync(join(process.cwd(), sourcePath), "utf8");

      for (const { tag, attrs, lineNumber } of getOpeningElements(source)) {
        const className = attrs.match(/className=(?:"([^"]*)"|{`([^`]*)`})/);
        const classValue = className?.[1] || className?.[2] || "";

        if (!borderUtilityPattern.test(classValue)) {
          continue;
        }

        if (!/\bstyle=/.test(attrs)) {
          missingExplicitBorderStyles.push(
            `${sourcePath}:${lineNumber}: ${tag} ${classValue.trim()}`,
          );
        }
      }
    }

    expect(missingExplicitBorderStyles).toEqual([]);
  });
});
