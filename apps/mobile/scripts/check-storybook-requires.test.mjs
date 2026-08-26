import { describe, expect, it } from "vitest";

import { areGeneratedRequiresEquivalent } from "./check-storybook-requires.mjs";

const windowsGenerated = String.raw`const normalizedStories = [
  {
    titlePrefix: "",
    directory: "./src/storybook",
    files: "**/*.stories.?(ts|tsx|js|jsx)",
    importPathMatcher: /^\.(?:(?:^|[\\/]|(?:(?:(?!(?:^|[\\/])\.).)*?)[\\/])(?!\.)(?=.)[^\\/]*?\.stories\.(?:ts|tsx|js|jsx)?)$/,
    req: require.context(
      '../src/storybook',
      true,
      /^\.(?:(?:^|[\\/]|(?:(?:(?!(?:^|[\\/])\.).)*?)[\\/])(?!\.)(?=.)[^\\/]*?\.stories\.(?:ts|tsx|js|jsx)?)$/
    ),
  }
];
`;

const linuxGenerated = String.raw`const normalizedStories = [
  {
    titlePrefix: "",
    directory: "./src/storybook",
    files: "**/*.stories.?(ts|tsx|js|jsx)",
    importPathMatcher: /^\.(?:(?:^|\/|(?:(?:(?!(?:^|\/)\.).)*?)\/)(?!\.)(?=.)[^/]*?\.stories\.(?:ts|tsx|js|jsx)?)$/,
    req: require.context(
      '../src/storybook',
      true,
      /^\.(?:(?:^|\/|(?:(?:(?!(?:^|\/)\.).)*?)\/)(?!\.)(?=.)[^/]*?\.stories\.(?:ts|tsx|js|jsx)?)$/
    ),
  }
];
`;

describe("check-storybook-requires", () => {
  it("treats Windows and Linux Storybook path matcher output as equivalent", () => {
    expect(
      areGeneratedRequiresEquivalent(windowsGenerated, linuxGenerated),
    ).toBe(true);
  });

  it("ignores checkout line endings when comparing generated output", () => {
    const checkedOutWithCrlf = linuxGenerated.replaceAll("\n", "\r\n");

    expect(
      areGeneratedRequiresEquivalent(checkedOutWithCrlf, windowsGenerated),
    ).toBe(true);
  });

  it("still detects real generated requires changes", () => {
    expect(
      areGeneratedRequiresEquivalent(
        windowsGenerated,
        linuxGenerated.replace("./src/storybook", "./src/other"),
      ),
    ).toBe(false);
  });
});
